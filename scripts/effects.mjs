import {t as sbsI18n} from "./i18n.mjs";
import {ADD_ITEM_KEY, APPLICATION_KEY, CHAT_MESSAGE_KEY, DAMAGE_TYPE_KEY, DEFENSES, EFFECT_TYPE, MAP_KEY, MODULE_ID, OBJECT_STATS, POWER_POINTS_KEY, POWER_POINT_CHOICES, REGENERATION_KEY, RESTRICT_KEY, ROLL_FLAGS_KEY, SUPPRESS_KEY} from "./constants.mjs";
import {bindConditions, changeSignature, hasCondition, isOwnerCondition, normalizeFlags, selectorForKey, testPredicate} from "./rules.mjs";
import {documentFlags} from "./flags.mjs";
import {MODIFY_FLAG_KEY, withSuppressionScope} from "./flag-changes.mjs";
import {NOTE_PREFIX, noteBaseKey, noteSelectorForKey} from "./note-rules.mjs";
import {itemLight, placeLightItem} from "./light.mjs";
import {effectLevel, effectLevelFlag, hasLevelReference, levelValue} from "./effect-levels.mjs";

const preparing = new WeakMap();

export function withEffectPreparation(actor, prepare) {
  if (preparing.has(actor)) return prepare();
  preparing.set(actor, {effects: new WeakMap()});
  try { return prepare(); }
  finally { preparing.delete(actor); }
}

export function effectConditions(effect) {
  return bindConditions(effect._source.system.changes, effect.flags[MODULE_ID]?.conditions);
}

function collectChanges(effects, ownerFlags, {rules, notes, levelFlags}, item) {
  for (const effect of effects) {
    const flags = effect.flags[MODULE_ID] ?? {};
    const changes = effect._source.system.changes;
    // Ignore ordinary native effects before asking Foundry whether they're active.
    const legacy = rules && Array.isArray(flags.rules) && flags.rules.length;
    const levelFlag = levelFlags && effectLevelFlag(effect);
    if (!levelFlag && !legacy && !(rules && flags.conditions?.some?.(entry => hasCondition(entry?.predicate)))
      && !changes.some(({key}) => (notes && key.startsWith(NOTE_PREFIX)) || (rules && isVirtualRollChange(key)))) continue;
    if (!effect.active) continue;
    if (levelFlag && !flags.excludedTags?.includes(levelFlag) && !effect.transfer && effect.parent?.documentName === "Item") levelFlags.push(levelFlag);
    if (legacy) for (const rule of flags.rules) rules.push({...structuredClone(rule), ownerFlags: ownerFlags(), label: rule.label || effect.name});
    const conditions = effectConditions(effect);
    for (const [index, change] of changes.entries()) {
      const entry = conditions[index];
      if (entry === null) continue;
      if (notes && change.key.startsWith(NOTE_PREFIX)) {
        const selector = noteSelectorForKey(noteBaseKey(change.key) ?? "");
        if (selector) notes.push({id: `${effect.uuid}:${entry?.id ?? index}`, selector, label: entry?.customName || effect.name,
          html: String(change.value ?? "").replace(/@level\b/g, String(effectLevel(effect))),
          ownerFlags: ownerFlags(), predicate: structuredClone(entry?.predicate ?? {op: "all", children: []})});
        continue;
      }
      if (!rules) continue;
      if (change.key === DAMAGE_TYPE_KEY && ["weapon", "power"].includes(effect.parent?.type) && effect.parent !== item) continue;
      const predicate = entry?.predicate;
      if (!hasCondition(predicate) && !isVirtualRollChange(change.key)) continue;
      if (isOwnerCondition(change, predicate)) continue;
      const selector = selectorForKey(change.key);
      const value = levelValue(change.value, effect);
      if (selector && value !== undefined) rules.push({selector, predicate: structuredClone(predicate ?? {op: "all", children: []}), type: change.type, value,
        priority: change.priority ?? undefined, label: entry?.customName || effect.name, ownerFlags: ownerFlags()});
    }
  }
}

function isVirtualRollChange(key) {
  return key.startsWith("sbe.targetRoll.") || key.startsWith("sbe.powerRoll.") || key === MAP_KEY || key === ROLL_FLAGS_KEY
    || key === DAMAGE_TYPE_KEY || Object.hasOwn(DEFENSES, key);
}

function collectActorChanges(actor, item, flags, result) {
  if (!actor) return result;
  return withSuppressionScope(actor, () => {
    const effects = new Set(actor.allApplicableEffects());
    for (const effect of item?.effects ?? []) if (!effect.transfer) effects.add(effect);
    const readFlags = typeof flags === "function" ? flags : () => flags ??= documentFlags(actor);
    collectChanges(effects, readFlags, result, item);
    if (result.rules?.length) globalThis.Hooks?.callAll?.("swadeBetterEffectsCollectActorRules",actor,item,result.rules);
    return result;
  });
}

export function collectRules(actor, item, ownerFlags) {
  return collectActorChanges(actor, item, ownerFlags, {rules: []}).rules;
}

export function collectEffectRules(effects, ownerFlags) {
  const rules = [];
  collectChanges(effects, () => ownerFlags, {rules});
  return rules;
}

export function collectRollEffects(actor, item, ownerFlags) {
  return collectActorChanges(actor, item, ownerFlags, {rules: [], notes: [], levelFlags: []});
}

export function wrapMethod(object, name, wrapper, id = "default") {
  const original = object[name];
  if (typeof original !== "function") return;
  const wrappers = original.sbeWrappers ?? (original.sbeWrapped ? ["default"] : []);
  if (wrappers.includes(id)) return;
  const replacement = function (...args) { return wrapper.call(this, original.bind(this), ...args); };
  Object.defineProperty(replacement, "sbeWrapped", {value: true});
  Object.defineProperty(replacement, "sbeWrappers", {value: [...wrappers, id]});
  object[name] = replacement;
}

export function collectRollNotes(actor, item, ownerFlags) {
  return collectActorChanges(actor, item, ownerFlags, {notes: []}).notes;
}

export function installConditionGate() {
  Hooks.on("preUpdateActiveEffect", (effect, changes) => {
    const conditionsPath = `flags.${MODULE_ID}.conditions`;
    if (!Array.isArray(changes.system?.changes) || Object.hasOwn(changes.flags?.[MODULE_ID] ?? {}, "conditions")
      || Object.hasOwn(changes, conditionsPath)) return;
    const stored = effect.flags[MODULE_ID]?.conditions;
    if (!Array.isArray(stored) || !stored.length) return;
    // Upgrade old object signatures against the original rows before a native edit can reorder them.
    const original = effect._source.system.changes;
    const bindings = bindConditions(original, stored);
    const matched = new Set(bindings.filter(Boolean));
    const upgraded = original.map((row, index) => {
      const entry = bindings[index];
      return entry === null ? null : {...entry, signature: changeSignature(row), id: entry?.id ?? foundry.utils.randomID()};
    });
    // Keep orphaned conditions until they can be reviewed in AEGIS.
    upgraded.push(...stored.filter(entry => hasCondition(entry?.predicate) && !matched.has(entry)));
    foundry.utils.setProperty(changes, conditionsPath, upgraded);
  });
  wrapMethod(CONFIG.ActiveEffect.documentClass, "applyChange", function (original, document, change, ...args) {
    if (!change.effect || !hasLevelReference(change.value)) return original(document, change, ...args);
    let value = levelValue(change.value, change.effect);
    if (value === undefined) return {};
    let type = change.type;
    if (type === "subtract" && change.key.startsWith("system.stats.globalMods.") && typeof value === "number") {
      type = "add";
      value = -value;
    }
    return original(document, {...change, value, type, sbeLevelSource: change}, ...args);
  });
  wrapMethod(CONFIG.ActiveEffect.documentClass, "_updateTraitRollEffects", function (original, entries, change, ...args) {
    const result = original(entries, change, ...args);
    const effect = change.effect;
    const conditions = effect.getFlag(MODULE_ID, "conditions");
    if (!conditions?.some?.(entry => entry?.customName)) return result;
    // Foundry fills in the effective priority on the prepared change.
    const changes = effect._source.system.changes;
    const index = changes.findIndex(row => changeSignature(row) === changeSignature({...change.sbeLevelSource ?? change, priority: row.priority ?? null}));
    const name = index < 0 ? "" : effectConditions(effect)[index]?.customName;
    if (name) {
      const entry = entries.find(row => row.effectID === effect.id);
      if (entry) entry.label = name;
    }
    return result;
  });
  wrapMethod(CONFIG.ActiveEffect.documentClass.prototype, "shouldApplyChange", function (original, change, options) {
    if (change.key.startsWith(NOTE_PREFIX) || isVirtualRollChange(change.key) || Object.hasOwn(OBJECT_STATS, change.key) ||
      [MODIFY_FLAG_KEY, ADD_ITEM_KEY, APPLICATION_KEY, CHAT_MESSAGE_KEY, POWER_POINTS_KEY, REGENERATION_KEY, RESTRICT_KEY, SUPPRESS_KEY].includes(change.key)) return false;
    const conditions = this.getFlag(MODULE_ID, "conditions");
    if (conditions == null) return original(change, options);
    if (Array.isArray(conditions) && !conditions.length) return original(change, options);
    const actor = this.actor;
    const preparation = preparing.get(actor);
    let state = preparation?.effects.get(this);
    if (!state) {
      state = {conditions: effectConditions(this)};
      if (preparation) {
        state.indices = new Map(this.system.changes.map((entry, index) => [entry, index]));
        preparation.effects.set(this, state);
      }
    }
    const index = state.indices ? state.indices.get(change) : this.system.changes.indexOf(change);
    const entry = state.conditions[index];
    if (index < 0 || entry === null) return false;
    const predicate = entry?.predicate;
    if (hasCondition(predicate)) {
      if (!isOwnerCondition(change, predicate) || !actor) return false;
      // Foundry collects changes before applying them. Its status set can
      // grow during collection, so refresh flags when that happens.
      const statusCount = actor.statuses?.size;
      if (preparation && preparation.statusCount !== statusCount) {
        preparation.statusCount = statusCount;
        preparation.flags = undefined;
      }
      const flags = preparation ? preparation.flags ??= documentFlags(actor) : documentFlags(actor);
      if (!testPredicate(predicate, {actor: flags})) return false;
    }
    return original(change, options);
  });
}

export async function applyEffectTemplate(template, actor, { documentFlags } = {}) {
  if (!actor?.isOwner) throw new Error(sbsI18n("swade-better-effects.UI.Youneedownershipofthetarget_5bbd675b3b"));
  if (template.type !== EFFECT_TYPE) throw new Error(sbsI18n("swade-better-effects.UI.ThisitemisnotanEffect_e7540def19"));
  if (template.testUserPermission && !template.testUserPermission(game.user, "LIMITED")) throw new Error(sbsI18n("swade-better-effects.UI.YoucannotaccessthisEffecttemplate_127ad149f5"));
  const effects = template.effects?.contents ?? template.effects ?? [];
  if (!effects.length) throw new Error(sbsI18n("swade-better-effects.UI.ThisEffecttemplateisemptyFinish_01e81d3048"));
  const data = effects.map(effect => {
    const source = effectApplicationData(effect, template.uuid ?? template._stats?.compendiumSource ?? null);
    if (documentFlags) foundry.utils.mergeObject(source.flags, documentFlags);
    return source;
  });
  return actor.createEmbeddedDocuments("ActiveEffect", data, {sbeApplyOnset: true});
}

export function effectApplicationData(effect, origin, binding) {
  const source = effect.toObject ? effect.toObject() : foundry.utils.deepClone(effect);
  for (const key of ["_id", "_stats", "folder", "sort"]) delete source[key];
  source.transfer = false;
  source.origin = origin;
  source.start = CONFIG.ActiveEffect.documentClass.getEffectStart();
  source.duration = {...source.duration, expired: false};
  source.flags ??= {};
  const flags = source.flags[MODULE_ID] = {...source.flags[MODULE_ID], templateUuid: origin};
  delete flags.lingeringState;
  delete flags.lingeringRequests;
  delete flags.lingeringSchedule;
  delete flags.lingeringParent;
  delete flags.lingeringAppliedTurn;
  delete flags.lingeringSource;
  delete flags[POWER_POINT_CHOICES];
  delete flags.level;
  delete flags.grantedBy;
  delete flags.grantedItemSource;
  delete flags.dismissedItemGrants;
  const actor = effect.actor;
  if (binding) flags.lingeringSource = binding;
  else if (actor) flags.lingeringSource = {actorUuid: actor.uuid, tokenUuid: actor.token?.uuid ?? null};
  return source;
}

export async function applyToSelected(template) {
  const actors = [...new Map((canvas.tokens?.controlled ?? []).map(t => [t.actor?.uuid, t.actor])).values()].filter(Boolean);
  if (!actors.length) return ui.notifications.warn(sbsI18n("swade-better-effects.UI.Selectatleastonetokenfirst_4050501bd5"));
  for (const actor of actors) await applyEffectTemplate(template, actor);
  ui.notifications.info(sbsI18n("swade-better-effects.UI.Appliedtoactors_4a36d27849", {p0: (template.name), p1: (actors.length)}));
}

export function installSheetDrops() {
  const seen = new Set();
  for (const sheetClass of Object.values(game.swade.sheets)) {
    let proto = sheetClass.prototype;
    while (proto && !seen.has(proto)) {
      seen.add(proto);
      if (Object.hasOwn(proto, "_onDropItem")) wrapMethod(proto, "_onDropItem", async function (original, event, data) {
        const item = await CONFIG.Item.documentClass.fromDropData(data);
        if (item?.type === EFFECT_TYPE) { await applyEffectTemplate(item, this.actor); return []; }
        return original(event, data);
      });
      if (Object.hasOwn(proto, "_onDropItemCreate")) wrapMethod(proto, "_onDropItemCreate", async function (original, data, ...rest) {
        const list = Array.isArray(data) ? data : [data];
        const templates = list.filter(d => d.type === EFFECT_TYPE);
        if (!templates.length) return original(data, ...rest);
        for (const template of templates) await applyEffectTemplate(template, this.actor);
        const normal = list.filter(d => d.type !== EFFECT_TYPE);
        return normal.length ? original(normal, ...rest) : [];
      });
      proto = Object.getPrototypeOf(proto);
    }
  }
}

function templateType(data) {
  if (data.sbeEffect) return true;
  if (!data.uuid) return false;
  try { if (foundry.utils.fromUuidSync(data.uuid)?.type === EFFECT_TYPE) return true; } catch { /* Unloaded compendium document. */ }
  const match = data.uuid.match(/^Compendium\.([^.]+\.[^.]+)\.Item\.([^.]+)$/);
  return match && game.packs.get(match[1])?.index.get(match[2])?.type === EFFECT_TYPE;
}

export function registerCanvasDrops() {
  const replayed = new WeakSet();
  const tokenAt = (board, data) => board.tokens.placeables.findLast(t => t.visible && t.bounds.contains(data.x, data.y));
  const applyDrop = (data, item) => {
    const token = tokenAt(canvas, data);
    if (!token) return;
    return applyEffectTemplate(item, token.actor);
  };
  // Claim the DOM drop before another module interprets the item's image as a
  // tile. Compendium documents may require loading before their type is known.
  document.addEventListener("drop", event => {
    if (replayed.has(event) || !canvas.ready || !event.composedPath().includes(canvas.app.view)) return;
    const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
    if (data.type !== "Item" || !data.uuid) return;
    const point = canvas.canvasCoordinatesFromClient({x: event.clientX, y: event.clientY});
    let cached;
    try { cached = foundry.utils.fromUuidSync(data.uuid); } catch { /* Compendium document not loaded. */ }
    // Ordinary, already loaded items can follow Foundry's original drop path.
    if (cached instanceof CONFIG.Item.documentClass && cached.type !== EFFECT_TYPE
      && (tokenAt(canvas, point) || !itemLight(cached))) return;
    const transfer = new DataTransfer();
    for (const type of event.dataTransfer.types) {
      if (type !== "Files") transfer.setData(type, event.dataTransfer.getData(type));
    }
    const target = event.target;
    const options = {bubbles: true, cancelable: true, composed: true, dataTransfer: transfer,
      clientX: event.clientX, clientY: event.clientY, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey,
      altKey: event.altKey, metaKey: event.metaKey};
    const scene = canvas.scene;
    event.preventDefault();
    event.stopImmediatePropagation();
    const itemSource = cached instanceof CONFIG.Item.documentClass ? Promise.resolve(cached) : CONFIG.Item.documentClass.fromDropData(data);
    void itemSource.then(item => {
      if (!canvas.ready || canvas.scene !== scene) return;
      if (item?.type === EFFECT_TYPE) return applyDrop({...data, ...point}, item);
      if (!tokenAt(canvas, point)) {
        const light = itemLight(item);
        if (light) return placeLightItem(canvas, item, light, point, options);
      }
      const replay = new DragEvent("drop", options);
      replayed.add(replay);
      target.dispatchEvent(replay);
    }).catch(error => ui.notifications.error(error.message));
  }, {capture: true});
  document.addEventListener("dragstart", event => {
    try {
      const data = JSON.parse(event.dataTransfer.getData("text/plain"));
      if (data.type === "Item" && templateType(data)) event.dataTransfer.setData("text/plain", JSON.stringify({...data, sbeEffect: true}));
    } catch { /* Other applications use other drag payloads. */ }
  });
  Hooks.on("dropCanvasData", (board, data, event) => {
    if (data.type !== "Item" || !data.uuid) return;
    if (templateType(data)) {
      CONFIG.Item.documentClass.fromDropData(data).then(item => applyDrop(data, item))
        .catch(error => ui.notifications.error(error.message));
      return false;
    }
    if (tokenAt(board, data)) return;
    let item;
    try { item = foundry.utils.fromUuidSync(data.uuid); } catch { return; }
    const light = itemLight(item);
    if (!light) return;
    void placeLightItem(board, item, light, data, event).catch(error => ui.notifications.error(error.message));
    return false;
  });
}
