import {MODULE_ID, SENSE_KEY, TEMPLATE} from "./constants.mjs";
import {senseText, vcrConfiguration, VCR_ADJUSTMENTS, VCR_EFFECTS, VCR_TINTS, VISOR_PRESETS} from "./visor-data.mjs";
import {createSensePreview, sensePreviewToken} from "./sense-preview.mjs";

const tokenKey = SENSE_KEY.slice("token.".length);
const prepareDetection = Symbol();
const isRecord = value => value && typeof value === "object" && !Array.isArray(value);
const inRange = (value, max) => Number.isFinite(value) && value >= 0 && value <= max;
const unlimitedVisionDefault = (visionMode, detectionModes) => visionMode === "darkvision"
  || detectionModes.basicSight?.enabled === true || detectionModes.seeAll?.enabled === true;

export function senseConfiguration(value = {}) {
  const invalid = () => new Error(senseText("Invalid"));
  if (!isRecord(value)) throw invalid();
  const {enabled = null, visionMode = "", angle = null, range = null, detectionModes = {}, visor = "", intensity = 35} = value;
  if ((enabled !== null && typeof enabled !== "boolean") || typeof visionMode !== "string"
    || (angle !== null && !inRange(angle, 360)) || (range !== null && !inRange(range, Infinity)) || !isRecord(detectionModes)
    || typeof visor !== "string" || (visor !== "" && !Object.hasOwn(VISOR_PRESETS, visor)) || !inRange(intensity, 100)) throw invalid();
  const modes = Object.entries(detectionModes).map(([id, mode]) => {
    if (!isRecord(mode) || typeof mode.enabled !== "boolean") throw invalid();
    const range = mode.enabled ? mode.range ?? null : null;
    if (range !== null && !inRange(range, Infinity)) throw invalid();
    return [id, {enabled: mode.enabled, range}];
  });
  return {enabled, visionMode, angle, range, detectionModes: Object.fromEntries(modes), visor, intensity,
    ...(visor === "vcr" ? {vcr: vcrConfiguration(value.vcr)} : {})};
}

export function expandSenseChanges(phases) {
  for (const [phase, changes] of Object.entries(phases)) {
    if (!changes.some(change => change.key === tokenKey)) continue;
    const canvasConfig = CONFIG.Canvas;
    phases[phase] = changes.flatMap(change => {
      if (change.key !== tokenKey) return [change];
      if (change.type !== "override") return [];
      let sense;
      try { sense = senseConfiguration(change.value); }
      catch { return []; }

      // Foundry applies mode defaults and reinitializes sources through its native token override cycle.
      const projected = [];
      const add = (key, value, detection = false) => projected.push({...change, key, value, [prepareDetection]: detection});
      if (sense.enabled !== null) add("sight.enabled", sense.enabled, true);
      if (Object.hasOwn(canvasConfig.visionModes, sense.visionMode)) add("sight.visionMode", sense.visionMode);
      if (sense.angle !== null) add("sight.angle", sense.angle);
      if (sense.range !== null || unlimitedVisionDefault(sense.visionMode, sense.detectionModes)) {
        add("sight.range", sense.range, true);
      }
      for (const [id, mode] of Object.entries(sense.detectionModes)) {
        if (!id.includes(".") && Object.hasOwn(canvasConfig.detectionModes, id)) add(`detectionModes.${id}`, mode, true);
      }
      if (sense.visor && sense.intensity) {
        const {visor, intensity, vcr} = sense;
        add(`flags.${MODULE_ID}.sense`, {visor, intensity, ...(vcr ? {vcr} : {})});
      }
      return projected;
    });
  }
}

export function prepareSenseDetection(token, phase) {
  const changes = token.actor?.tokenActiveEffectChanges[phase];
  if (!changes?.some(change => change[prepareDetection])) return;
  // Token base preparation ran before the override. Normalize unlimited ranges and default sight modes.
  if (changes.some(change => change[prepareDetection] && change.key === "sight.range")) {
    token.sight.range ??= Infinity;
    if (!token._source.detectionModes.basicSight && !token.overrides.detectionModes?.basicSight) {
      delete token.detectionModes.basicSight;
    }
  }
  token._prepareDetectionModes();
}

export async function configureSense(value) {
  const rule = senseConfiguration(value);
  const states = {"": senseText("Inherit"), enabled: senseText("Enabled"), disabled: senseText("Disabled")};
  const selected = mode => mode == null ? "" : mode ? "enabled" : "disabled";
  const registry = config => Object.entries(config)
    .filter(([, mode]) => mode.tokenConfig)
    .map(([id, mode]) => [id, game.i18n.localize(mode.label)])
    .sort((a, b) => a[1].localeCompare(b[1], game.i18n.lang));
  const vision = new Map([["", senseText("Inherit")], ...registry(CONFIG.Canvas.visionModes)]);
  if (!vision.has(rule.visionMode)) vision.set(rule.visionMode, rule.visionMode);
  const modes = new Map(registry(CONFIG.Canvas.detectionModes));
  for (const id of Object.keys(rule.detectionModes)) if (!modes.has(id)) modes.set(id, id);
  const detectionModes = [...modes].map(([id, label], index) => ({id, label, index,
    state: selected(rule.detectionModes[id]?.enabled), range: rule.detectionModes[id]?.range ?? ""}));
  const visors = {"": senseText("NoVisor"), ...Object.fromEntries(Object.keys(VISOR_PRESETS).map(id => [id, senseText(id)]))};
  const vcr = vcrConfiguration(rule.vcr);
  const tints = Object.fromEntries(Object.keys(VCR_TINTS).map(id => [id, senseText(`Vcr.${id}`)]));
  const vcrEffects = Object.keys(VCR_EFFECTS).map(id => ({id, label: senseText(`Vcr.${id}`), checked: vcr[id]}));
  const vcrAdjustments = Object.entries(VCR_ADJUSTMENTS).map(([id, config]) => ({
    id, label: senseText(`Vcr.${id}`), value: vcr[id], ...config
  }));
  const token = sensePreviewToken();
  const content = await foundry.applications.handlebars.renderTemplate(`${TEMPLATE}/sense-config.hbs`, {
    rule, selected: selected(rule.enabled), states, visionModes: Object.fromEntries(vision),
    detectionModes, visors, vcr, tints, vcrEffects, vcrAdjustments, previewToken: token?.document.name,
    inputId: foundry.utils.randomID()
  });
  const readState = choice => choice === "" ? null : choice === "enabled";
  const readNumber = input => input.value === "" ? null : input.valueAsNumber;
  const readRule = controls => {
    const modes = [];
    for (const {id, index} of detectionModes) {
      const enabled = readState(controls[`detection-${index}`].value);
      if (enabled !== null) modes.push([id, {enabled, range: readNumber(controls[`range-${index}`])}]);
    }
    const data = {
      enabled: readState(controls.enabled.value), visionMode: controls.visionMode.value,
      angle: readNumber(controls.angle), range: readNumber(controls.visionRange), detectionModes: Object.fromEntries(modes),
      visor: controls.visor.value, intensity: Number(controls.intensity.value)
    };
    if (data.visor === "vcr") {
      data.vcr = {tint: controls["vcr-tint"].value};
      for (const {id} of vcrEffects) data.vcr[id] = controls[`vcr-${id}`].checked;
      for (const {id} of vcrAdjustments) data.vcr[id] = controls[`vcr-${id}`].valueAsNumber;
    }
    return senseConfiguration(data);
  };
  let preview;
  const dialog = foundry.applications.api.DialogV2.prompt({
    window: {title: senseText("Configure"), icon: "fa-solid fa-eye"},
    classes: ["sbe-app", "sbe-sense-dialog"], position: {width: 530}, modal: true, content, rejectClose: false,
    render: (_event, app) => {
      const form = app.element.querySelector(".sbe-sense-config");
      const controls = form.closest("form").elements;
      preview ??= createSensePreview(token);
      const vcrOptions = form.querySelector("[data-vcr-options]");
      const visor = form.querySelector('[name="visor"]');
      const update = () => {
        const selectedModes = Object.create(null);
        for (const row of form.querySelectorAll("[data-sbe-detection]")) {
          const enabled = row.querySelector("select").value === "enabled";
          row.querySelector("input").disabled = !enabled;
          if (enabled) selectedModes[row.dataset.sbeDetection] = {enabled};
        }
        const unlimited = unlimitedVisionDefault(form.querySelector('[name="visionMode"]').value, selectedModes);
        form.querySelector('[name="visionRange"]').placeholder = senseText(unlimited ? "Unlimited" : "Inherit");
        const intensity = form.querySelector('[name="intensity"]');
        intensity.disabled = visor.value === "";
        form.querySelector("output").value = `${intensity.value}%`;
        vcrOptions.hidden = visor.value !== "vcr";
        for (const input of vcrOptions.querySelectorAll("[data-vcr-effect]")) {
          input.disabled = !vcrOptions.querySelector(`[name="vcr-${input.dataset.vcrEffect}"]`).checked;
        }
        if (preview) {
          let value;
          try { value = readRule(controls); }
          catch { return; } // Keep the last valid preview while the user is typing.
          const phases = {initial: [{key: tokenKey, type: "override", value}]};
          expandSenseChanges(phases);
          preview.update(phases.initial);
        }
      };
      form.addEventListener("input", update);
      form.addEventListener("change", update);
      vcrOptions.addEventListener("toggle", () => {
        if (vcrOptions.open && !vcrOptions.hidden) vcrOptions.scrollIntoView({block: "nearest"});
      });
      update();
    },
    ok: {label: senseText("Save"), callback: (_event, button) => readRule(button.form.elements)}
  });
  return dialog.finally(() => preview?.close());
}
