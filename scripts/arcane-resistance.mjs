import {normalizeFlag} from "./rules.mjs";

const ranks = new Map([["arcane-resistance", 2], ["improved-arcane-resistance", 4]]);
const protectionLabel = "arcane-protection";
const powers = "swade-better-powers";

function existingResistance(label, edge) {
  const key = normalizeFlag(label);
  return !!key && (ranks.has(key) || key === normalizeFlag(edge.name));
}

function resistance(actor) {
  let rank = 0, edge;
  for (const item of actor?.itemTypes?.edge ?? []) {
    const id = normalizeFlag(item.system.swid);
    const value = ranks.get(id) ?? ranks.get(normalizeFlag(item.name)) ?? 0;
    if (value <= rank) continue;
    rank = value;
    edge = item;
  }
  return edge && {edge, rank};
}

function castingResistance(context, token, actor) {
  const uuid = (token?.document ?? token)?.uuid;
  if (context?.arcaneResistance && uuid) return context.arcaneResistance[uuid];
  const entry = resistance(actor);
  if (!entry) return;
  if (context) {
    const disposition = (token?.document ?? token)?.disposition;
    // Unknown dispositions can occur on old cards. Preserve their original
    // behaviour unless a trapping or the caster clearly establishes intent.
    if (!hostilePower(context, token, actor) && (context.actorUuid && context.actorUuid === actor?.uuid
      || context.item?.includes("friendly-power") || context.roll?.includes("friendly-power") && !context.attacker?.includes("friendly-power")
      || disposition != null && (context.sourceDisposition != null || context.tokenUuid))) return;
  }
  return {label: entry.edge.name, value: -entry.rank};
}

export function deferArcaneResistance(targets, context) {
  if (targets.length < 2) return false;
  const penalty = target => castingResistance(context, target, target.actor)?.value;
  const first = penalty(targets[0]);
  return targets.some(target => penalty(target) !== first);
}

function hostilePower(context, token, actor) {
  if (context.actorUuid && context.actorUuid === actor?.uuid) return false;
  const hasFlag = flag => context.item?.includes(flag) || context.roll?.includes(flag) && !context.attacker?.includes(flag);
  if (hasFlag("friendly-power")) return false;
  if (hasFlag("hostile-power")) return true;
  const source = context.sourceDisposition ?? (context.tokenUuid && globalThis.foundry?.utils.fromUuidSync(context.tokenUuid)?.disposition);
  const target = (token?.document ?? token)?.disposition;
  return Math.sign(source) * Math.sign(target) === -1;
}

function protection(context, token, actor) {
  if (!hostilePower(context, token, actor)) return null;
  let strongest;
  for (const effect of actor?.effects ?? []) {
    const value = effect.flags?.[powers]?.arcaneProtection;
    if (effect.active && Number.isFinite(value) && value > (strongest?.flags[powers].arcaneProtection ?? 0)) strongest = effect;
  }
  return strongest;
}

function casting(context) {
  return context.rollType === "trait" && context.roll?.includes("power") &&
    !context.opposition && !context.response && !context.request && !context.resistance && !context.roll.includes("resist");
}

export function snapshotArcaneProtection(context, targets) {
  if (!casting(context)) return;
  context.arcaneProtection = {};
  delete context.arcaneResistance;
  const resistances = {};
  for (const target of targets) {
    const token = target.document ?? target;
    const edge = castingResistance(context, token, token.actor);
    if (edge && token.uuid) resistances[token.uuid] = edge;
    const effect = protection(context, token, token.actor);
    if (effect && token.uuid) {
      context.arcaneProtection[token.uuid] = {label: effect.name, value: -effect.flags[powers].arcaneProtection};
    }
  }
  context.arcaneResistance = resistances;
}

export function applyArcaneResistanceToTrait(context, actor, result, token) {
  if (!casting(context)) return;
  const eligible = castingResistance(context, token, actor);
  if (!eligible || result.applied.some(mod => existingResistance(mod.label, {name: eligible.label}))) return;
  result.value += eligible.value;
  result.applied.push({...eligible});
}

export function applyArcaneProtectionToTrait(context, token, actor, result) {
  if (!casting(context)) return;
  const effect = context.arcaneProtection ? null : protection(context, token, actor);
  const ward = effect ? {label: effect.name, value: -effect.flags[powers].arcaneProtection}
    : context.arcaneProtection?.[(token?.document ?? token)?.uuid];
  if (!ward || result.applied.some(mod => [protectionLabel, normalizeFlag(ward.label)].includes(normalizeFlag(mod.label)))) return;
  result.value += ward.value;
  result.applied.push({...ward, arcaneProtection: true});
}

export function appendArcaneProtectionDamage(context, token, actor, rules) {
  if (!context.roll?.includes("power") || context.item?.includes("mundane") ||
    context.roll?.includes("mundane") && !context.attacker?.includes("mundane")) return;
  const effect = protection(context, token, actor);
  if (!effect || rules.some(rule => rule.selector === "incoming-damage" &&
    [protectionLabel, normalizeFlag(effect.name)].includes(normalizeFlag(rule.label)))) return;
  rules.push({selector: "incoming-damage", type: "add", value: -effect.flags[powers].arcaneProtection, label: effect.name});
}

export function appendArcaneResistanceDamage(context, actor, rules) {
  const flags = context.roll ?? [];
  const sourceFlag = flag => context.item?.includes(flag) || flags.includes(flag) && !context.attacker?.includes(flag);
  const magic = ["power", "magic", "magical", "arcane-damage"].some(sourceFlag);
  const bonus = context.magicalDamageBonus;
  if (sourceFlag("mundane") || !magic && !(Number.isFinite(bonus) && bonus > 0)) return;
  const eligible = resistance(actor);
  if (!eligible || rules.some(rule => ["incoming-damage", "resistance", "target-roll:damage", "target-roll:targetDamage"].includes(rule.selector)
    && existingResistance(rule.label, eligible.edge))) return;
  rules.push({selector: "incoming-damage", type: "add", value: magic ? -eligible.rank : -Math.min(eligible.rank, bonus), label: eligible.edge.name});
}
