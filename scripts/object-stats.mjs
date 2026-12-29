import {OBJECT_STATS, OPERATIONS} from "./constants.mjs";
import {effectConditions} from "./effects.mjs";
import {levelValue} from "./effect-levels.mjs";
import {withSuppressionScope} from "./flag-changes.mjs";
import {documentFlags} from "./flags.mjs";
import {emptyPredicate, hasCondition, needsContext, numericChange, testPredicate} from "./rules.mjs";

const priorities = {multiply: 10, add: 20, subtract: 20, downgrade: 30, upgrade: 40, override: 50};

export function resolveObjectStats(item, limits) {
  return withSuppressionScope(item.actor, () => {
    const adjustments = [];
    let actorFlags;
    for (const effect of item.effects) {
      const changes = effect._source.system?.changes ?? [];
      if (!changes.some(change => Object.hasOwn(OBJECT_STATS, change.key)) || !effect.active) continue;
      const conditions = effectConditions(effect);
      for (const [index, change] of changes.entries()) {
        if (!Object.hasOwn(OBJECT_STATS, change.key) || !Object.hasOwn(OPERATIONS, change.type) || conditions[index] === null) continue;
        const predicate = conditions[index]?.predicate ?? emptyPredicate();
        if (needsContext(predicate)) continue;
        if (hasCondition(predicate) && !testPredicate(predicate, {actor: actorFlags ??= documentFlags(item.actor)})) continue;
        const value = String(levelValue(change.value, effect) ?? "").trim();
        if (!value || !Number.isFinite(Number(value))) continue;
        adjustments.push({field: OBJECT_STATS[change.key].field, type: change.type, value,
          priority: change.priority ?? priorities[change.type]});
      }
    }
    if (!adjustments.length) return limits;
    const result = {...limits};
    for (const {field, type, value} of adjustments.sort((left, right) => left.priority - right.priority)) {
      const next = numericChange(result[field], type, value);
      if (Number.isFinite(next)) result[field] = next;
    }
    return {max: Math.max(1, Math.trunc(result.max)), hardness: Math.max(0, Math.trunc(result.hardness))};
  });
}
