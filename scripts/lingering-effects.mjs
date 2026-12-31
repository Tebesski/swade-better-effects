import {MODULE_ID} from "./constants.mjs";

export const LINGERING_PARENT = "lingeringParent";
export const LINGERING_APPLIED_TURN = "lingeringAppliedTurn";
export const LINGERING_SCHEDULE = "lingeringSchedule";
export const LINGERING_REQUESTS = "lingeringRequests";
export const LINGERING_STATE = "lingeringState";
export const LEGACY_ROLL = "legacy";

export function lingeringBehaviours(config) {
  if (Array.isArray(config?.behaviours)) {
    const ids = new Set();
    return config.behaviours.filter(row => {
      if (!row || !/^(?:legacy|b[a-zA-Z0-9]{16})$/.test(row.id) || ids.has(row.id)
        || !["roll", "message", "macro", "restore-power-points"].includes(row.type)) return false;
      if (row.round !== null || row.type !== "roll") {
        if (!Number.isSafeInteger(row.round) || row.round < 1 || !["start", "end"].includes(row.timing)) return false;
      }
      ids.add(row.id);
      return true;
    });
  }
  if (!config || !("trait" in config || config.enabled)) return [];
  return [{...config, id: LEGACY_ROLL, type: "roll", round: null}];
}

export const hasLingeringSchedule = config => config?.enabled && Array.isArray(config.behaviours)
  && config.behaviours.some(row => Number.isSafeInteger(row?.round) && row.round > 0);

export function lingeringRollStateKey(id) {
  return !id || id === LEGACY_ROLL ? LINGERING_STATE : `${LINGERING_REQUESTS}.${id}`;
}

export function lingeringRollState(effect, binding) {
  if (!effect) return;
  const config = effect.getFlag(MODULE_ID, "lingering");
  const id = binding.behaviourId ?? LEGACY_ROLL;
  if (!config?.enabled || !lingeringBehaviours(config).some(row => row.id === id && row.type === "roll")) return;
  return effect.getFlag(MODULE_ID, lingeringRollStateKey(id));
}

export function lingeringCombatRound(applied, schedule, combatId, round) {
  if (schedule?.combatId) return schedule.combatId === combatId ? round - schedule.firstRound + 1 : null;
  if (applied?.combat && applied.round > 0) return applied.combat === combatId ? round - applied.round + 1 : null;
  return 1;
}

export function scheduledLingeringRows(config, fired, relativeRound, timing, immediate = false) {
  if (!config?.enabled || relativeRound < 1) return [];
  return lingeringBehaviours(config).filter(row => row.round === relativeRound && row.timing === timing
    && !(relativeRound === 1 && timing === "start" && !immediate) && !fired?.[row.id]);
}

export function isApplicationTurn(applied, combat, combatant, turn) {
  if (applied?.combat !== combat.id || !Number.isInteger(applied.round)) return false;
  if (turn.round < applied.round) return true;
  if (turn.round > applied.round) return false;
  return applied.combatant ? applied.combatant === combatant.id : applied.turn === turn.turn;
}

export function outcomeEffects(outcome) {
  const entries = Array.isArray(outcome.effects) ? outcome.effects
    : outcome.effectUuid ? [{uuid: outcome.effectUuid}] : [];
  return entries.filter(entry => typeof entry?.uuid === "string" && entry.uuid.trim())
    .map(entry => ({uuid: entry.uuid.trim(), removeWithParent: entry.removeWithParent !== false}));
}
