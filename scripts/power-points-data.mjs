import {flagMatcher, normalizeFlags, normalizePattern} from "./rules.mjs";
import {effectLevel, levelValue} from "./effect-levels.mjs";

export function poolFilter(data) {
  const flags = Array.isArray(data?.flags) ? data.flags : String(data?.flags ?? "").split(",");
  return {flags: [...new Set(flags.map(normalizePattern).filter(Boolean))], choose: data?.choose === true};
}

export function powerPointPools(pools, entries, {generalRemoved = false, worldNoPP = false, generalName = "General"} = {}) {
  const byArcane = new Map(entries.filter(entry => typeof entry?.arcane === "string").map(entry => [entry.arcane, entry]));
  return Object.entries(pools ?? {}).flatMap(([key, pool]) => {
    const entry = byArcane.get(key);
    if (!Number.isFinite(pool?.max) || (entry?.noPowerPoints ?? worldNoPP) || key === "general" && generalRemoved) return [];
    // SWADE always provides a dormant General pool, even for actors with only named entries.
    if (key === "general" && !entry && !pool.max && !pool.value && Object.keys(pools).length > 1) return [];
    return [{id: entry?.id ?? key, key, name: entry?.name || (key === "general" ? generalName : key),
      flags: normalizeFlags([key, entry?.name, ...normalizeFlags(entry?.flags)])}];
  });
}

export function matchingPools(pools, flags) {
  if (!flags.length) return pools;
  const matchers = flags.map(flagMatcher);
  return pools.filter(pool => pool.flags.some(flag => matchers.some(match => match(flag))));
}

export function adjustedPoolMaximum(value, type, amount) {
  let next;
  switch (type) {
    case "add": next = value + amount; break;
    case "subtract": next = value - amount; break;
    case "multiply": next = value * amount; break;
    case "override": next = amount; break;
    case "upgrade": next = Math.max(value, amount); break;
    case "downgrade": next = Math.min(value, amount); break;
  }
  return Number.isFinite(next) ? next : value;
}

export function maximumAdjustment(amount, effect) {
  const value = levelValue(amount, effect);
  return String(value ?? "").trim() && Number.isFinite(Number(value)) ? Number(value) : null;
}

export function restoreFormula(formula, effect) {
  return String(formula ?? "").trim().replace(/@level\b/g, String(effect ? effectLevel(effect) : 1));
}

export function restoredPoolValue(pool, source, rolled) {
  if (!Number.isFinite(rolled)) return null;
  const restored = Math.min(Math.max(0, Math.floor(rolled)), Math.max(0, pool.max - pool.value));
  return restored > 0 ? (source?.value ?? pool.value) + restored : null;
}
