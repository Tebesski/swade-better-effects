import {t as sbsI18n, a as sbsI18nAttribute} from "./i18n.mjs";
import {EFFECT_TYPE, MODULE_ID} from "./constants.mjs";
import {canSeeEffect} from "./visibility.mjs";

const FILTER = "effectPickerSources";
const RESULT_PAGE_SIZE = 75;
const esc = value => foundry.utils.escapeHTML(String(value ?? ""));
const setting = () => game.modules.get("swade-better-setting")?.api;
const packs = () => game.packs.filter(pack => pack.visible && pack.documentName === "Item" && !setting()?.isBasicSwadePack?.(pack));

export function registerEffectPicker() {
  game.settings.register(MODULE_ID, FILTER, {scope: "user", config: false, type: Object, default: {}});
}

export async function effectCatalog() {
  const entries = [];
  const add = (source, group, value, name, img) => entries.push({source, group, value, name, img});
  const addItem = (item, group, source = "world", uuid = item.uuid) => {
    if (item.flags?.[MODULE_ID]?.scratch || item.flags?.["swade-better-templates"]?.scratch) return;
    if (item.type === EFFECT_TYPE) add(source, group, uuid, item.name, item.img);
    else if (item.effects?.[Symbol.iterator]) for (const effect of item.effects) {
      if (!canSeeEffect(effect)) continue;
      add(source, group, effect.uuid ?? `${uuid}.ActiveEffect.${effect._id}`, `${item.name} · ${effect.name}`, effect.img ?? item.img);
    }
  };
  for (const effect of CONFIG.statusEffects) {
    add("swade", sbsI18n("swade-better-effects.UI.SWADEconditions_66eb9f5a0e"), sbsI18n("swade-better-effects.UI.status_d981d43e3f", {p0: (effect.id)}), game.i18n.localize(effect.name ?? effect.label), effect.img ?? effect.icon);
  }
  for (const item of game.items.filter(item => item.visible)) addItem(item, sbsI18n("swade-better-effects.UI.Worldeffects_edd9ce45af"));
  const isTracker = game.modules.get("swade-better-powers")?.api?.isDurationTracker;
  for (const actor of game.actors.filter(actor => actor.visible)) {
    for (const effect of actor.effects) {
      if (canSeeEffect(effect) && !isTracker?.(effect) && !effect.flags?.["swade-better-templates"]?.regionUuid) {
        add("world", sbsI18n("swade-better-effects.UI.Actoreffects_aa2a502fcf", {p0: (actor.name)}), effect.uuid, effect.name, effect.img);
      }
    }
    for (const item of actor.items) addItem(item, `${actor.name} · Item effects`);
  }
  const sources = packs(), fields = ["type", "effects"];
  const indexed = await (setting()?.readPackIndexes?.(sources, fields) ?? Promise.allSettled(sources.map(pack => pack.getIndex({fields}))));
  for (const [i, result] of indexed.entries()) {
    const pack = sources[i];
    if (result.status === "rejected") console.warn(`${MODULE_ID} | Could not index ${pack.collection}`, result.reason);
    else for (const item of result.value) addItem(item, pack.title, pack.collection, `Compendium.${pack.collection}.Item.${item._id}`);
  }
  const preferred = setting()?.preferredBookRows?.(entries, "effect") ?? entries;
  return [...new Map(preferred.map(entry => [entry.value, entry])).values()]
    .sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
}

let pending = Promise.resolve();
export async function pickEffect() {
  const entries = await effectCatalog();
  await pending.catch(() => {});
  const saved = game.settings.get(MODULE_ID, FILTER).sources;
  const savedSources = Array.isArray(saved) ? saved : null;
  const searchable = entries.map(entry => `${entry.name} ${entry.group}`.toLowerCase());
  const sources = [["world", sbsI18n("swade-better-effects.UI.Worldeffects_edd9ce45af")], ["swade", "SWADE conditions"],
    ...packs().map(pack => [pack.collection, pack.title]).sort((a, b) => a[1].localeCompare(b[1]))];
  const content = `<div class="sbe-effect-picker">
    <input type="search" placeholder="${sbsI18nAttribute("swade-better-effects.UI.Searcheffects_11d065ef35")}" aria-label="${sbsI18nAttribute("swade-better-effects.UI.Searcheffects_c72bfaf46d")}">
    <details><summary>${sbsI18n("swade-better-effects.UI.Effectsources_736d07d28f")} <small data-source-count></small></summary><div class="sbe-effect-sources">
      ${sources.map(([id, title]) => `<label><input type="checkbox" name="source" value="${esc(id)}" ${!savedSources || savedSources.includes(id) ? "checked" : ""}> ${esc(title)}</label>`).join("")}
    </div><div class="sbe-effect-filter-actions"><button type="button" data-sources="all">${sbsI18n("swade-better-effects.UI.Selectall_1fc9a38765")}</button><button type="button" data-sources="none">${sbsI18n("swade-better-effects.UI.Clearall_29a390f923")}</button></div></details>
    <div class="sbe-effect-picker-results">
      <p data-empty>${sbsI18n("swade-better-effects.UI.Noeffectsmatchtheselectedsources_1a646bd137")}</p>
      <button type="button" data-more hidden>${sbsI18n("SBE.EffectPickerMore")}</button>
    </div></div>`;
  return foundry.applications.api.DialogV2.prompt({classes: ["sbe-app"], window: {title: sbsI18n("swade-better-effects.UI.Chooseaneffect_2e51d20c1d"), icon: "fa-solid fa-list"}, position: {width: 480}, content, rejectClose: false,
    render: (_event, dialog) => {
      const root = dialog.element.querySelector(".sbe-effect-picker");
      const search = root.querySelector('input[type="search"]');
      const checks = [...root.querySelectorAll('input[name="source"]')];
      const results = root.querySelector(".sbe-effect-picker-results");
      const more = root.querySelector("[data-more]");
      const empty = root.querySelector("[data-empty]");
      let matches = [], shown = 0;
      const selected = () => checks.filter(check => check.checked).map(check => check.value);
      const nextPage = checked => {
        const batch = matches.slice(shown, shown + RESULT_PAGE_SIZE);
        more.insertAdjacentHTML("beforebegin", batch.map(index => {
          const entry = entries[index];
          return `<label data-entry data-source="${esc(entry.source)}"><input type="radio" name="entry" value="${index}" ${checked === String(index) ? "checked" : ""}>
            <img src="${esc(entry.img || "icons/svg/aura.svg")}" alt="" loading="lazy">
            <span>${esc(entry.name)}<small>${esc(entry.group)}</small></span></label>`;
        }).join(""));
        shown += batch.length;
        more.hidden = shown >= matches.length;
      };
      const refresh = () => {
        const allowed = new Set(selected());
        root.querySelector("[data-source-count]").textContent = allowed.size === checks.length ? "" : `(${allowed.size} of ${checks.length})`;
        const query = search.value.trim().toLowerCase();
        const checked = results.querySelector('input[name="entry"]:checked')?.value;
        matches = [];
        for (const [index, entry] of entries.entries()) {
          if (allowed.has(entry.source) && searchable[index].includes(query)) matches.push(index);
        }
        for (const row of results.querySelectorAll("[data-entry]")) row.remove();
        shown = 0;
        empty.hidden = Boolean(matches.length);
        // Keep the current selection visible if it still matches the filter.
        const index = checked === undefined ? -1 : matches.indexOf(Number(checked));
        if (index >= RESULT_PAGE_SIZE) matches.unshift(...matches.splice(index, 1));
        nextPage(checked);
      };
      const save = () => {
        refresh();
        const sources = [...selected(), ...(savedSources ?? []).filter(id => !checks.some(check => check.value === id))];
        pending = pending.catch(() => {}).then(() => game.settings.set(MODULE_ID, FILTER, {sources}));
        void pending.catch(error => ui.notifications.error(error.message));
      };
      search.addEventListener("input", refresh);
      more.addEventListener("click", () => {
        const first = more.previousElementSibling;
        nextPage();
        if (more.hidden) first?.nextElementSibling?.querySelector("input")?.focus();
      });
      for (const check of checks) check.addEventListener("change", save);
      for (const button of root.querySelectorAll("[data-sources]")) button.addEventListener("click", () => {
        for (const check of checks) check.checked = button.dataset.sources === "all";
        save();
      });
      refresh();
    }, ok: {label: sbsI18n("swade-better-effects.UI.Insert_8aa318eb7e"), callback: (_event, button) => entries[Number(button.form.querySelector('input[name="entry"]:checked')?.value)]}});
}
