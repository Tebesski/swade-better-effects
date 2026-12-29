import {MODULE_ID} from "./constants.mjs";
import {normalizeFlag, normalizeFlags} from "./rules.mjs";

const packs = [MODULE_ID + ".damage-types", "world.damage-types"];
const pickers = new WeakMap();
let sources, types;

// Foundry supplies name indexes at startup and maintains them on every client.
// Roll preparation is synchronous and never needs to fetch a journal document.
export function damageTypes() {
  const current = packs.map(id => globalThis.game?.packs?.get(id));
  if (!sources || current.some((pack, index) => pack !== sources[index])) {
    sources = current;
    types = new Map();
    for (const pack of current) {
      if (!pack?.visible || pack.documentName !== "JournalEntry") continue;
      for (const entry of pack.index) {
        const slug = normalizeFlag(entry.name);
        if (slug && slug.length <= 73) types.set(slug, entry.name);
      }
    }
  }
  return types;
}

export function registerDamageTypes() {
  Hooks.once("ready", () => { sources = undefined; });
  Hooks.on("updateCompendium", pack => { if (packs.includes(pack.collection)) sources = undefined; });
}

export function journalDamageFlag(doc) {
  if (doc?.documentName !== "JournalEntry" || !packs.includes(doc.pack)) return;
  const slug = normalizeFlag(doc.name);
  if (slug && slug.length <= 73) return "damage-" + slug;
}

async function defineDamageType() {
  if (!game.user.isGM) return;
  const name = await foundry.applications.api.DialogV2.prompt({
    window: {title: game.i18n.localize("SBE.DamageTypes.Define")},
    content: '<input name="typeName" required maxlength="73" aria-label="Name" autofocus>',
    rejectClose: false, ok: {callback: (_event, button) => button.form.elements.typeName.value.trim()}
  });
  const slug = normalizeFlag(name);
  if (name && !slug) throw new Error(game.i18n.localize("SBE.DamageTypes.InvalidName"));
  if (!slug || damageTypes().has(slug)) return slug;
  let pack = game.packs.get(packs[1]);
  if (pack && pack.documentName !== "JournalEntry") throw new Error(game.i18n.localize("SBE.DamageTypes.PackConflict"));
  if (!pack) {
    pack = await foundry.documents.collections.CompendiumCollection.createCompendium({
      name: "damage-types", label: game.i18n.localize("SBE.DamageTypes.Custom"), type: "JournalEntry", package: "world"
    });
    await pack.configure({locked: false, ownership: {PLAYER: "OBSERVER", TRUSTED: "OBSERVER", ASSISTANT: "OWNER"}});
  }
  await JournalEntry.create({name}, {pack: pack.collection});
  sources = undefined;
  return slug;
}

export function inferredDamageFlags(values, excluded = []) {
  const known = damageTypes();
  if (!known.size) return [];
  const blocked = new Set(normalizeFlags(excluded));
  const result = new Set();
  for (const flag of normalizeFlags(values)) {
    const slug = flag.replace(/^trapping-/, "");
    if (known.has(slug) && !blocked.has(flag) && !blocked.has("damage-" + slug)) result.add("damage-" + slug);
  }
  return [...result];
}

export function damageTypeFlag(flag) {
  return flag.startsWith("damage-") && flag.length > "damage-".length;
}

export async function pickDamageType(input, {sheet, normalize = normalizeFlag} = {}) {
  const key = sheet ?? input;
  if (pickers.has(key)) return pickers.get(key).bringToFront();
  const localize = key => game.i18n.localize(key);
  const root = sheet?.element ?? input;
  const getInput = () => sheet ? root.querySelector(`#${CSS.escape(input.id)}`) : input;
  const content = document.createElement("div");
  const search = document.createElement("input");
  search.type = "search";
  search.placeholder = localize("SBE.DamageTypes.Search");
  search.setAttribute("aria-label", search.placeholder);
  const list = document.createElement("div");
  list.className = "sbe-damage-type-options";
  content.append(search, list);

  const boxes = new Map();
  const sync = () => {
    const field = getInput();
    const selected = new Set(field?.value.split(",").map(normalize));
    const query = normalizeFlag(search.value);
    for (const [flag, box] of boxes) {
      box.checked = selected.has(flag);
      box.disabled = !field?.isConnected || field.disabled;
      box.parentElement.hidden = !flag.slice(7).includes(query);
    }
  };
  const toggle = (flag, checked) => {
    const field = getInput();
    if (!field?.isConnected || field.disabled) return sync();
    const values = field.value.split(",").map(value => value.trim()).filter(Boolean);
    const rest = values.filter(value => normalize(value) !== flag);
    if (checked === (rest.length !== values.length)) return sync();
    if (checked) rest.push(flag);
    field.value = rest.join(", ");
    for (const type of ["input", "change"]) field.dispatchEvent(new Event(type, {bubbles: true}));
    sync();
  };
  const renderChoices = () => {
    boxes.clear();
    list.replaceChildren();
    for (const [slug, name] of [...damageTypes()].sort((a, b) => a[1].localeCompare(b[1]))) {
      const flag = `damage-${slug}`;
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = flag;
      box.addEventListener("change", () => toggle(flag, box.checked));
      label.append(box, document.createTextNode(name));
      list.append(label);
      boxes.set(flag, box);
    }
    sync();
  };
  if (game.user.isGM) {
    const define = document.createElement("button");
    define.type = "button";
    define.textContent = localize("SBE.DamageTypes.Define");
    define.addEventListener("click", async () => {
      define.disabled = true;
      try {
        const slug = await defineDamageType();
        if (!slug || !content.isConnected) return;
        toggle(`damage-${slug}`, true);
        renderChoices();
      } catch (error) { ui.notifications.error(error.message); }
      finally { define.disabled = false; }
    });
    content.append(define);
  }
  search.addEventListener("input", sync);
  const listeners = new AbortController();
  const dialog = new foundry.applications.api.DialogV2({
    window: {title: localize("SBE.DamageTypes.Pick")}, position: {width: 380},
    content: '<div data-sbe-damage-picker></div>', buttons: [{action: "done", label: localize("Close")}]
  });
  const close = () => dialog.close();
  const cleanup = () => {
    listeners.abort();
    sheet?.removeEventListener("close", close);
    pickers.delete(key);
  };
  dialog.addEventListener("close", cleanup, {once: true});
  pickers.set(key, dialog);
  try {
    await dialog.render({force: true});
    dialog.element.querySelector("[data-sbe-damage-picker]").replaceWith(content);
    for (const type of ["input", "change"]) root.addEventListener(type, event => {
      if (event.target === getInput()) sync();
    }, {capture: true, signal: listeners.signal});
    sheet?.addEventListener("close", close, {once: true});
    renderChoices();
    dialog.setPosition({left: null, top: null, height: "auto"});
    search.focus({preventScroll: true});
    return dialog;
  } catch (error) {
    cleanup();
    throw error;
  }
}
