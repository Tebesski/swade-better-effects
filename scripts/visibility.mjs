import {MODULE_ID} from "./constants.mjs";
import {wrapMethod} from "./effects.mjs";

export const hiddenFromPlayers = effect => effect?.flags?.[MODULE_ID]?.hideFromPlayers === true;
export const canSeeEffect = effect => game.user?.isGM || !hiddenFromPlayers(effect);

export function effectDisplayMode(effect) {
  if (effect.showIcon !== CONST.ACTIVE_EFFECT_SHOW_ICON.NEVER) return "both";
  return effect.flags?.["swade-hud"]?.showInEffectPanels ? "panel" : "hidden";
}

export function setEffectVisibility(source, mode, hideFromPlayers) {
  source.flags ??= {};
  if (mode) {
    source.showIcon = mode === "both" ? CONST.ACTIVE_EFFECT_SHOW_ICON.ALWAYS : CONST.ACTIVE_EFFECT_SHOW_ICON.NEVER;
    source.flags["swade-hud"] = {...source.flags["swade-hud"], showInEffectPanels: mode === "panel"};
  }
  if (hideFromPlayers !== undefined) {
    source.flags[MODULE_ID] = {...source.flags[MODULE_ID], hideFromPlayers};
  }
}

export function hidePrivateEffectRows(owner, html) {
  if (game.user.isGM || !owner?.effects) return;
  for (const row of html.querySelectorAll("[data-effect-uuid], [data-effect-id]")) {
    const effect = sheetEffect(owner, row);
    if (!canSeeEffect(effect)) (row.matches("details") ? row.closest("li") ?? row : row).remove();
  }
}

export function sheetEffect(owner, row) {
  const {effectId, effectUuid, parentId} = row.dataset;
  const parent = parentId && parentId !== owner.id ? owner.items?.get(parentId) : owner;
  const embedded = parent?.effects?.get(effectId);
  if (embedded && (!effectUuid || embedded.uuid === effectUuid)) return embedded;
  if (!effectUuid) return;
  try { return foundry.utils.fromUuidSync(effectUuid) ?? embedded; }
  catch { return embedded; } // A compendium UUID may be unavailable to synchronous lookup.
}

export function installEffectVisibility() {
  wrapMethod(CONFIG.ActiveEffect.documentClass.prototype, "_initialize", function (original, ...args) {
    const result = original(...args);
    if (!canSeeEffect(this)) this.showIcon = CONST.ACTIVE_EFFECT_SHOW_ICON.NEVER;
    return result;
  });
  const sheet = foundry.applications.api.DocumentSheetV2;
  if (sheet) wrapMethod(sheet.prototype, "_canRender", function (original, ...args) {
    if (this.document?.documentName === "ActiveEffect" && !canSeeEffect(this.document)) return false;
    return original(...args);
  });
  Hooks.on("renderApplicationV2", (app, html) => hidePrivateEffectRows(app.document, html));
  Hooks.on("updateActiveEffect", effect => {
    if (canSeeEffect(effect)) return;
    for (const app of foundry.applications.instances.values()) {
      if (app.document === effect || app.effect === effect) void app.close();
    }
  });
}
