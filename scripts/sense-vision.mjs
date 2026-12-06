import {MODULE_ID} from "./constants.mjs";
import {wrapMethod} from "./effects.mjs";
import {prepareSenseDetection} from "./sense.mjs";
import {visorFragmentShader} from "./visor-shader.mjs";
import {vcrConfiguration, VCR_TINTS, VISOR_PRESETS} from "./visor-data.mjs";
import {previewVisors} from "./sense-preview.mjs";

let visorTint;
export const activeVisorTint = () => visorTint;

export function registerSenseVision() {
  let filter, group;
  let animating = false;
  const animate = () => { filter.uniforms.uTime = (performance.now() / 1000) % 600; };

  function detach() {
    visorTint = undefined;
    if (!filter) return;
    canvas.app.ticker.remove(animate);
    animating = false;
    if (!group.destroyed) {
      const remaining = group.filters?.filter(entry => entry !== filter) ?? [];
      group.filters = remaining.length ? remaining : null;
    }
    filter.destroy();
    filter = group = undefined;
  }

  function refresh(visibility) {
    const source = visibility?.visionModeData.source;
    const settings = source?.active && !source.isBlinded && visibility.tokenVision
      ? source.isPreview ? previewVisors.get(source.object) : source.object?.document.getFlag(MODULE_ID, "sense") : null;
    const preset = Object.hasOwn(VISOR_PRESETS, settings?.visor) ? VISOR_PRESETS[settings.visor] : 0;
    const intensity = settings?.intensity / 100;
    if (!preset || !(intensity > 0 && intensity <= 1)) return detach();

    let vcr;
    if (preset === VISOR_PRESETS.vcr) {
      try { vcr = vcrConfiguration(settings.vcr); }
      catch { return detach(); }
    }
    if (group !== canvas.rendered) detach();
    if (!filter) {
      group = canvas.rendered;
      // Filter the composed scene after Foundry has applied lighting and fog of war.
      filter = new PIXI.Filter(undefined, visorFragmentShader, {
        uPreset: 0, uIntensity: 0, uTime: 0, uVcrTint: 0,
        uVcrDisplay: new Float32Array(4), uVcrPlayback: new Float32Array(4), uVcrTape: new Float32Array(2)
      });
    }
    if (!group.filters?.includes(filter)) group.filters = [...(group.filters ?? []), filter];
    const uniforms = filter.uniforms;
    uniforms.uPreset = preset;
    uniforms.uIntensity = intensity;
    if (vcr) {
      uniforms.uVcrTint = VCR_TINTS[vcr.tint];
      uniforms.uVcrDisplay.set([vcr.image, vcr.vignette, vcr.scanlines, vcr.wobble]);
      uniforms.uVcrPlayback.set([vcr.roll ? vcr.rollPeriod / 1000 : 0, vcr.snow ? vcr.snowOpacity : 0,
        vcr.trackingNoise ? vcr.trackingOpacity : 0, vcr.imageBlur]);
      uniforms.uVcrTape.set([vcr.tracking / 400, vcr.tapeAge / 100]);
    }
    visorTint = preset === VISOR_PRESETS.nightVision ? "green" : preset === VISOR_PRESETS.nightVisionBlue ? "blue"
      : vcr?.tint === "green" || vcr?.tint === "blue" ? vcr.tint : undefined;
    const needsAnimation = vcr ? Boolean((vcr.image && (vcr.roll || vcr.wobble)) || uniforms.uVcrPlayback[1] || uniforms.uVcrPlayback[2])
      : ![VISOR_PRESETS.distortion, VISOR_PRESETS.chromaticAberration, VISOR_PRESETS.thermal].includes(preset);
    if (needsAnimation && !animating) {
      animate();
      canvas.app.ticker.add(animate);
    } else if (!needsAnimation && animating) canvas.app.ticker.remove(animate);
    animating = needsAnimation;
  }

  Hooks.on("initializeVisionMode", refresh);
  Hooks.on("swadeBetterEffectsSensePreview", () => refresh(canvas.visibility));
  Hooks.on("canvasReady", board => refresh(board.visibility));
  Hooks.on("canvasTearDown", detach);
  wrapMethod(CONFIG.Token.documentClass.prototype, "applyActiveEffects", function (original, phase) {
    const result = original(phase);
    prepareSenseDetection(this, phase);
    return result;
  });
  // Changing only a visor touches token flags without forcing a vision-source rebuild.
  wrapMethod(CONFIG.Token.objectClass.prototype, "_onUpdate", function (original, changes, ...args) {
    const result = original(changes, ...args);
    if ("flags" in changes && canvas.ready && canvas.visibility.visionModeData.source?.object === this) {
      refresh(canvas.visibility);
    }
    return result;
  });
}
