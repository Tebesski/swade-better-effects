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

export function deferArcaneResistance(targets) {
  if (targets.length < 2) return false;
  const rank = resistance(targets[0].actor)?.rank;
  return targets.slice(1).some(target => resistance(target.actor)?.rank !== rank);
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
  for (const token of targets) {
    const effect = protection(context, token, token.actor);
    if (effect && token.uuid) {
      context.arcaneProtection[token.uuid] = {label: effect.name, value: -effect.flags[powers].arcaneProtection};
    }
  }
}

export function applyArcaneResistanceToTrait(context, actor, result) {
  // Resistance is for casts targeting this actor, including allied casts.
  // A defense, maintenance request or opposed roll is a separate roll.
  if (!casting(context)) return;
  const eligible = resistance(actor);
  if (!eligible || result.applied.some(mod => existingResistance(mod.label, eligible.edge))) return;
  result.value -= eligible.rank;
  result.applied.push({label: eligible.edge.name, value: -eligible.rank});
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
  if (sourceFlag("mundane") || !["power", "magic", "magical", "arcane-damage"].some(sourceFlag)) return;
  const eligible = resistance(actor);
  if (!eligible || rules.some(rule => ["incoming-damage", "resistance", "target-roll:damage", "target-roll:targetDamage"].includes(rule.selector)
    && existingResistance(rule.label, eligible.edge))) return;
  rules.push({selector: "incoming-damage", type: "add", value: -eligible.rank, label: eligible.edge.name});
}
