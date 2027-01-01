import {t} from "./i18n.mjs";
import {MODULE_ID, REGENERATION_SUPPRESSED} from "./constants.mjs";

const combatModule = "swade-better-combat";
const wounds = actor => actor.system._source?.wounds?.value ?? actor.system.wounds?.value;
const statusState = effect => effect ? {
  disabled: effect._source.disabled,
  overlay: effect._source.flags?.core?.overlay ?? null,
  fatal: effect._source.flags?.[combatModule]?.fatal ?? null,
  ...(effect.flags?.[MODULE_ID]?.[REGENERATION_SUPPRESSED] ? {
    duration: structuredClone(effect._source.duration), start: structuredClone(effect._source.start)
  } : {})
} : null;
const combatantState = entry => ({defeated: entry.defeated, automated: entry.flags?.[combatModule]?.incapacityDefeat ?? null});
const sameState = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sameCombatantState = (a, b) => a.defeated === b.defeated && !!a.automated === !!b.automated;
const fromApplication = (effect, id) => {
  const flags = effect.flags?.[combatModule];
  return id && (flags?.damageApplicationId === id || flags?.injury?.damageApplicationId === id);
};

function restoreFlag(update, path, key, before, after) {
  if (before !== after) update[`${path}.${key}`] = before ?? new foundry.data.operators.ForcedDeletion();
}

export function damageState(actor, applicationId, {includeSources = true} = {}) {
  const statuses = ["shaken", "incapacitated", "prone", "bleeding-out", CONFIG.specialStatusEffects.DEFEATED];
  const effects = new Map();
  const sources = includeSources ? new Map() : undefined;
  for (const effect of actor.effects) {
    if (fromApplication(effect, applicationId)) continue;
    if (effect.flags?.[MODULE_ID]?.[REGENERATION_SUPPRESSED] || statuses.some(status => effect.statuses.has(status))) {
      effects.set(effect.id, statusState(effect));
      sources?.set(effect.id, effect.toObject?.() ?? structuredClone(effect._source));
    }
  }
  const combatants = new Map();
  for (const combat of game.combats ?? []) {
    for (const entry of combat.combatants) {
      if (actor.id && entry.actorId && entry.actorId !== actor.id) continue;
      if (entry.actor?.uuid === actor.uuid) combatants.set(entry.uuid, combatantState(entry));
    }
  }
  return {wounds: wounds(actor), effects, sources, combatants};
}

export function damageChange(actor, before, applicationId) {
  const after = damageState(actor, applicationId, {includeSources: false});
  const changed = (previous, current) => [...current].flatMap(([id, state]) => {
    const prior = previous.get(id) ?? null;
    return sameState(prior, state) ? [] : [{id, before: prior, after: state}];
  });
  const effects = changed(before.effects, after.effects);
  for (const [id, state] of before.effects) {
    if (!after.effects.has(id)) effects.push({id, before: state, after: null, removedSource: before.sources?.get(id)});
  }
  const combatants = changed(before.combatants, after.combatants);
  if (before.wounds === after.wounds && !effects.length && !combatants.length) return;
  return {actorUuid: actor.uuid, wounds: {before: before.wounds, after: after.wounds}, effects, combatants,
    ...(applicationId ? {applicationId} : {})};
}

export async function restoreDamageState(actor, damage) {
  await game.modules?.get(combatModule)?.api?.waitForDamageRecovery?.(actor);
  const stale = () => new Error(t(`${MODULE_ID}.InlineDamage.RevertConflict`));
  const matches = (state, change, compare = sameState) => compare(state, change.after) || compare(state, change.before);
  const entries = damage.combatants.map(change => [foundry.utils.fromUuidSync(change.id), change]);
  if (actor.uuid !== damage.actorUuid || !matches(wounds(actor), damage.wounds)
    || damage.effects.some(change => !matches(statusState(actor.effects.get(change.id)), change))
    || entries.some(([entry, change]) => !entry || entry.actor?.uuid !== actor.uuid
      || !matches(combatantState(entry), change, sameCombatantState))) throw stale();

  // Incapacitation cleanup or a previous undo attempt may already have restored part of this hit.
  const pendingEffects = damage.effects.filter(change => !sameState(statusState(actor.effects.get(change.id)), change.before));
  const missing = pendingEffects.filter(change => change.before && !change.after);
  if (missing.some(change => !change.removedSource)) throw stale();
  const updates = pendingEffects.filter(change => change.before && change.after).map(({id, before, after}) => {
    const update = {_id: id, disabled: before.disabled};
    restoreFlag(update, "flags.core", "overlay", before.overlay, after.overlay);
    restoreFlag(update, `flags.${combatModule}`, "fatal", before.fatal, after.fatal);
    if (before.duration) Object.assign(update, {duration: before.duration, start: before.start});
    return update;
  });
  const removals = pendingEffects.filter(change => !change.before).map(change => change.id);
  if (damage.applicationId) for (const effect of actor.effects) {
    if (!fromApplication(effect, damage.applicationId)) continue;
    const flags = effect.flags[combatModule];
    const before = flags.damageBleedingBefore;
    if (!before) {
      removals.push(effect.id);
      continue;
    }
    const update = {_id: effect.id, disabled: before.disabled};
    restoreFlag(update, `flags.${combatModule}`, "damageBleedingBefore", null, before);
    for (const key of ["bleedingStart", "lastBleedingRoll", "bleedingSource", "damageApplicationId"]) {
      restoreFlag(update, `flags.${combatModule}`, key, before[key], flags[key] ?? null);
    }
    updates.push(update);
  }
  const options = {revertingDamage: true};
  if (wounds(actor) !== damage.wounds.before) await actor.update({"system.wounds.value": damage.wounds.before}, options);
  // Restore initiative before deleting Incapacitated, whose hooks also synchronize defeat.
  for (const [entry, {before, after}] of entries) {
    if (sameCombatantState(combatantState(entry), before)) continue;
    const update = {defeated: before.defeated};
    restoreFlag(update, `flags.${combatModule}`, "incapacityDefeat", before.automated, after.automated);
    await entry.update(update);
  }
  if (updates.length) await actor.updateEmbeddedDocuments("ActiveEffect", updates, options);
  for (let ids = removals.filter(id => actor.effects.get(id)); ids.length;) {
    try {
      await actor.deleteEmbeddedDocuments("ActiveEffect", ids, options);
      break;
    } catch (error) {
      const missingId = /ActiveEffect "([^"]+)" does not exist/.exec(error.message)?.[1];
      if (!ids.includes(missingId) || actor.effects.get(missingId)) throw error;
      ids = ids.filter(id => actor.effects.get(id));
    }
  }
  const sources = missing.filter(change => !actor.effects.get(change.id))
    .map(change => ({...change.removedSource, _id: change.id}));
  if (sources.length) await actor.createEmbeddedDocuments("ActiveEffect", sources, {...options, keepId: true});
  if (wounds(actor) !== damage.wounds.before
    || damage.effects.some(change => !sameState(statusState(actor.effects.get(change.id)), change.before))
    || removals.some(id => actor.effects.get(id))
    || damage.applicationId && Array.from(actor.effects).some(effect => fromApplication(effect, damage.applicationId))
    || entries.some(([entry, change]) => !sameCombatantState(combatantState(entry), change.before))) throw stale();
}

export async function applyDamageWounds(actor, token, incoming, options) {
  const combat = game.modules.get("swade-better-combat")?.api;
  if (typeof combat?.applyWounds === "function") return combat.applyWounds(actor, token, incoming, options);
  const {value, max} = actor.system.wounds;
  const total = value + incoming;
  const message = options?.message;
  const context = message?.getFlag?.(MODULE_ID, "context");
  await actor.update({"system.wounds.value": Math.min(max, total)}, message ? {betterCombatSfx: {
    messageId: message.id, targetUuid: token?.uuid, sourceUuid: context?.tokenUuid, itemUuid: context?.itemUuid,
    rollFlags: options.damageFlags ?? context?.roll, targetFlags: options.damageTargetFlags,
    rollContext: context && {actorUuid: context.actorUuid, itemUuid: context.itemUuid, attacker: context.attacker, item: context.item}
  }} : {});
  if (total <= max) return;
  if (!actor.statuses.has("incapacitated")) await actor.toggleActiveEffect("incapacitated", {active: true});
  const defeated = CONFIG.specialStatusEffects.DEFEATED;
  const existing = actor.effects.find(effect => effect.statuses.has(defeated));
  if (existing) {
    if (!existing.getFlag("core", "overlay")) await existing.setFlag("core", "overlay", true);
  } else await actor.toggleActiveEffect(defeated, {active: true, overlay: true});
  // Status effects also cover actors outside initiative. Mark the damaged token's
  // combatants explicitly when the current user may update them.
  for (const combat of game.combats ?? []) {
    const updates = combat.combatants.filter(c => c.token?.uuid === token.uuid && !c.defeated
      && c.canUserModify(game.user, "update")).map(c => ({_id: c.id, defeated: true}));
    if (updates.length) await combat.updateEmbeddedDocuments("Combatant", updates);
  }
}
