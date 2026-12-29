import {EFFECT_TYPE, MODULE_ID} from "./constants.mjs";
import {effectApplicationData, wrapMethod} from "./effects.mjs";
import {onsetUnits, onsetValue, pendingOnset} from "./onset-data.mjs";
import {canSeeEffect, effectDisplayMode, hiddenFromPlayers, setEffectVisibility, sheetEffect} from "./visibility.mjs";
import {effectCounter} from "./counter-data.mjs";
import {applyCounterSources} from "./counter-effects.mjs";
import {blockImmuneEffect} from "./immunity-notices.mjs";

const worldOnsets = new Set();
const worldItem = item => item?.documentName === "Item" && !item.actor && !item.pack;
const report = error => console.error(`${MODULE_ID} | Onset`, error);

function markerSource(effect, config, value) {
  const source = effect.toObject?.() ?? foundry.utils.deepClone(effect);
  const units = onsetUnits(config.units);
  const reference = source.flags[MODULE_ID].templateUuid ?? source.origin;
  const {name, img, origin, _id, sort} = source;
  const marker = {
    _id, sort, img, origin, type: "base", transfer: false,
    name: game.i18n.format("SBE.OnsetName", {name}),
    description: `<p>${game.i18n.format("SBE.OnsetDescription", {effect: "@EffectOnset[]"})}</p>`,
    start: CONFIG.ActiveEffect.documentClass.getEffectStart(),
    duration: {value, units, expiry: units === "rounds" ? "roundStart" : null},
    flags: {[MODULE_ID]: {pendingOnset: {name, reference, effects: [source]},
      grantedItemSource: source.flags[MODULE_ID].grantedItemSource,
      grantedBy: source.flags[MODULE_ID].grantedBy}}
  };
  setEffectVisibility(marker, config.visibility ?? effectDisplayMode(source),
    config.hideFromPlayers === true || hiddenFromPlayers(source));
  return marker;
}

function installOnsetCreation() {
  const effectClass = CONFIG.ActiveEffect.documentClass;
  wrapMethod(effectClass, "createDocuments", function (original, data = [], options = {}) {
    const {parent, sbeApplyOnset, sbeReleaseOnset} = options;
    const applies = parent?.documentName === "Actor" || parent?.documentName === "Item" && sbeApplyOnset;
    if (!applies || parent.pack || options.sbeCounterSync || options.revertingDamage) return original(data, options);
    const create = sources => original(sbeReleaseOnset ? sources : sources.map(effect => {
      const config = effect.flags?.[MODULE_ID]?.onset;
      const value = onsetValue(config?.value);
      return value && !pendingOnset(effect) ? markerSource(effect, config, value) : effect;
    }), options);
    const counters = parent.documentName === "Actor" && data.filter(effectCounter);
    if (!counters?.length) return create(data);
    return applyCounterSources(parent, counters.filter(source => !blockImmuneEffect(parent, source))).then(async effects => {
      const others = data.filter(effect => !effectCounter(effect));
      return others.length ? [...effects, ...await create(others)] : effects;
    });
  });
  // SWADE excludes item effects from the core registry, whose refresh requires an actor.
  const prototype = effectClass.prototype;
  const swade = Object.getOwnPropertyDescriptor(prototype, "isExpiryTrackable");
  const core = Object.getOwnPropertyDescriptor(foundry.documents.ActiveEffect.prototype, "isExpiryTrackable");
  if (swade?.configurable && core?.get) Object.defineProperty(prototype, "isExpiryTrackable", {
    ...swade,
    get() {
      if (this.parent?.documentName === "Item" && this.actor && pendingOnset(this)) return core.get.call(this);
      return swade.get.call(this);
    }
  });
}

function releaseOnset(marker, pending) {
  const data = pending.effects.map(source => {
    if (!marker.getFlag(MODULE_ID, "pendingOnset")) return effectApplicationData(source, pending.origin ?? null);
    const effect = foundry.utils.deepClone(source);
    delete effect._id;
    delete effect._stats;
    effect.start = CONFIG.ActiveEffect.documentClass.getEffectStart();
    effect.duration = {...effect.duration, expired: false};
    return effect;
  });
  return marker.parent.createEmbeddedDocuments("ActiveEffect", data, {sbeReleaseOnset: true});
}

function trackWorldOnset(effect) {
  if (worldItem(effect.parent) && pendingOnset(effect) && Hooks.call("swadeBetterEffectsTrackWorldOnset", effect)) {
    worldOnsets.add(effect);
  }
}

function expireWorldOnsets() {
  for (const effect of worldOnsets) {
    const parent = effect.parent;
    if (!parent.persisted || parent.effects.get(effect.id) !== effect) {
      worldOnsets.delete(effect);
      continue;
    }
    const executor = game.users.activeGM ?? game.users.find(user => user.active && parent.testUserPermission(user, "OWNER"));
    if (!executor?.isSelf || !effect.active || !onsetElapsed(effect)) continue;
    worldOnsets.delete(effect);
    void effect.delete().catch(error => {
      if (parent.effects.get(effect.id) === effect) trackWorldOnset(effect);
      report(error);
    });
  }
}

function onsetElapsed(effect) {
  if ((effect.duration?.remaining ?? Infinity) <= 0) return true;
  const duration = effect.updateDuration();
  return (duration.remaining ?? Infinity) <= 0;
}

async function openPendingEffect(marker) {
  const pending = pendingOnset(marker);
  if (!pending || !canSeeEffect(marker)) return;
  const reference = pending.reference ?? pending.origin;
  const linked = reference && await foundry.utils.fromUuid(reference).catch(() => null);
  if ((linked?.type === EFFECT_TYPE || linked?.documentName === "ActiveEffect")
    && canSeeEffect(linked) && linked.testUserPermission(game.user, "LIMITED")) return linked.sheet.render({force: true});

  const content = document.createElement("div");
  for (const effect of pending.effects.filter(canSeeEffect)) {
    const heading = document.createElement("h3");
    heading.textContent = effect.name;
    content.append(heading);
    if (!effect.description) continue;
    const description = document.createElement("div");
    description.innerHTML = await foundry.applications.ux.TextEditor.implementation.enrichHTML(effect.description);
    content.append(description);
  }
  return foundry.applications.api.DialogV2.prompt({
    window: {title: pending.name}, content, rejectClose: false, ok: {label: game.i18n.localize("Close")}
  });
}

function renderOnsetDescription(effect, container, append = false) {
  if (!container || !pendingOnset(effect) || !canSeeEffect(effect)) return;
  void foundry.applications.ux.TextEditor.implementation.enrichHTML(effect.description, {relativeTo: effect})
    .then(html => {
      if (!container.isConnected) return;
      if (append) container.insertAdjacentHTML("afterend", html);
      else container.innerHTML = html;
    }).catch(report);
}

function installOnsetLinks() {
  CONFIG.TextEditor.enrichers.push({
    pattern: /@(?:EffectOnset|UsableOnset)\[([^\]]*)\]/g,
    enricher: async ([, uuid], {relativeTo}) => {
      const marker = pendingOnset(relativeTo) ? relativeTo : uuid && await foundry.utils.fromUuid(uuid).catch(() => null);
      const pending = pendingOnset(marker);
      if (!pending || !canSeeEffect(marker)) return null;
      const link = document.createElement("a");
      link.className = "content-link";
      link.dataset.sbeOnset = marker.uuid;
      link.textContent = pending.name;
      link.tabIndex = 0;
      return link;
    }
  });
  const openLink = event => {
    if (event.type === "keydown" && event.key !== "Enter") return;
    const link = event.target.closest?.("[data-sbe-onset]");
    if (!link) return;
    event.preventDefault();
    void foundry.utils.fromUuid(link.dataset.sbeOnset).then(openPendingEffect).catch(report);
  };
  document.addEventListener("click", openLink);
  document.addEventListener("keydown", openLink);
  Hooks.on("renderApplicationV2", (app, html) => {
    const owner = app.document;
    if (owner?.documentName === "ActiveEffect") {
      renderOnsetDescription(owner, html.querySelector('[name="description"]')?.closest(".form-group"), true);
    } else if (owner?.effects) {
      for (const row of html.querySelectorAll('section[data-tab="effects"] [data-effect-id]')) {
        renderOnsetDescription(sheetEffect(owner, row), row.querySelector(".description"));
      }
    }
  });
}

export function registerOnsets() {
  installOnsetCreation();
  installOnsetLinks();
  Hooks.once("ready", () => {
    for (const item of game.items) for (const effect of item.effects) trackWorldOnset(effect);
    expireWorldOnsets();
  });
  Hooks.on("createItem", item => {
    if (worldItem(item)) for (const effect of item.effects) trackWorldOnset(effect);
  });
  Hooks.on("createActiveEffect", trackWorldOnset);
  Hooks.on("updateWorldTime", expireWorldOnsets);
  Hooks.on("deleteItem", item => {
    for (const effect of item.effects) worldOnsets.delete(effect);
  });
  Hooks.on("deleteActiveEffect", (effect, options, userId) => {
    const pending = pendingOnset(effect);
    if (!pending) return;
    worldOnsets.delete(effect);
    if (options.sbeItemGrant) return;
    const executor = game.users.activeGM?.id ?? userId;
    if (game.user.id !== executor || !effect.parent?.persisted || !effect.parent.isOwner
      || effect.disabled || !onsetElapsed(effect)) return;
    void releaseOnset(effect, pending).catch(error => ui.notifications.error(error.message, {console: true}));
  });
}
