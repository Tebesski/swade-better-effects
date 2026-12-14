import {isWoundModifier, modifierFlags} from "./default-flags.mjs";
import {normalizeFlag, normalizeFlags} from "./rules.mjs";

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

export function withModifierFlags(context, modifiers) {
  if (!Array.isArray(modifiers)) return context;
  const previous = new Set(context.modifierOnlyFlags);
  const base = new Set(context.roll.filter(flag => !previous.has(flag)));
  const active = normalizeFlags(modifiers.flatMap(mod => {
    if (!mod || mod.ignore || isWoundModifier(mod)) return [];
    if (mod.label === FREE_ATTACK || mod.label === globalThis.game?.i18n?.localize(FREE_ATTACK)) return ["free-attack"];
    return Number(mod.value) === 0 ? [] : modifierFlags(mod);
  }));
  return {...context, roll: normalizeFlags([...base, ...active]), modifierOnlyFlags: active.filter(flag => !base.has(flag))};
}

export function withCalledShotFlags(context, shot) {
  const id = shot?.id ?? context.calledShotId;
  if (!id && !shot?.name) return context;
  const locations = normalizeFlags([id?.startsWith("item:") ? "" : id, normalizeFlag(shot?.name)]);
  return {...context, roll: normalizeFlags([...context.roll, "called-shot", ...locations.map(location => `called-shot-${location}`)])};
}
