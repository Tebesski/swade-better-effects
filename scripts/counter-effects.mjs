import {MODULE_ID} from "./constants.mjs";
import {COUNTER_EFFECTS, consumeCounterReceipts, counterState, effectCounter, isToolsCounterEffect, nextCounter} from "./counter-data.mjs";

const query = `${MODULE_ID}.changeCounters`;
const internal = {sbeCounterSync: true, renderSheet: false};
const incapacitated = "incapacitated";
export const FATIGUE_INCAPACITY = "fatigueIncapacity";
const receiptKey = "lingeringCounters";
const incapReceipt = "fatigueReceipt";
export const isBruiseIncapacity = effect => effect.flags?.["swade-better-setting"]?.bruiseIncapacitation === true;
const pending = new Map();
const report = error => console.error(`${MODULE_ID} | Wounds and Fatigue`, error);
const coordinator = actor => game.users.activeGM ?? game.users.find(user => user.active && actor.testUserPermission(user, "OWNER"));
const entries = actor => actor.effects.filter(effect => effectCounter(effect));

function enqueue(actor, work) {
  const uuid = actor.uuid;
  const task = (pending.get(uuid) ?? Promise.resolve()).catch(() => {}).then(() => {
    const current = foundry.utils.fromUuidSync(uuid);
    return current?.isOwner ? work(current) : [];
  }).finally(() => { if (pending.get(uuid) === task) pending.delete(uuid); });
  pending.set(uuid, task);
  return task;
}

async function incapacitateFromFatigue(actor, receipt) {
  if (actor.statuses.has(incapacitated)) {
    // A later overflow independently supports the current incapacity.
    const marked = actor.effects.find(effect => effect.getFlag(MODULE_ID, incapReceipt));
    if (marked && marked.getFlag(MODULE_ID, incapReceipt) !== receipt) await marked.unsetFlag(MODULE_ID, incapReceipt);
    return;
  }
  const flags = {[FATIGUE_INCAPACITY]: true, ...(receipt && {[incapReceipt]: receipt})};
  const existing = actor.effects.find(effect => effect.statuses.has(incapacitated)
    && !effect.statuses.has(CONFIG.specialStatusEffects.DEFEATED));
  if (existing?.disabled) {
    await existing.update({disabled: false, flags: {core: {overlay: true}, [MODULE_ID]: flags}});
    return;
  }
  const effect = await CONFIG.ActiveEffect.documentClass.fromStatusEffect(incapacitated, {parent: actor});
  const data = effect.toObject();
  foundry.utils.setProperty(data, "flags.core.overlay", true);
  foundry.utils.setProperty(data, `flags.${MODULE_ID}`, flags);
  await actor.createEmbeddedDocuments("ActiveEffect", [data]);
}

async function reconcile(actor, fatigueOverflow = false, receipt) {
  const fatigue = counterState(actor, "fatigue");
  if (fatigue && fatigue.value > fatigue.max) {
    const changes = {"system.fatigue.value": fatigue.max};
    const receipts = structuredClone(actor.getFlag(MODULE_ID, receiptKey) ?? []);
    if (receipts.length) {
      consumeCounterReceipts(receipts, "fatigue", fatigue.value - fatigue.max);
      changes[`flags.${MODULE_ID}.${receiptKey}`] = receipts;
    }
    await actor.update(changes, {...internal});
    fatigueOverflow = true;
  }
  if (fatigueOverflow) await incapacitateFromFatigue(actor, receipt);
  const create = [], update = [];
  const remove = actor.effects.filter(isToolsCounterEffect).map(effect => effect.id);
  // Keep the bruise effect when both automations created one. Bruise recovery tracks that source.
  if (actor.effects.some(effect => effect.active && isBruiseIncapacity(effect))) {
    remove.push(...actor.effects.filter(effect => effect.getFlag(MODULE_ID, FATIGUE_INCAPACITY)).map(effect => effect.id));
  }
  const existing = entries(actor);
  for (const [key, definition] of Object.entries(COUNTER_EFFECTS)) {
    const {value, max} = counterState(actor, key) ?? {value: 0, max: 0};
    const effects = existing.filter(effect => effectCounter(effect) === key);
    const [effect] = effects;
    if (!value) {
      remove.push(...effects.map(entry => entry.id));
      continue;
    }
    remove.push(...effects.slice(1).map(entry => entry.id));
    const flags = {counter: key, level: value, maxLevel: max};
    if (!effect) {
      create.push({_id: actor.effects.has(definition.id) ? foundry.utils.randomID() : definition.id,
        name: game.i18n.localize(definition.label), img: definition.img, type: "base", transfer: false,
        showIcon: CONST.ACTIVE_EFFECT_SHOW_ICON.ALWAYS, flags: {[MODULE_ID]: flags}});
      continue;
    }
    const saved = effect.flags[MODULE_ID];
    if (effect.disabled || saved.level !== value || saved.maxLevel !== max) {
      update.push({_id: effect.id, disabled: false, flags: {[MODULE_ID]: flags}});
    }
  }
  if (remove.length) await actor.deleteEmbeddedDocuments("ActiveEffect", remove, {...internal});
  if (update.length) await actor.updateEmbeddedDocuments("ActiveEffect", update, {...internal});
  if (create.length) await actor.createEmbeddedDocuments("ActiveEffect", create, {...internal, keepId: true});
}

async function change(actor, operations, {receipt, replace = false, release = false} = {}) {
  return enqueue(actor, async current => {
    const update = {}, keys = new Set();
    const previous = current.getFlag(MODULE_ID, receiptKey) ?? [];
    let receipts = structuredClone(previous);
    const prior = receipt && receipts.find(entry => entry.id === receipt);
    if (prior && !replace && !release) return [];
    if (prior) receipts = receipts.filter(entry => entry !== prior);
    if (replace && prior) operations = Object.keys(COUNTER_EFFECTS).flatMap(counter => prior[counter]
      ? [{counter, delta: -prior[counter]}] : []);
    const contribution = {id: receipt};
    let fatigueOverflow = false;
    for (const op of operations) {
      const key = op?.counter;
      const value = Number.isSafeInteger(op?.value) ? op.value : undefined;
      const delta = Number.isSafeInteger(op?.delta) ? op.delta : 0;
      if (!Object.hasOwn(COUNTER_EFFECTS, key) || (value === undefined && !delta)) continue;
      const state = counterState(current, key);
      if (!state) continue;
      const path = `system.${key}.value`;
      const counter = update[path] ?? state.value;
      const requested = value ?? counter + delta;
      if (key === "fatigue" && requested > state.max) {
        update[path] = state.max;
        fatigueOverflow = true;
      } else update[path] = nextCounter({...state, value: counter}, {value, delta});
      keys.add(key);
    }
    for (const key of keys) {
      const path = `system.${key}.value`;
      const difference = update[path] - counterState(current, key).value;
      if (!difference) delete update[path];
      if (difference < 0 && !replace) consumeCounterReceipts(receipts, key, -difference);
      if (difference > 0) contribution[key] = difference;
    }
    if (receipt && !replace && !release) receipts.push(contribution);
    if (!foundry.utils.equals(previous, receipts)) update[`flags.${MODULE_ID}.${receiptKey}`] = receipts;
    if (Object.keys(update).length) await current.update(update, {...internal});
    if (replace || release) {
      const marked = current.effects.find(effect => effect.getFlag(MODULE_ID, incapReceipt) === receipt);
      if (replace && marked) await marked.delete();
      else if (marked) await marked.unsetFlag(MODULE_ID, incapReceipt);
    }
    await reconcile(current, fatigueOverflow, receipt);
    return entries(current).filter(effect => keys.has(effectCounter(effect))).map(effect => effect.uuid);
  });
}

async function request(actor, operations) {
  const executor = coordinator(actor);
  const uuids = executor && !executor.isSelf
    ? await executor.query(query, {uuid: actor.uuid, operations})
    : await change(actor, operations);
  return uuids.map(uuid => foundry.utils.fromUuidSync(uuid)).filter(Boolean);
}

export function adjustCounterEffect(effect, delta) {
  return request(effect.actor, [{counter: effectCounter(effect), delta}]);
}

export async function applyCounterSources(actor, sources) {
  const operations = counterOperations(actor, sources);
  return operations.length ? request(actor, operations) : [];
}

function counterOperations(actor, sources) {
  const operations = [];
  for (const source of sources) {
    const counter = effectCounter(source);
    if (!counterState(actor, counter)) {
      ui.notifications.warn(game.i18n.format("SBE.CounterUnavailable", {
        actor: actor.name, counter: game.i18n.localize(COUNTER_EFFECTS[counter].label)
      }));
      continue;
    }
    const amount = source.flags[MODULE_ID].level;
    operations.push({counter, delta: Number.isSafeInteger(amount) && amount > 0 ? amount : 1});
  }
  return operations;
}

export async function applyLingeringCounters(actor, sources, receipt) {
  const operations = counterOperations(actor, sources);
  if (operations.length) await change(actor, operations, {receipt});
}

export function finishLingeringCounters(actor, receipt, replace = false) {
  if (!actor?.isOwner || !receipt) return;
  return change(actor, [], {receipt, replace, release: !replace});
}

export function registerCounterEffects() {
  CONFIG.queries[query] = ({uuid, operations}, {user}) => {
    const actor = foundry.utils.fromUuidSync(uuid);
    if (actor?.documentName !== "Actor" || actor.pack || !coordinator(actor)?.isSelf
      || !actor.testUserPermission(user, "OWNER") || !Array.isArray(operations)) return [];
    return change(actor, operations);
  };
  const manages = actor => actor?.isOwner && !actor.pack && (coordinator(actor)?.isSelf ?? true);
  function schedule(actor, fatigueOverflow = false) {
    if (!game.ready || !manages(actor)) return;
    if (!fatigueOverflow && !Object.keys(COUNTER_EFFECTS).some(key => counterState(actor, key)?.value)
      && !actor.effects.some(effect => effectCounter(effect) || isToolsCounterEffect(effect))) return;
    void enqueue(actor, current => reconcile(current, fatigueOverflow)).catch(report);
  }
  function clearDefeat(effect, options) {
    const defeated = CONFIG.specialStatusEffects.DEFEATED;
    if (options.revertingDamage || !effect.statuses.has(incapacitated) || effect.statuses.has(defeated)) return;
    const actor = effect.parent;
    if (actor?.documentName !== "Actor" || !manages(actor)) return;
    const combat = "swade-better-combat";
    if (effect.flags?.[combat]?.stunCharge) return;
    const combatHandlesDefeat = game.modules.get(combat)?.active && ["character", "npc"].includes(actor.type);
    void enqueue(actor, async current => {
      // SWADE's Defeated status also contributes Incapacitated.
      if (current.effects.some(entry => entry.active && entry.statuses.has(incapacitated) && !entry.statuses.has(defeated))) return;
      // Better Combat owns its defeat markers. Fatal ones survive recovery.
      const ids = current.effects.filter(entry => entry.statuses.has(defeated) && !entry.flags?.[combat]?.fatal
        && !(combatHandlesDefeat && entry.flags?.[combat]?.incapacityDefeat)).map(entry => entry.id);
      if (ids.length) await current.deleteEmbeddedDocuments("ActiveEffect", ids, {...internal});
    }).catch(report);
  }
  Hooks.on("preCreateActiveEffect", effect => {
    if (effect.parent?.documentName === "Actor" && !effect.parent.pack && isToolsCounterEffect(effect)) return false;
  });
  Hooks.on("modifyTokenAttribute", ({attribute, value, isDelta, isBar}, changes, actor) => {
    if (!isBar || attribute !== "fatigue") return;
    const fatigue = counterState(actor, "fatigue");
    const requested = isDelta ? (fatigue?.value ?? 0) + value : value;
    if (fatigue && requested > fatigue.max) changes["system.fatigue.value"] = requested;
  });
  Hooks.on("preUpdateActor", (actor, changes, options) => {
    if (options.sbeCounterSync || actor.pack) return;
    const stored = actor.getFlag(MODULE_ID, receiptKey);
    if (stored?.length) {
      const receipts = structuredClone(stored);
      for (const key of Object.keys(COUNTER_EFFECTS)) {
        const current = counterState(actor, key)?.value;
        const next = changes.system?.[key]?.value;
        if (Number.isFinite(next)) consumeCounterReceipts(receipts, key, current - next);
      }
      if (!foundry.utils.equals(stored, receipts)) foundry.utils.setProperty(changes, `flags.${MODULE_ID}.${receiptKey}`, receipts);
    }
    const fatigue = counterState(actor, "fatigue");
    const incoming = changes.system?.fatigue;
    // Reconciliation handles maximum changes using the prepared value after the update.
    if (!fatigue || incoming?.max !== undefined || !(Number(incoming?.value) > fatigue.max)) return;
    incoming.value = fatigue.max;
    // At the cap the resulting value can be unchanged, but the overflow still needs processing.
    options.diff = false;
    // Better Setting applies and tracks its own Incapacitation for Bumps & Bruises.
    if (!options.betterSettingBruises) (options.sbeFatigueOverflow ??= {})[actor.uuid] = true;
  });
  Hooks.on("updateActor", (actor, _changes, options) => {
    if (!options.sbeCounterSync) schedule(actor, options.sbeFatigueOverflow?.[actor.uuid] === true);
  });
  Hooks.on("createActor", actor => schedule(actor));
  Hooks.on("createToken", token => { if (!token.actorLink) schedule(token.actor); });
  Hooks.on("updateToken", (token, changes, options) => {
    if (changes.delta && !token.actorLink && !options.sbeCounterSync) schedule(token.actor);
  });
  for (const event of ["createItem", "updateItem", "deleteItem", "createActiveEffect"]) {
    Hooks.on(event, (document, ...args) => {
      if (!args.at(-2)?.sbeCounterSync) schedule(document.actor);
    });
  }
  Hooks.on("updateActiveEffect", (effect, changes, options) => {
    if (options.sbeCounterSync) return;
    if (changes.disabled === true) clearDefeat(effect, options);
    const counter = effectCounter(effect);
    const actor = effect.actor;
    const value = changes.flags?.[MODULE_ID]?.level ?? changes[`flags.${MODULE_ID}.level`];
    if (counter && effect.parent === actor && Number.isSafeInteger(value) && manages(actor)) {
      void change(actor, [{counter, value}]).catch(report);
    } else schedule(actor);
  });
  Hooks.on("deleteActiveEffect", (effect, options) => {
    if (options.sbeCounterSync) return;
    clearDefeat(effect, options);
    const actor = effect.actor;
    const counter = effectCounter(effect);
    if (counter && effect.parent === actor && manages(actor)) {
      void change(actor, [{counter, value: 0}]).catch(report);
    } else schedule(actor);
  });
  const seedTokens = () => {
    for (const token of canvas.scene?.tokens ?? []) if (!token.actorLink) schedule(token.actor);
  };
  Hooks.once("ready", () => { for (const actor of game.actors) schedule(actor); seedTokens(); });
  Hooks.on("canvasReady", seedTokens);
}
