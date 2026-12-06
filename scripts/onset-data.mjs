import {MODULE_ID} from "./constants.mjs";

export const ONSET_UNITS = {rounds: "Rounds_e9af9cdec8", minutes: "Minutes_4f846a84e7", hours: "Hours_21e8492938"};

export function onsetUnits(units) {
  return Object.hasOwn(ONSET_UNITS, units) ? units : "rounds";
}

export function onsetValue(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 1 ? number : null;
}

export function pendingOnset(effect) {
  return effect?.flags?.[MODULE_ID]?.pendingOnset ?? effect?.flags?.["swade-better-usables"]?.onset;
}
