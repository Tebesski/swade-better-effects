import {t as sbsI18n} from "./i18n.mjs";
import {ADD_ITEM_KEY, EFFECT_TYPE, MODULE_ID} from "./constants.mjs";
import {conditionsValid, effectApplicationData} from "./effects.mjs";
import {hasCondition, needsContext, testPredicate} from "./rules.mjs";
import {documentFlags} from "./flags.mjs";
import {withSuppressionScope} from "./flag-changes.mjs";
import {grantEquipmentState, occupiedHands} from "./grant-equipment.mjs";
import {pendingOnset} from "./onset-data.mjs";
import {effectCounter} from "./counter-data.mjs";

export const GRANT_SOURCE = "grantedItemSource";
const DISMISSED = "dismissedItemGrants";
export const isItemEffect = effect => effect?.parent?.documentName === "Item" && !!effect.getFlag(MODULE_ID, "itemEffect");
const coordinatorFor = actor => game.users.activeGM
  ?? game.users.find(user => user.active && actor.testUserPermission(user, "OWNER"));

export function grantEquipOptions(item) {
  if (!item?.system || !("equipStatus" in item.system)) return [];
  const states = [[0, sbsI18n("swade-better-effects.UI.Stored_91da962689")], [1, sbsI18n("swade-better-effects.UI.Carried_4014b8870c")]];
  if (item.type === "weapon") {
    states.push([3, sbsI18n("swade-better-effects.UI.Equipped_c4dc8a3877")]);
  } else if (["armor", "shield"].includes(item.type) || item.system.equippable) {
    states.push([3, sbsI18n("swade-better-effects.UI.Equipped_c4dc8a3877")]);
  } else if (item.type === "gear" && item.system.isVehicular) {
    states.push([3, sbsI18n("swade-better-effects.UI.Installed_f8b32f4e92")]);
  }
  return states;
}

export function readItemGrant(value) {
  if (typeof value === "string") return {uuid: value.trim()};
  return {uuid: typeof value?.uuid === "string" ? value.uuid.trim() : "", equipStatus: value?.equipStatus, hand: value?.hand ?? "default"};
}

export async function resolveGrantItem(uuid) {
  const item = await foundry.utils.fromUuid(String(uuid ?? "").trim()).catch(() => null);
  return ["Item", "ActiveEffect"].includes(item?.documentName) && item.visible ? item : null;
}

export function grantSources(document) {
  const sources = document?.flags?.[MODULE_ID]?.grantedBy;
  return Array.isArray(sources) ? sources : [];
}

export async function dismissGrant(document) {
  const grant = document.getFlag(MODULE_ID, GRANT_SOURCE);
  if (!grant) return;
  return dismissGrantSources(grant, grantSources(document));
}

async function dismissGrantSources(grant, sources) {
  let dismissedSource = false;
  for (const {uuid} of sources) {
    const source = foundry.utils.fromUuidSync(uuid);
    if (!source?.isOwner) continue;
    dismissedSource = true;
    const dismissed = source.getFlag(MODULE_ID, DISMISSED) ?? [];
    if (!dismissed.includes(grant)) await source.setFlag(MODULE_ID, DISMISSED, [...dismissed, grant]);
  }
  return dismissedSource;
}

function itemGrants(effect, ownerFlags) {
  const changes = effect._source.system.changes;
  if (!effect.active || !conditionsValid(effect)) return [];
  const conditions = effect.getFlag(MODULE_ID, "conditions") ?? [];
  const dismissed = effect.getFlag(MODULE_ID, DISMISSED) ?? [];
  return changes
    .filter((change, index) => {
      if (change.key !== ADD_ITEM_KEY || change.type !== "add") return false;
      const predicate = conditions[index]?.predicate;
      return !hasCondition(predicate) || !needsContext(predicate) && testPredicate(predicate, {actor: ownerFlags()});
    })
    .map(change => readItemGrant(change.value)).filter(({uuid}) => uuid && !dismissed.includes(uuid));
}

function sourceUuids(item) {
  return [item.uuid, item._stats?.compendiumSource, item._stats?.duplicateSource, item.getFlag("core", "sourceId")].filter(Boolean);
}

async function planItemGrants(actor) {
  const managed = new Map();
  const originalSources = new Set();
  const roots = new Set();
  const grantedEffects = new Map();
  for (const effect of actor.allApplicableEffects()) {
    if (!effect._source.system.changes.some(change => change.key === ADD_ITEM_KEY)) continue;
    const source = effect.getFlag(MODULE_ID, GRANT_SOURCE) ?? effect.parent.getFlag(MODULE_ID, GRANT_SOURCE);
    if (!source) roots.add(effect);
    else {
      const effects = grantedEffects.get(source) ?? [];
      effects.push(effect);
      grantedEffects.set(source, effects);
    }
  }
  const hasGrants = roots.size > 0;
  for (const document of [...actor.items, ...actor.effects]) {
    const source = document.getFlag(MODULE_ID, GRANT_SOURCE);
    if (!source) {
      if (hasGrants) for (const uuid of sourceUuids(document)) originalSources.add(uuid);
      continue;
    }
    const list = managed.get(source) ?? [];
    list.push(document);
    managed.set(source, list);
  }
  if (!hasGrants && !managed.size) return;

  // Follow grants from actor effects and ordinary items. A chain or cycle of
  // granted items cannot keep itself on the actor after its source goes away.
  const wanted = withSuppressionScope(actor, () => {
    const grants = new Map();
    let flags;
    for (const effect of roots) {
      for (const grant of itemGrants(effect, () => flags ??= documentFlags(actor))) {
        const {uuid} = grant;
        if (originalSources.has(uuid) || effect.getFlag(MODULE_ID, GRANT_SOURCE) === uuid
          || effect.parent.getFlag(MODULE_ID, GRANT_SOURCE) === uuid) continue;
        const current = grants.get(uuid);
        if (current) {
          if (!current.sources.some(source => source.uuid === effect.uuid)) current.sources.push({uuid: effect.uuid, name: effect.name});
        } else {
          grants.set(uuid, {...grant, sources: [{uuid: effect.uuid, name: effect.name}]});
          for (const embedded of grantedEffects.get(uuid) ?? []) roots.add(embedded);
        }
      }
    }
    return grants;
  });
  if (!wanted.size && !managed.size) return;
  const added = await Promise.all([...wanted].filter(([uuid]) => !managed.has(uuid)).map(async ([uuid, {equipStatus, hand, sources}]) => {
    const item = await resolveGrantItem(uuid);
    if (!item || sourceUuids(item).some(source => originalSources.has(source))) return [];
    const flags = {[GRANT_SOURCE]: uuid, grantedBy: sources};
    if (item.documentName === "ActiveEffect" || item.type === EFFECT_TYPE) {
      const effects = item.documentName === "ActiveEffect" ? [item] : item.effects;
      return Array.from(effects, effect => {
        const data = effectApplicationData(effect, item.uuid, {actorUuid: actor.uuid, tokenUuid: actor.token?.uuid ?? null});
        Object.assign(data.flags[MODULE_ID], flags);
        data.disabled = false;
        return {type: "ActiveEffect", data};
      });
    }
    const data = item.toObject();
    for (const key of ["_id", "_stats", "folder", "sort", "ownership"]) delete data[key];
    if (data.flags?.swade) delete data.flags.swade.hasGranted;
    data.flags ??= {};
    data.flags[MODULE_ID] = {...data.flags[MODULE_ID], ...flags};
    return [{type: "Item", data, uuid, equipStatus, hand, item: "equipStatus" in item.system ? item : undefined}];
  }));
  const remove = [], update = [];
  for (const [uuid, documents] of managed) {
    const grant = wanted.get(uuid);
    let keptItem = false;
    for (const document of documents) {
      if (!grant || document.documentName === "Item" && keptItem) {
        remove.push(document);
        continue;
      }
      keptItem ||= document.documentName === "Item";
      if (!foundry.utils.equals(grantSources(document), grant.sources)) update.push({document, sources: grant.sources});
    }
  }
  const create = added.flat();
  if (!remove.length && !create.length && !update.length) return;
  const removing = new Set(remove.map(document => document.uuid));
  const occupied = occupiedHands(actor.items.filter(item => !removing.has(item.uuid)));
  for (const grant of create) {
    if (!grant.item) continue;
    const before = new Set(occupied);
    grant.equipStatus = grantEquipmentState(grant.item, grant.equipStatus, grant.hand, occupied);
    grant.data.system.equipStatus = grant.equipStatus;
    if (grant.item.type === "shield" && grant.equipStatus === 3) {
      foundry.utils.setProperty(grant.data, `flags.${MODULE_ID}.grantedEquipHand`, [...occupied].find(hand => !before.has(hand)));
    }
  }
  return {remove, update, create, signature: JSON.stringify([...wanted].map(([uuid, grant]) => [uuid, grant.sources]).sort())};
}

export function registerItemGrants() {
  const pending = new Map();
  Hooks.on("preCreateItem", (item, data, options) => {
    if (!options.sbeItemGrant) return;
    const source = data.flags?.[MODULE_ID]?.[GRANT_SOURCE];
    const state = options.sbeGrantEquipStatus?.[source];
    // SWADE's NPC creation defaults can overwrite the incoming equipment state.
    if (state !== undefined) item.updateSource({"system.equipStatus": state});
  });
  function schedule(actor, userId) {
    if (!game.ready || !actor?.isOwner) return;
    const coordinator = coordinatorFor(actor);
    if ((coordinator?.id ?? userId) !== game.user.id) return;
    const uuid = actor.uuid;
    const running = pending.get(uuid);
    if (running) {
      running.dirty = true;
      return;
    }
    const state = {dirty: true};
    pending.set(uuid, state);
    void Promise.resolve().then(async () => {
      try {
        while (state.dirty) {
          state.dirty = false;
          const current = await foundry.utils.fromUuid(uuid);
          if (!current?.isOwner) return;
          const seen = new Set();
          while (!state.dirty) {
            const plan = await planItemGrants(current);
            if (!plan || state.dirty) break;
            if (seen.has(plan.signature)) {
              console.warn(`${MODULE_ID} | Add Item rules on ${current.name} could not settle. Check for rules that disable their own source.`);
              break;
            }
            seen.add(plan.signature);
            for (const type of ["ActiveEffect", "Item"]) {
              const remove = plan.remove.filter(document => document.documentName === type).map(document => document.id);
              if (remove.length) await current.deleteEmbeddedDocuments(type, remove, {sbeItemGrant: true});
            }
            if (state.dirty) break;
            for (const type of ["Item", "ActiveEffect"]) {
              const update = plan.update.filter(({document}) => document.documentName === type)
                .map(({document, sources}) => ({_id: document.id, [`flags.${MODULE_ID}.grantedBy`]: sources}));
              if (update.length) await current.updateEmbeddedDocuments(type, update, {sbeItemGrant: true});
              if (state.dirty) break;
              const create = plan.create.filter(grant => grant.type === type);
              if (!create.length) continue;
              const sbeGrantEquipStatus = Object.fromEntries(create.filter(grant => grant.item && grant.equipStatus !== undefined)
                .map(({uuid, equipStatus}) => [uuid, equipStatus]));
              await current.createEmbeddedDocuments(type, create.map(grant => grant.data),
                {renderSheet: false, sbeItemGrant: true, sbeGrantEquipStatus});
              // A counter grant inflicts a point once. The shared marker can also contain points from other sources.
              for (const {data} of create) if (type === "ActiveEffect" && effectCounter(data)) {
                await dismissGrantSources(data.flags[MODULE_ID][GRANT_SOURCE], grantSources(data));
              }
            }
          }
        }
      } catch (error) {
        console.error(`${MODULE_ID} | Add Item: ${actor.name}`, error);
      } finally {
        pending.delete(uuid);
      }
    });
  }
  for (const event of ["create", "update", "delete"]) {
    Hooks.on(`${event}ActiveEffect`, (effect, ...args) => {
      if (args.at(-2)?.sbeItemGrant) return;
      const actor = effect.actor;
      const userId = args.at(-1);
      if (event === "delete" && effect.duration?.remaining <= 0 && !effect.disabled) {
        if (pendingOnset(effect)) return; // Onset will create the replacement effect.
        if (actor && grantSources(effect).length && coordinatorFor(actor)?.isSelf) {
          // A linked timed effect completes once per grant. Expiry must not reset its duration.
          void dismissGrant(effect).catch(error => console.error(`${MODULE_ID} | Add Item expiry`, error))
            .finally(() => schedule(actor, userId));
          return;
        }
      }
      schedule(actor, userId);
    });
    Hooks.on(`${event}Item`, (item, ...args) => {
      if (!args.at(-2)?.sbeItemGrant) schedule(item.actor, args.at(-1));
    });
  }
  Hooks.on("createActor", (actor, _options, userId) => schedule(actor, userId));
  Hooks.on("updateActor", (actor, change, options, userId) => {
    if (!options.sbeItemGrant && (change.effects || change.items || change.flags?.[MODULE_ID]
      || Object.keys(change).some(key => key.startsWith(`flags.${MODULE_ID}.`)) || change.system?.stats?.size !== undefined
      || change.system?.details?.species || change.system?.size !== undefined
      || change.system?.wounds?.value !== undefined || Object.hasOwn(change, "system.wounds.value"))) schedule(actor, userId);
  });
  Hooks.on("createToken", (token, _options, userId) => {
    if (!token.actorLink) schedule(token.actor, userId);
  });
  Hooks.on("updateToken", (token, change, options, userId) => {
    if (!options.sbeItemGrant && !token.actorLink && change.delta) schedule(token.actor, userId);
  });
  Hooks.once("ready", () => {
    for (const actor of game.actors) schedule(actor, game.user.id);
    for (const token of canvas.scene?.tokens ?? []) if (!token.actorLink) schedule(token.actor, game.user.id);
  });
  Hooks.on("canvasReady", () => {
    for (const token of canvas.scene?.tokens ?? []) if (!token.actorLink) schedule(token.actor, game.user.id);
  });
}
