import {MODULE_ID} from "./constants.mjs";

export const previewVisors = new WeakMap();

export function sensePreviewToken() {
  if (!globalThis.canvas?.ready || !canvas.visibility.tokenVision || !game.user.can("TOKEN_CONFIGURE")) return;
  const [token, second] = canvas.tokens.controlled;
  if (token?.isOwner && !second && !token._preview) return token;
}

export function createSensePreview(token) {
  if (!token) return;
  const scene = canvas.scene;
  const config = new foundry.applications.sheets.TokenConfig({document: token.document});
  let draft, latest, applied, frame, closed = false;

  function refresh() {
    frame = undefined;
    if (!draft?.rendered || !latest || closed || canvas.scene !== scene) return;
    const vision = latest.filter(change => !change.key.startsWith("flags."));
    const visual = latest.find(change => change.key === `flags.${MODULE_ID}.sense`);
    previewVisors.set(draft.object, visual?.value ?? null);
    if (foundry.utils.equals(vision, applied)) {
      Hooks.callAll("swadeBetterEffectsSensePreview");
      return;
    }
    applied = vision;
    // Start with the selected token's configured sight for each edit. The clone's
    // vision source uses Foundry's preview layers and stays out of fog exploration.
    draft.sight = foundry.utils.deepClone(token.document._source.sight);
    if (draft.sight.color) draft.sight.color = foundry.utils.Color.from(draft.sight.color);
    draft.detectionModes = foundry.utils.deepClone(token.document._source.detectionModes);
    const Effect = CONFIG.ActiveEffect.documentClass;
    for (const change of vision) {
      Effect.applyChange(draft, change);
      if (change.key === "sight.visionMode") Object.assign(draft.sight, draft._inflateVisionModeChange(change.value));
    }
    draft.sight.range ??= Infinity;
    draft._prepareDetectionModes();
    draft.object.initializeVisionSource();
    canvas.perception.update({initializeVisionModes: true, refreshVision: true});
  }

  function schedule() {
    if (draft && frame === undefined && !closed) frame = requestAnimationFrame(refresh);
  }

  const initialized = config._initializePreview().then(() => {
    draft = config._preview;
    if (closed || !draft?.rendered || canvas.scene !== scene) return;
    schedule();
  }).catch(error => console.warn(`${MODULE_ID} | Sense preview`, error));

  return {
    update(changes) { latest = changes; schedule(); },
    async close() {
      closed = true;
      if (frame !== undefined) cancelAnimationFrame(frame);
      await initialized;
      if (!draft) return;
      previewVisors.delete(draft.object);
      if (canvas.ready && canvas.scene === scene && !token.destroyed) {
        config._resetPreview();
        canvas.perception.update({initializeVisionModes: true, refreshVision: true});
      }
    }
  };
}
