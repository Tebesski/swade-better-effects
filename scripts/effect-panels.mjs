import {MODULE_ID} from "./constants.mjs";
import {effectLevel, effectLevelLimit, stackableEffect} from "./effect-levels.mjs";
import {effectCounter} from "./counter-data.mjs";
import {adjustCounterEffect} from "./counter-effects.mjs";
import {dismissGrant, grantSources, GRANT_SOURCE} from "./item-effects.mjs";
import {wrapMethod} from "./effects.mjs";
import {canSeeEffect, sheetEffect} from "./visibility.mjs";

const pending = new Map();
const report = error => ui.notifications.error(error.message, {console: true});

function sourceNames(document) {
  return grantSources(document).map(({uuid, name}) => {
    const source = foundry.utils.fromUuidSync(uuid);
    return source && canSeeEffect(source) && source.visible ? source.name || name : game.i18n.localize("SBE.LinkedSource");
  }).filter((name, index, names) => names.indexOf(name) === index).join(", ");
}

export function decorateEffectIcon(icon, document) {
  if (!icon || !canSeeEffect(document)) return;
  const showLevel = document.documentName === "ActiveEffect" && stackableEffect(document);
  const sources = sourceNames(document);
  if (!showLevel && !sources) return;
  const badges = icon.ownerDocument.createElement("span");
  badges.className = "sbe-effect-badges";
  if (showLevel) {
    const level = effectLevel(document);
    const badge = icon.ownerDocument.createElement("span");
    badge.className = "sbe-level-badge";
    badge.textContent = level;
    badge.title = game.i18n.format("SBE.EffectLevel", {level});
    badges.append(badge);
  }
  if (sources) {
    const link = icon.ownerDocument.createElement("i");
    link.className = "fa-solid fa-link sbe-source-badge";
    link.title = game.i18n.format("SBE.GrantedBy", {sources});
    link.dataset.tooltip = link.title;
    link.setAttribute("aria-label", link.title);
    badges.append(link);
  }
  if (icon.tagName === "IMG") {
    const wrapper = icon.ownerDocument.createElement("span");
    wrapper.className = "sbe-effect-icon";
    icon.before(wrapper);
    wrapper.append(icon, badges);
  } else {
    icon.classList.add("sbe-effect-icon");
    icon.querySelector(".sbe-effect-badges")?.remove();
    icon.append(badges);
  }
}

function queue(document, action) {
  const uuid = document.uuid;
  const task = (pending.get(uuid) ?? Promise.resolve()).then(() => {
    const current = foundry.utils.fromUuidSync(uuid);
    return current?.isOwner && action(current);
  }).catch(report).finally(() => { if (pending.get(uuid) === task) pending.delete(uuid); });
  pending.set(uuid, task);
}

async function confirmRemoval(document) {
  const linked = grantSources(document).length > 0;
  return document.deleteDialog({
    rejectClose: false,
    yes: {callback: async () => {
      if (linked && await dismissGrant(document)) return;
      if (foundry.utils.fromUuidSync(document.uuid)) await document.delete({sbeItemGrant: linked});
    }}
  });
}

function remove(document, shift) {
  const sources = sourceNames(document);
  if (sources && !shift) return ui.notifications.warn(game.i18n.format("SBE.LinkedRemoval", {name: document.name, sources}));
  queue(document, confirmRemoval);
}

export function removeLinkedDocument(document, event) {
  if (!document?.isOwner || !grantSources(document).length) return false;
  event?.preventDefault();
  event?.stopImmediatePropagation();
  remove(document, event?.shiftKey);
  return true;
}

export function onEffectIconClick(effect, event) {
  if (!effect?.isOwner || !effect.actor || !canSeeEffect(effect)) return false;
  const decrement = event.type === "contextmenu";
  const linked = grantSources(effect).length > 0;
  if (!stackableEffect(effect) && !(decrement && linked)) return false;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (decrement && linked && event.shiftKey) remove(effect, true);
  else queue(effect, async current => {
    const level = effectLevel(current);
    if (decrement && level === 1) {
      const sources = sourceNames(current);
      if (sources) return ui.notifications.warn(game.i18n.format("SBE.LinkedRemoval", {name: current.name, sources}));
      return confirmRemoval(current);
    }
    if (effectCounter(current)) return adjustCounterEffect(current, decrement ? -1 : 1);
    const limit = effectLevelLimit(current) ?? Number.MAX_SAFE_INTEGER;
    const next = Math.min(limit, level + (decrement ? -1 : 1));
    if (next !== level) await current.setFlag(MODULE_ID, "level", next);
  });
  return true;
}

function sheetBadges(app, html) {
  const owner = app.document;
  if (!owner?.effects) return;
  for (const row of html.querySelectorAll("[data-effect-uuid], [data-effect-id]")) {
    const effect = sheetEffect(owner, row);
    const icon = row.querySelector(".effect-icon, .item-image");
    if (!icon || !effect || icon.closest(".sbe-effect-icon")) continue;
    decorateEffectIcon(icon, effect);
  }
  if (owner.documentName === "Actor") for (const row of html.querySelectorAll("[data-item-id]:has([data-action='deleteItem'])")) {
    const item = owner.items.get(row.dataset.itemId);
    const icon = row.querySelector(".item-image");
    if (item && icon && !icon.closest(".sbe-effect-icon")) decorateEffectIcon(icon, item);
  }
  if (html.dataset.sbeEffectLevels) return;
  html.dataset.sbeEffectLevels = "true";
  const click = event => {
    const action = event.target.closest("[data-action='deleteEffect'], [data-action='deleteItem']");
    if (action && event.type === "click") {
      const row = action.closest("[data-effect-id], [data-effect-uuid], [data-item-id]");
      const document = row && (action.dataset.action === "deleteEffect" ? sheetEffect(owner, row) : owner.items?.get(row.dataset.itemId));
      removeLinkedDocument(document, event);
      return;
    }
    if (!event.target.closest(".effect-icon, .sbe-effect-icon")) return;
    const row = event.target.closest("[data-effect-id], [data-effect-uuid]");
    const effect = row && sheetEffect(owner, row);
    if (onEffectIconClick(effect, event) || event.type !== "contextmenu" || !effect?.actor || !effect.isOwner) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    remove(effect, event.shiftKey);
  };
  html.addEventListener("click", click, {capture: true});
  html.addEventListener("contextmenu", click, {capture: true});
}

function tokenBadges(token) {
  const show = CONST.ACTIVE_EFFECT_SHOW_ICON;
  const effects = token.actor?.appliedEffects.filter(effect => effect.showIcon === show.ALWAYS
    || effect.showIcon === show.CONDITIONAL && effect.isTemporary) ?? [];
  for (const icon of token.effects.children) {
    if (!(icon instanceof PIXI.Sprite)) continue;
    const effect = effects[icon.zIndex];
    if (!effect) continue;
    const showLevel = stackableEffect(effect);
    const linked = grantSources(effect).length > 0;
    if (!showLevel && !linked) continue;
    const {width, height} = icon.texture.orig;
    const x = (icon === token.effects.overlay ? .5 : icon.anchor.x) * width;
    const y = (icon === token.effects.overlay ? .5 : icon.anchor.y) * height;
    const style = {fontFamily: "Signika, sans-serif", fontSize: width * .49, fontWeight: "bold",
      fill: 0xffffff, stroke: 0x000000, strokeThickness: width * .11, lineJoin: "round"};
    if (showLevel) {
      const label = new PIXI.Text(String(effectLevel(effect)), style);
      label.anchor.set(0, 1);
      label.position.set(width * .05 - x, height * .98 - y);
      if (label.width > width * .85) label.scale.set(width * .85 / label.width);
      icon.addChild(label);
    }
    if (linked) {
      const link = new PIXI.Text("🔗", {...style, fontSize: width * .42});
      link.anchor.set(1, 0);
      link.position.set(width * .93 - x, height * .03 - y);
      icon.addChild(link);
    }
  }
}

export function installEffectPanels() {
  Hooks.on("renderApplicationV2", sheetBadges);
  wrapMethod(CONFIG.Token.objectClass.prototype, "_drawEffects", async function (original, ...args) {
    await original(...args);
    tokenBadges(this);
  });
  Hooks.on("updateActiveEffect", (effect, changes) => {
    if (!["level", "maxLevel", "grantedBy"].some(key => Object.hasOwn(changes.flags?.[MODULE_ID] ?? {}, key)
      || Object.hasOwn(changes, `flags.${MODULE_ID}.${key}`))) return;
    for (const token of effect.actor?.getActiveTokens() ?? []) {
      if (!token.destroyed && token.effects) void token.drawEffects().catch(report);
    }
  });
}
