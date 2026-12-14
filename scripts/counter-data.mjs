import {MODULE_ID} from "./constants.mjs";

export const COUNTER_EFFECTS = {
  wounds: {id: "sbeWoundsCounter", label: "SBE.WoundedEffect", img: `modules/${MODULE_ID}/assets/icons/wounded.svg`},
  fatigue: {id: "sbeFatigueCount0", label: "SBE.FatiguedEffect", img: `modules/${MODULE_ID}/assets/icons/fatigued.svg`}
};

// SWADE Tools creates these icon-only statuses from the same counters.
const toolsCounterStatuses = ["woundst", "fatiguest"];
const toolsCounterIds = new Set(["woundswadetools0", "fatiguswadetools"]);

export function isToolsCounterEffect(effect) {
  return toolsCounterIds.has(effect.id) || toolsCounterStatuses.some(status => effect.statuses?.has(status));
}

export function effectCounter(effect) {
  const key = effect?.flags?.[MODULE_ID]?.counter;
  return Object.hasOwn(COUNTER_EFFECTS, key) ? key : undefined;
}

export function counterState(actor, key) {
  const data = actor?.system?.[key];
  if (!Number.isFinite(data?.value) || !Number.isFinite(data?.max)) return;
  return {value: Math.max(0, Math.floor(data.value)), max: Math.max(0, Math.floor(data.max))};
}

export function nextCounter(state, {delta, value}) {
  // Existing overflow is left to SWADE. A decrement can still reduce it one point at a time.
  return Math.max(0, Math.min(Math.max(state.max, state.value), value ?? state.value + delta));
}
