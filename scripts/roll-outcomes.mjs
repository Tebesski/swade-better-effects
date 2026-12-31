import {normalizeFlags} from "./rules.mjs";

export const isOutcomeFlag = flag => /^(?:success|fail|critical-failure|raise-\d+)$/.test(flag);

export function outcomeFlags({total, targetNumber = 4, hit, raises, criticalFailure = false}) {
  if (hit === undefined && (!Number.isFinite(total) || !Number.isFinite(targetNumber))) return [];
  if (criticalFailure) return ["critical-failure", "fail"];
  if (!(hit ?? (total >= targetNumber))) return ["fail"];
  const count = raises ?? Math.floor((total - targetNumber) / 4);
  return count > 0 ? [`raise-${count}`] : ["success"];
}

export function withoutRollOutcome(context) {
  if (!context.roll?.some(isOutcomeFlag) && !context.grantedRollFlags?.some(isOutcomeFlag)) return context;
  return {...context, roll: context.roll?.filter(flag => !isOutcomeFlag(flag)),
    grantedRollFlags: context.grantedRollFlags?.filter(flag => !isOutcomeFlag(flag))};
}

export function withRollOutcome(context, result) {
  const flags = outcomeFlags(result);
  if (!flags.length) return context;
  const base = withoutRollOutcome(context);
  return {...base, roll: normalizeFlags([...(base.roll ?? []), ...flags])};
}

export function criticalFailure(roll) {
  if (roll?.isCritfail === true) return true;
  // Tools sometimes serializes trait dice as a generic SwadeRoll. Apply SWADE's
  // majority-of-ones rule to its pool as well, including the Wild Die.
  const dice = roll?.terms?.[0]?.dice ?? [];
  if (!dice.length) return false;
  const wild = dice.find(die => die.constructor?.name === "WildDie" || die.denomination === "w" || die.options?.flavor === "Wild Die");
  return dice.filter(die => die.total === 1).length > dice.length / 2 && (!wild || wild.total === 1);
}

export function messageCriticalFailure(message, roll) {
  // Native TraitRolls use SWADE's confirmation rules. Generic Tools rolls
  // have no native critical-failure flag and need the dice-based check.
  if (roll?.isValidTraitRoll && typeof message.isCritfail === "boolean") return message.isCritfail;
  return message.isCritfail === true || criticalFailure(roll);
}
