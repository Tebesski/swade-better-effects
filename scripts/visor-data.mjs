import {MODULE_ID} from "./constants.mjs";
import {t} from "./i18n.mjs";

export const senseText = key => t(`${MODULE_ID}.Sense.${key}`);

export const VISOR_PRESETS = Object.freeze({
  nightVision: 1, nightVisionBlue: 5,
  glitch: 2, retroGlitch: 6, interference: 3, vcr: 7,
  distortion: 4, chromaticAberration: 8, thermal: 9
});

export const VCR_TINTS = Object.freeze({untinted: 0, green: 1, blue: 2});
export const VCR_EFFECTS = Object.freeze({
  roll: false, image: true, vignette: true, scanlines: true, trackingNoise: true, wobble: true, snow: true
});
export const VCR_ADJUSTMENTS = Object.freeze({
  snowOpacity: {min: 0, max: 1, step: 0.01, initial: 0.3, effect: "snow"},
  trackingOpacity: {min: 0, max: 1, step: 0.01, initial: 1, effect: "trackingNoise"},
  tracking: {min: 0, max: 400, step: 0.1, initial: 258.6, effect: "trackingNoise"},
  tapeAge: {min: 1, max: 100, step: 0.1, initial: 70, effect: "trackingNoise"},
  rollPeriod: {min: 100, max: 10000, step: 1, initial: 1000, effect: "roll"},
  imageBlur: {min: 0, max: 5, step: 0.1, initial: 1.2, effect: "image"}
});

export function vcrConfiguration(value = {}) {
  const invalid = () => new Error(senseText("InvalidVcr"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const {tint = "untinted"} = value;
  if (typeof tint !== "string" || !Object.hasOwn(VCR_TINTS, tint)) throw invalid();
  const settings = {tint};
  for (const [key, initial] of Object.entries(VCR_EFFECTS)) {
    const effect = value[key] ?? initial;
    if (typeof effect !== "boolean") throw invalid();
    settings[key] = effect;
  }
  for (const [key, {min, max, initial}] of Object.entries(VCR_ADJUSTMENTS)) {
    const adjustment = value[key] ?? initial;
    if (!Number.isFinite(adjustment) || adjustment < min || adjustment > max) throw invalid();
    settings[key] = adjustment;
  }
  return settings;
}
