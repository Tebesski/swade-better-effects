import {MODULE_ID} from "./constants.mjs";
import {normalizeFlag} from "./rules.mjs";

export function maximumLevel(value = 1) {
  if (value === null || value === "") return null;
  const limit = Number(value);
  return Number.isSafeInteger(limit) && limit > 0 ? limit : 1;
}

export function effectLevel(effect) {
  const flags = effect?.flags?.[MODULE_ID];
  const level = Number(flags?.level);
  return Math.min(Number.isSafeInteger(level) && level > 0 ? level : 1,
    maximumLevel(flags?.maxLevel) ?? Number.MAX_SAFE_INTEGER);
}

export function stackableEffect(effect) {
  const limit = maximumLevel(effect?.flags?.[MODULE_ID]?.maxLevel);
  return limit === null || limit > 1;
}

export function effectLevelFlag(effect) {
  if (!Object.hasOwn(effect.flags?.[MODULE_ID] ?? {}, "maxLevel")) return "";
  const suffix = `-level-${effectLevel(effect)}`;
  const name = normalizeFlag(effect.name).slice(0, 80 - suffix.length).replace(/-+$/, "");
  return name ? name + suffix : "";
}

export const hasLevelReference = value => typeof value === "string" && /@level\b/.test(value);

export function levelValue(value, effect) {
  if (!hasLevelReference(value)) return value;
  const formula = value.replace(/@level\b/g, String(effectLevel(effect)));
  if (!/^[0-9+*/().\s-]+$/.test(formula) || formula.length > 128) return formula;
  try {
    const total = Roll.safeEval(formula);
    return Number.isFinite(total) ? total : undefined;
  } catch {
    return undefined;
  }
}
