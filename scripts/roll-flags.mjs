import {isWoundModifier, modifierFlags} from "./default-flags.mjs";
import {normalizeFlag, normalizeFlags, testPredicate} from "./rules.mjs";
import {ATTACK_RANGE_FLAGS, rollFlagsAtTarget} from "./attack-range.mjs";
import {damageTypeFlag} from "./damage-types.mjs";
import {isOutcomeFlag} from "./roll-outcomes.mjs";

const FREE_ATTACK = "SBE.FreeAttack";

export function registerFreeAttackPreset() {
  if (!game.modules.get("swade-better-combat")?.active) return;
  CONFIG.SWADE.rollModifiers.attack.modifiers.freeAttack = {label: FREE_ATTACK, value: 0};
}

export function actionNameFlag(item, {action, flavour} = {}) {
  const entries = item?.system?.actions?.additional;
  const selected = entries?.[action] ?? (flavour && Object.values(entries ?? {}).find(entry => entry.name === flavour));
  return normalizeFlag(selected?.name);
}

export function withGrantedRollFlags(context) {
  const rules = context.attackerRules?.filter(rule => rule.selector === "roll-flags"
    || (rule.selector === "damage-type" && context.rollType === "damage")) ?? [];
  if (!rules.length && !context.grantedRollFlags?.length) return context;
  const previous = new Set(context.grantedRollFlags);
  const base = context.roll.filter(flag => !previous.has(flag));
  const supplied = rules.filter(rule => rule.type === "add"
    && testPredicate(rule.predicate, {...context, roll: base, actor: rule.ownerFlags ?? []}))
    .flatMap(rule => {
      const flags = normalizeFlags(rule.value);
      if (rule.selector === "damage-type") return flags.filter(flag => damageTypeFlag(flag) && !context.excludedDamageTypes?.includes(flag));
      return flags.filter(flag => !context.excludedRollFlags?.includes(flag) && !(context.rollType === "trait" && isOutcomeFlag(flag)));
    });
  const grantedRollFlags = normalizeFlags(supplied).filter(flag => !base.includes(flag));
  return {...context, grantedRollFlags, roll: normalizeFlags([...base, ...grantedRollFlags])};
}

export function withModifierFlags(context, modifiers) {
  if (!Array.isArray(modifiers)) return withGrantedRollFlags(context);
  const previous = new Set(context.modifierOnlyFlags);
  const base = new Set(context.roll.filter(flag => !previous.has(flag) && !context.grantedRollFlags?.includes(flag)));
  const active = normalizeFlags(modifiers.flatMap(mod => {
    if (!mod || mod.ignore || isWoundModifier(mod)) return [];
    if (mod.label === FREE_ATTACK || mod.label === globalThis.game?.i18n?.localize(FREE_ATTACK)) return ["free-attack"];
    return Number(mod.value) === 0 ? [] : modifierFlags(mod, {includeLabel: false});
  }));
  return withGrantedRollFlags({...context, grantedRollFlags: [], roll: normalizeFlags([...base, ...active]),
    modifierOnlyFlags: active.filter(flag => !base.has(flag))});
}

export function damageFlagsFromAttack(context, targetUuid) {
  if (!context) return [];
  const roll = rollFlagsAtTarget({...context, roll: context.roll ?? []}, targetUuid);
  const portable = flag => flag === "called-shot" || flag.startsWith("called-shot-")
    || flag.startsWith("trapping-") || ATTACK_RANGE_FLAGS.includes(flag) || flag === "free-attack";
  const attackOnly = flag => isOutcomeFlag(flag) || /^(?:attack|trait|skill|attribute)$/.test(flag);
  return normalizeFlags([...(context.actionFlags ?? []).filter(flag => !attackOnly(flag)),
    ...roll.filter(portable)]);
}

export function withCalledShotFlags(context, shot) {
  const id = shot?.id ?? context.calledShotId;
  if (!id && !shot?.name) return context;
  const locations = normalizeFlags([id?.startsWith("item:") ? "" : id, normalizeFlag(shot?.name)]);
  const called = ["called-shot", ...locations.map(location => `called-shot-${location}`)];
  return withGrantedRollFlags({...context, grantedRollFlags: context.grantedRollFlags?.filter(flag => !called.includes(flag)),
    ...(shot?.tokenUuid && {targetUuids: [shot.tokenUuid], calledShotId: id, targetItemId: shot.itemId}),
    roll: normalizeFlags([...context.roll, ...called])});
}
