import {MODULE_ID} from "./constants.mjs";

const completedPacks = "roundDurationMigratedPacks";

function preservesDuration(effect) {
  const power = effect.flags?.["swade-better-powers"];
  return Boolean(power?.timedPower || power?.powerTimer || power?.preserveDurationUnits);
}

function hasEmbeddedDuration(data, matches) {
  return data?.effects?.some(effect => !preservesDuration(effect) && matches(effect.duration?.units))
    || data?.items?.some(item => hasEmbeddedDuration(item, matches));
}

const needsRounds = units => !units || units === "seconds";
const usesSeconds = units => units === "seconds";

function normalizeEmbedded(data) {
  for (const effect of data.effects ?? []) {
    if (preservesDuration(effect)) continue;
    effect.duration ??= {};
    if (needsRounds(effect.duration.units)) effect.duration.units = "rounds";
  }
  for (const item of data.items ?? []) normalizeEmbedded(item);
}

export function registerEffectDurations() {
  game.settings.register(MODULE_ID, completedPacks, {scope: "world", config: false, type: Array, default: []});
  Hooks.on("preCreateActiveEffect", effect => {
    if (!preservesDuration(effect) && needsRounds(effect.duration?.units)) effect.updateSource({"duration.units": "rounds"});
  });
  Hooks.on("preUpdateActiveEffect", (effect, changes) => {
    if (preservesDuration(effect)) return;
    if (changes["duration.units"] === "seconds") changes["duration.units"] = "rounds";
    if (changes.duration?.units === "seconds") changes.duration.units = "rounds";
  });
  for (const type of ["Actor", "Item"]) Hooks.on(`preCreate${type}`, document => {
    if (!hasEmbeddedDuration(document._source, needsRounds)) return;
    const data = document.toObject();
    normalizeEmbedded(data);
    document.updateSource({effects: data.effects, ...(data.items ? {items: data.items} : {})});
  });
  Hooks.once("ready", async () => {
    if (!game.user.isActiveGM) return;
    const visited = new Set();
    const migrate = async document => {
      if (!document || visited.has(document.uuid) || !hasEmbeddedDuration(document._source, usesSeconds)) return;
      visited.add(document.uuid);
      const effects = [...(document.effects ?? [])].filter(effect => !preservesDuration(effect) && usesSeconds(effect._source.duration?.units));
      if (effects.length) await document.updateEmbeddedDocuments("ActiveEffect",
        effects.map(effect => ({_id: effect.id, "duration.units": "rounds"})));
      for (const item of document.items ?? []) await migrate(item);
    };
    try {
      for (const document of [...game.actors, ...game.items]) await migrate(document);
      // World actors were already migrated. Only a delta that explicitly
      // stores seconds can still introduce them on an unlinked token.
      for (const scene of game.scenes) for (const token of scene.tokens) {
        if (!token.actorLink && hasEmbeddedDuration(token._source.delta, usesSeconds)) await migrate(token.actor);
      }
      const completed = new Set(game.settings.get(MODULE_ID, completedPacks));
      const initialSize = completed.size;
      for (const pack of game.packs) {
        if (pack.locked || completed.has(pack.collection) || !["Actor", "Item"].includes(pack.documentName)) continue;
        try {
          // Yield between batches so a large world pack cannot block the client.
          const ids = [...(await pack.getIndex()).keys()];
          for (let start = 0; start < ids.length; start += 100) {
            for (const document of await pack.getDocuments({_id__in: ids.slice(start, start + 100)})) await migrate(document);
          }
          completed.add(pack.collection);
        } catch (error) {
          console.error(`${MODULE_ID} | Effect duration conversion: ${pack.collection}`, error);
        }
      }
      if (completed.size !== initialSize) await game.settings.set(MODULE_ID, completedPacks, [...completed]);
    } catch (error) { console.error(`${MODULE_ID} | Effect duration conversion`, error); }
  });
}
