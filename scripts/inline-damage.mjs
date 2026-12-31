import {damageFlagsFromAttack} from "./roll-flags.mjs";
import {t} from "./i18n.mjs";
import {MODULE_ID} from "./constants.mjs";
import {messageCalledShot, messageTargets} from "./chat-flags.mjs";
import {damageRoll, isDamageMessage, messageContext, messageSources, rollAdjustment, setRollContext, traitAdjustment} from "./roll-context.mjs";
import {snapshotDamageFormulas} from "./damage-formulas.mjs";
import {sharedDamageResult} from "./inline-damage-data.mjs";
import {restoreDamageState} from "./damage-state.mjs";
import {loadDamageHistory, readDamageHistory} from "./damage-history.mjs";
import {messageCriticalFailure, withoutRollOutcome} from "./roll-outcomes.mjs";

const combat = () => game.modules.get("swade-better-combat")?.api;
const text = (key, data) => t(`${MODULE_ID}.InlineDamage.${key}`, data);
const QUERY = `${MODULE_ID}.inlineDamage`;
const RESOLUTION_QUERY = `${MODULE_ID}.damageResolution`;
const pending = new Map();
const reverting = new Set();
let toolsOutcome;
let toolsDefense;
export const setInlineAttackOutcome = resolver => { toolsOutcome = resolver; };
export const setInlineDamageDefense = resolver => { toolsDefense = resolver; };
export const inlineDamageDefense = (actor, context) => context.inlineDamage && context.hitLocation ? toolsDefense?.(actor, context.hitLocation) : undefined;

export function resolutionKey(message, token) {
  if (message.damageResolutionKey) return message.damageResolutionKey;
  const id = message.inlineDamageResultId ?? message.getFlag(MODULE_ID, `inlineDamage.${token.id}`)?.id;
  if (id) return id;
  const adjustment = message.flags?.["swade-better-combat"]?.adjustment ?? message.flags?.["swade-tools"]?.gmmod;
  const data = JSON.stringify([damageRoll(message)?.toJSON(), adjustment]);
  let hash = 2166136261;
  for (let i = 0; i < data.length; i++) hash = Math.imul(hash ^ data.charCodeAt(i), 16777619);
  return `roll-${hash >>> 0}-${data.length}`;
}

export function damageResolution(message, token) {
  const saved = message.getFlag(MODULE_ID, resolutionPath(message, token));
  return saved && saved.resultKey === resolutionKey(message, token) ? saved : null;
}

const resolutionPath = (message, token) => message.templateDamageId
  ? `templateDamageResolutions.${message.templateDamageId}.${token.id}` : `damageResolutions.${token.id}`;

export function automaticDamageCardUpdates(token, {id, roll, context, state, reason, shot, raise, undo}) {
  return {
    [`flags.${MODULE_ID}.inlineDamage.${token.id}`]: {id, roll, context, shot, raise, action: "damage"},
    [`flags.${MODULE_ID}.damageResolutions.${token.id}`]: {resultKey: id, state, final: true, undo: undo ?? null,
      ...(reason && {reason})}
  };
}

async function saveResolution({messageId, targetUuid, resultKey, state, final, templateDamageId, lingeringDamage}, {user}, undo) {
  const original = game.messages.get(messageId), token = foundry.utils.fromUuidSync(targetUuid);
  const message = !original ? null : lingeringDamage ? lingeringDamageMessage(original, token)
    : templateDamageId ? inlineDamageMessage(original, targetUuid, templateDamageId) : original;
  if (!user.isGM || !message || !token?.actor?.testUserPermission(user, "OWNER") || !["damaged", "soaked", "none"].includes(state)
    || !messageTargets(message, messageContext(message)).some(target => target.uuid === targetUuid)) throw new Error(text("Unavailable"));
  if (resultKey !== resolutionKey(message, token)) return;
  const previous = damageResolution(message, token);
  if (previous?.final) return;
  await original.setFlag(MODULE_ID, resolutionPath(message, token), {resultKey, state, final: !!final, undo: undo ?? null});
}

async function unlockResolution({messageId, targetUuid, resultKey}, {user}) {
  const message = game.messages.get(messageId), token = foundry.utils.fromUuidSync(targetUuid);
  if (!message || !user.isGM || !messageTargets(message, messageContext(message)).some(target => target.uuid === targetUuid)) throw new Error(text("Unavailable"));
  if (resultKey !== resolutionKey(message, token)) return;
  if (damageResolution(message, token)?.undo) return;
  await message.unsetFlag(MODULE_ID, `damageResolutions.${token.id}`);
}

export async function unlockDamageResolution(message, token) {
  const request = {messageId: message.id, targetUuid: token.uuid, resultKey: resolutionKey(message, token)};
  if (!game.user.isGM) throw new Error(text("NeedsGM"));
  return unlockResolution(request, {user: game.user});
}

export async function recordDamageResolution(message, token, state, final = true, undo) {
  token = token?.document ?? token;
  if (!message?.id || !token?.actor) return;
  const original = game.messages.get(message.id);
  if (original?.isContentVisible && !message.inlineDamageTargetUuid && !message.lingeringDamage
    && !messageTargets(original, messageContext(original)).some(target => target.uuid === token.uuid)) return;
  const request = {messageId: message.id, targetUuid: token.uuid, resultKey: resolutionKey(message, token), state, final,
    templateDamageId: message.templateDamageId, lingeringDamage: message.lingeringDamage};
  if (!game.user.isGM) throw new Error(text("NeedsGM"));
  return saveResolution(request, {user: game.user}, undo);
}

export async function revertDamageResolution(message, token, resultKey) {
  const original = game.messages.get(message.id);
  token = foundry.utils.fromUuidSync(token.uuid);
  if (!game.user.isGM || !token?.actor?.isOwner || !original?.visible || original.isContentVisible === false) {
    throw new Error(text("Unavailable"));
  }
  const current = message.lingeringDamage ? lingeringDamageMessage(original, token)
    : message.inlineDamageTargetUuid ? inlineDamageMessage(original, token.uuid, message.templateDamageId) : original;
  const resolution = current && damageResolution(current, token);
  if (!resolution?.final || !resolution.undo || resolution.resultKey !== resultKey
    || !messageTargets(current, messageContext(current)).some(target => target.uuid === token.uuid)) throw new Error(text("Unavailable"));
  const actor = token.actor;
  if (reverting.has(actor.uuid)) return;
  reverting.add(actor.uuid);
  try {
    await loadDamageHistory(original);
    const sources = readDamageHistory(original, token, resultKey)?.sources;
    const undo = {...resolution.undo, effects: resolution.undo.effects.map(change => ({...change,
      removedSource: sources?.[change.id] ?? change.removedSource}))};
    await restoreDamageState(actor, undo);
    await original.unsetFlag(MODULE_ID, resolutionPath(current, token));
  } finally { reverting.delete(actor.uuid); }
}

export function damageSource(message, context = messageContext(message)) {
  const uuid = context.itemUuid ?? message.flags?.["swade-better-powers"]?.powerCast?.itemUuid
    ?? message.flags?.["swade-hud"]?.powerCast?.itemUuid;
  return combat()?.attackSource?.(message) || (uuid && foundry.utils.fromUuidSync(uuid)) || messageSources(message).item;
}

export function inlineDamageOptions(message, action, preview = false, item = damageSource(message), targetUuid) {
  if (!item) return null;
  const powers = game.modules.get("swade-better-powers")?.api;
  const projected = item.type === "power" && powers?.getPowerDamageOptions?.(message, {action, preview, manual: true});
  const variant = item.system.actions?.additional?.[action];
  const base = variant?.type === "damage" && variant.override || item.system.damage;
  if (projected?.hasDamage) return projected;
  const formula = combat()?.weaponDamageFormula?.(item, {dmgOverride: base, sbsTargetingAction: action,
    betterCombatAttack: message.flags?.["swade-better-combat"]?.attack, sbeInlineTargetUuid: targetUuid}) ?? base;
  const projection = formula?.trim() ? {hasDamage: true, formula, options: {dmgOverride: base, additionalMods: []}} : null;
  if (projection) {
    projection.options.additionalMods.push(...combat()?.maneuverDamageModifiers?.(message) ?? []);
    Hooks.callAll("swadeBetterEffectsInlineDamageOptions", message, projection);
  }
  return projection;
}

export function inlineDamageActions(message, item = damageSource(message)) {
  if (!item) return [];
  const preferred = message.flags?.["swade-tools"]?.damageaction;
  const actions = ["damage", ...Object.entries(item.system.actions?.additional ?? {}).filter(([, action]) => action.type === "damage").map(([key]) => key)];
  return actions.flatMap(key => {
    const preview = inlineDamageOptions(message, key, true, item);
    if (!preview?.hasDamage) return [];
    return [{key, name: item.system.actions?.additional?.[key]?.name ?? text("Damage"), preferred: key === preferred, formula: preview.formula}];
  });
}

export function inlineAttackOutcome(message, token, context = messageContext(message), item = damageSource(message, context)) {
  if (isDamageMessage(message)) return {hit: true, raise: false};
  const called = messageCalledShot(message);
  const conditional = called ? 0 : traitAdjustment(withoutRollOutcome(context), token).value - (context.traitApplied ?? 0);
  const api = combat();
  const native = api?.attackOutcome?.(message, token, conditional, called?.targetNumber);
  if (native) {
    if (!native.raise) return {...native, raises: 0};
    const attack = message.flags?.["swade-better-combat"]?.attack;
    const row = attack?.targets?.find(target => target.uuid === token.uuid);
    const shotsFor = api.attackRollShots?.(message, attack);
    const shots = shotsFor?.(row, conditional, called?.targetNumber ?? row?.tn, false) ?? [];
    const hitShots = new Set(native.shots?.filter(shot => shot.raise).map(shot => shot.shot));
    const raises = Math.max(1, ...shots.filter(shot => hitShots.has(shot.shot) && Number.isFinite(shot.raises)).map(shot => shot.raises));
    return {...native, raises};
  }
  const tools = !called && toolsOutcome?.(message, token);
  if (tools) return tools;
  const nativeTN = message.flags?.["swade-hud"]?.nativeAttack?.targets?.[token.id]?.targetNumber;
  const roll = damageRoll(message), total = roll?.total + rollAdjustment(message);
  const weapon = item?.type === "weapon" || item?.type === "shield" && item.system?.isMelee;
  const melee = weapon && (context.roll ?? []).includes("melee");
  const tn = called?.targetNumber ?? nativeTN ?? (melee ? token.actor?.system.stats?.parry?.value ?? 4 : 4);
  const margin = total + conditional - tn;
  const hit = !messageCriticalFailure(message, roll) && margin >= 0;
  const raises = hit ? Math.floor(margin / 4) : 0;
  return {hit, raise: raises > 0, raises};
}

export function attackRollResults(message, context, view = {}) {
  if (!context.roll?.includes("attack")) return [];
  const item = view.item ??= damageSource(message, context);
  const weapon = item?.type === "weapon" || item?.type === "shield" && item.system?.isMelee;
  const recorded = message.flags?.["swade-better-combat"]?.attack ?? message.flags?.["swade-hud"]?.nativeAttack;
  if (!weapon && !recorded) return [];
  const visible = (view.targets ??= messageTargets(message, context))
    .filter(token => token.actor && (!token.hidden || game.user.isGM || token.isOwner));
  return visible.map(token => ({token, ...inlineAttackOutcome(message, token, context, item)}));
}

async function save({messageId, targetUuid, targetUuids = [targetUuid], result}, {user}) {
  const message = game.messages.get(messageId), token = foundry.utils.fromUuidSync(targetUuid);
  const item = message && damageSource(message);
  if (!message || !item?.actor?.testUserPermission(user, "OWNER") || !token?.actor
    || !messageTargets(message, messageContext(message)).some(target => target.uuid === targetUuid)) throw new Error(text("Unavailable"));
  if (token.hidden && !user.isGM && !token.testUserPermission(user, "OWNER")) throw new Error(text("Unavailable"));
  if (!user.isGM && (message.blind || message.whisper.length && !message.whisper.includes(user.id) && message.author.id !== user.id)) throw new Error(text("Unavailable"));
  const roll = Roll.fromData(result.roll);
  if (!roll._evaluated || !Number.isFinite(roll.total) || result.context?.actorUuid !== item.actor.uuid
    || result.context?.itemUuid !== item.uuid || result.context?.targetUuids?.length !== 1 || result.context.targetUuids[0] !== targetUuid) throw new Error(text("Unavailable"));
  const allowed = new Map(messageTargets(message, messageContext(message)).map(token => [token.uuid, token]));
  if (!Array.isArray(targetUuids) || !targetUuids.length || targetUuids.some(uuid => !allowed.has(uuid)
    || allowed.get(uuid).hidden && !user.isGM && !allowed.get(uuid).testUserPermission(user, "OWNER"))) throw new Error(text("Unavailable"));
  await message.update(Object.fromEntries([...new Set(targetUuids)].map(uuid =>
    [`flags.${MODULE_ID}.inlineDamage.${allowed.get(uuid).id}`, sharedDamageResult(result, uuid)])));
}

export function templateDamageRecords(message) {
  return Object.values(message.getFlag(MODULE_ID, "templateDamage") ?? {}).filter(record => record.messageId === message.id);
}

export async function saveTemplateDamage(message, roll, targets, label) {
  if (!game.user.isGM || !message.isOwner || !roll._evaluated) throw new Error(text("Unavailable"));
  const id = foundry.utils.randomID();
  const context = {...messageContext({significantRoll: roll, getFlag: () => undefined}),
    targetUuids: targets.map(token => token.uuid), rollType: "damage", inlineDamage: true};
  const snapshot = {flags: {[MODULE_ID]: {context}}, getFlag: () => context,
    updateSource: changes => Object.entries(changes).forEach(([path, value]) => foundry.utils.setProperty(snapshot, path, value))};
  await snapshotDamageFormulas(snapshot);
  const record = {id, messageId: message.id, label, roll: roll.toJSON(), context: snapshot.flags[MODULE_ID].context};
  await message.setFlag(MODULE_ID, `templateDamage.${id}`, record);
  return roll;
}

export function inlineDamageMessage(message, targetUuid, templateDamageId) {
  const token = foundry.utils.fromUuidSync(targetUuid);
  const saved = token && message.getFlag(MODULE_ID, templateDamageId ? `templateDamage.${templateDamageId}` : `inlineDamage.${token.id}`);
  if (!saved || (templateDamageId ? saved.messageId !== message.id || !saved.context.targetUuids.includes(targetUuid)
    : saved.context.targetUuids[0] !== targetUuid)) return null;
  const roll = Roll.fromData(saved.roll);
  const context = saved.context;
  const called = templateDamageId ? null : roll.options?.["swade-better-called-shots"] ?? messageCalledShot(message);
  return {documentName: "ChatMessage", id: message.id, uuid: message.uuid, author: message.author, speaker: message.speaker,
    visible: message.visible, isContentVisible: message.isContentVisible, whisper: [...message.whisper], blind: message.blind,
    inlineDamageTargetUuid: targetUuid, significantRoll: roll, rolls: [roll],
    inlineDamageResultId: saved.id, templateDamageId,
    flags: {[MODULE_ID]: {context}, ...(called && {"swade-better-called-shots": {shot: called}})},
    getFlag: (scope, key) => {
      if (scope === MODULE_ID && key === "context") return context;
      if (scope === "swade" && key === "targets") return [{uuid: targetUuid, name: token.name}];
      if (templateDamageId && scope === "swade-better-combat" && key === "adjustment") return 0;
      return message.getFlag(scope, key);
    }};
}

export function lingeringDamageMessage(message, token, roll) {
  const result = message.getFlag(MODULE_ID, "lingeringResult");
  if (result?.replaced) return null;
  const saved = result?.damage;
  if (!token || !saved?.context.targetUuids.includes(token.uuid)) return null;
  roll ??= Roll.fromData(saved.roll);
  return {id: message.id, uuid: message.uuid, author: message.author, speaker: message.speaker,
    visible: message.visible, isContentVisible: message.isContentVisible, whisper: message.whisper, blind: message.blind,
    lingeringDamage: true, significantRoll: roll, rolls: [roll],
    getFlag(scope, key) {
      if (scope === MODULE_ID && key === "context") return saved.context;
      if (scope === "swade" && key === "targets") return [{uuid: token.uuid, name: token.name}];
      return message.getFlag(scope, key);
    }};
}

export async function rollInlineDamage(message, targetUuid, {allTargets = false, damageAction} = {}) {
  const key = `${message.id}:${allTargets ? "all" : targetUuid}`;
  if (!allTargets && pending.has(`${message.id}:all`)) return pending.get(`${message.id}:all`);
  if (pending.has(key)) return pending.get(key);
  const task = performRoll(message, targetUuid, allTargets, damageAction);
  pending.set(key, task);
  try { return await task; } finally { pending.delete(key); }
}

async function performRoll(message, targetUuid, allTargets, damageAction, recipientSet) {
  const item = damageSource(message), targets = messageTargets(message, messageContext(message));
  const eligible = targets.filter(target => target.actor && (!target.hidden || game.user.isGM || target.isOwner)
    && (!recipientSet || recipientSet.has(target.uuid)) && !damageResolution(message, target));
  const token = allTargets ? eligible.find(token => token.uuid === targetUuid) ?? eligible[0] : eligible.find(token => token.uuid === targetUuid);
  if (message.visible === false || message.isContentVisible === false || !item?.actor?.isOwner || !token?.actor) throw new Error(text("Unavailable"));
  targetUuid = token.uuid;
  const recipients = allTargets ? eligible.map(target => target.uuid) : [targetUuid];
  if (isDamageMessage(message)) {
    const original = damageRoll(message), copy = original.clone();
    const adjustment = rollAdjustment(message);
    if (adjustment) copy.terms.push(new foundry.dice.terms.OperatorTerm({operator: adjustment < 0 ? "-" : "+"}),
      new foundry.dice.terms.NumericTerm({number: Math.abs(adjustment)}));
    const roll = CONFIG.Dice.DamageRoll.fromTerms(copy.terms);
    const context = structuredClone(messageContext(message));
    Object.assign(context, {actorUuid: item.actor.uuid, itemUuid: item.uuid, targetUuids: [targetUuid], inlineDamage: true, rollType: "damage"});
    roll.ap = original.ap; roll.isHeavyWeapon = original.isHeavyWeapon;
    setRollContext(roll, context); await roll.evaluate();
    return persistRoll(message, targetUuid, recipients, roll, context, {});
  }
  const actions = inlineDamageActions(message);
  let action = actions.find(entry => entry.key === damageAction)?.key ?? actions.find(entry => entry.preferred)?.key ?? actions[0]?.key;
  if (!action) return;
  if (!damageAction && actions.length > 1 && !actions.some(entry => entry.preferred)) {
    action = await foundry.applications.api.DialogV2.wait({window: {title: text("ChooseAction")}, classes: ["sbe-app"], rejectClose: false,
      buttons: actions.map(entry => ({action: entry.key, label: entry.name}))});
    if (!action) return;
  }
  const projection = inlineDamageOptions(message, action, true, item, targetUuid);
  if (!projection) return;
  const attack = message.flags?.["swade-better-combat"]?.attack;
  if (item.type === "weapon" && allTargets && !recipientSet && recipients.length > 1 && combat()?.weaponDamageFormula) {
    const bands = Map.groupBy([targetUuid, ...recipients.filter(uuid => uuid !== targetUuid)], uuid =>
      combat().weaponDamageFormula(item, {...projection.options, sbsTargetingAction: action,
        betterCombatAttack: attack, sbeInlineTargetUuid: uuid}));
    if (bands.size > 1) {
      let first;
      for (const group of bands.values()) {
        const roll = await performRoll(message, group[0], true, action, new Set(group));
        if (!roll) return first;
        first ??= roll;
      }
      return first;
    }
  }
  let outcome = inlineAttackOutcome(message, token);
  if (outcome.shots?.length > 1) {
    const shot = await foundry.applications.api.DialogV2.wait({window: {title: text("ChooseHit")}, classes: ["sbe-app"], rejectClose: false,
      buttons: outcome.shots.map(hit => {
        const key = hit.raise ? "SWADE.Raise" : "SWADE.Success";
        const translated = game.i18n.localize(key);
        return {action: String(hit.shot), label: text("Shot", {number: hit.shot + 1,
          outcome: translated === key ? text(hit.raise ? "ShotRaise" : "ShotSuccess") : translated})};
      })});
    const selected = outcome.shots.find(hit => String(hit.shot) === String(shot));
    if (!selected) return;
    outcome = {...outcome, ...selected};
  }
  const variant = item.system.actions?.additional?.[action];
  const options = projection.options;
  if (item.system.actions?.dmgMod) options.additionalMods.push({label: item.name, value: item.system.actions.dmgMod});
  if (variant?.modifier) options.additionalMods.push({label: variant.name, value: variant.modifier});
  const raise = outcome.hit && outcome.raise;
  const called = messageCalledShot(message);
  if (raise && !combat() && !called) options.additionalMods.push({label: game.i18n.localize("SWADE.BonusDamage"),
    value: `+${item.system.bonusDamageDice ?? 1}d${item.system.bonusDamageDie ?? 6}x`});
  const roll = await item.rollDamage({...options, betterCombatAttack: attack, suppressChat: false, sbeInlineTargetUuid: targetUuid,
    betterCombatRaise: raise && !called, betterCombatAttackId: attack?.id ?? message.id,
    ...(called && {"swade-better-called-shots": {...called, raisedAttack: raise}}),
    ap: options.ap ?? variant?.ap, isHeavyWeapon: options.isHeavyWeapon ?? variant?.isHeavyWeapon, sbsTargetingAction: action,
    effectFlags: [...(options.effectFlags ?? []), ...damageFlagsFromAttack(messageContext(message), targetUuid)]});
  if (!roll) return;
  if (!combat()) {
    roll.ap = Number(options.ap ?? variant?.ap ?? item.system.ap ?? 0) + (item.actor.system.stats?.globalMods?.ap ?? []).reduce((sum, mod) => sum + Number(mod.value), 0);
    roll.isHeavyWeapon = !!(options.isHeavyWeapon || variant?.isHeavyWeapon || item.system.isHeavyWeapon);
  }
  const context = structuredClone(messageContext({significantRoll: roll, getFlag: () => undefined}));
  context.betterCombatAttackId = attack?.id ?? message.id;
  if (roll.terms[0]?.options?.["swade-better-combat"]?.damage?.stunCharge) context.betterCombatStunCharge = true;
  context.rollType = "damage"; context.targetUuids = [targetUuid]; context.inlineDamage = true;
  context.hitLocation = called?.id ?? (message.flags?.["swade-tools"]?.usecalled || "torso");
  context.ap = roll.ap; context.isHeavyWeapon = roll.isHeavyWeapon;
  const snapshot = {flags: {[MODULE_ID]: {context}}, getFlag: () => context,
    updateSource: changes => Object.entries(changes).forEach(([path, value]) => foundry.utils.setProperty(snapshot, path, value))};
  await snapshotDamageFormulas(snapshot);
  setRollContext(roll, snapshot.flags[MODULE_ID].context);
  if (!roll._evaluated) await roll.evaluate();
  return persistRoll(message, targetUuid, recipients, roll, snapshot.flags[MODULE_ID].context, {action, raise: outcome.raise, shot: outcome.shot});
}

async function persistRoll(message, targetUuid, recipients, roll, context, metadata) {
  const request = {messageId: message.id, targetUuid, targetUuids: recipients, result: {id: foundry.utils.randomID(), roll: roll.toJSON(), context, ...metadata}};
  if (game.user.isGM || message.isOwner) await save(request, {user: game.user});
  else if (game.users.activeGM) await game.users.activeGM.query(QUERY, request);
  else throw new Error(text("NeedsGM"));
  return roll;
}

export function registerInlineDamage() {
  CONFIG.queries[`${RESOLUTION_QUERY}.unlock`] = (request, context) => {
    if (!game.user.isGM) throw new Error(text("NeedsGM"));
    return unlockResolution(request, context);
  };
  CONFIG.queries[RESOLUTION_QUERY] = (request, context) => {
    if (!game.user.isGM) throw new Error(text("NeedsGM"));
    return saveResolution(request, context);
  };
  CONFIG.queries[QUERY] = (request, context) => {
    if (!game.user.isGM) throw new Error(text("NeedsGM"));
    return save(request, context);
  };
}
