import {t as sbsI18n} from "./i18n.mjs";
import {MODULE_ID, TEMPLATE} from "./constants.mjs";
import {messageCalledShot, messageTargets, refreshMountedChatMessage} from "./chat-flags.mjs";
import {wrapMethod} from "./effects.mjs";
import {damageRoll, isDamageMessage, isTraitMessage, messageContext, messageSources, setRollContext, snapshotRollNotes, storedRollContext} from "./roll-context.mjs";
import {opposedResult} from "./opposed-context.mjs";
import {normalizeFlags} from "./rules.mjs";
const usesTargetRows = options => game.modules.get("swade-better-setting").api.usesTargetRows(options);
const shakeOffAction = (...args) => game.modules.get("swade-better-setting").api.shakeOffAction(...args);
import {damageSource, damageResolution, inlineAttackOutcome, inlineDamageActions, inlineDamageMessage, registerInlineDamage, revertDamageResolution, rollInlineDamage, templateDamageRecords, unlockDamageResolution} from "./inline-damage.mjs";
import {resolveMessageDamage, refreshInlineDamageResolvers} from "./damage.mjs";
import {requiredOpposedTrait, templateOpposition, templateOppositionRequests} from "./template-opposition.mjs";

const choosers = new Map();
const RESULT_QUERY = `${MODULE_ID}.targetResult`;
const saving = new Map();
const calledShots = () => game.modules.get("swade-better-called-shots")?.api;
const damageMenus = new WeakMap();
let damageMenuDismissedAt = 0;

async function damageMenu(event, entries) {
  if (Date.now() - damageMenuDismissedAt < 400) return;
  const target = event.currentTarget;
  let menu = damageMenus.get(target);
  if (!menu) {
    entries = entries.map(({key, icon, run}) => ({
      label: sbsI18n(`${MODULE_ID}.InlineDamage.${key}`), icon,
      onClick: async () => {
        try { await run(); }
        catch (error) { ui.notifications.error(error.message, {console: true}); }
      }
    }));
    // The badge's handler already owns RMB, including its disabled-state check.
    let dismiss;
    menu = new foundry.applications.ux.ContextMenu(target, null, entries,
      {eventName: "sbeDamageMenu", jQuery: false, fixed: true,
        onClose: () => { if (dismiss) document.removeEventListener("pointerdown", dismiss, true); }});
    menu.bindDismiss = () => {
      if (dismiss) document.removeEventListener("pointerdown", dismiss, true);
      dismiss = event => {
        if (![0, 2].includes(event.button) || event.button === 0 && menu.element?.contains(event.target)) return;
        damageMenuDismissedAt = Date.now();
        void menu.close({animate: false});
      };
      document.addEventListener("pointerdown", dismiss, true);
    };
    damageMenus.set(target, menu);
  }
  await menu.render(target, {event});
  if (menu.element?.isConnected) menu.bindDismiss();
}

async function saveTargetResult({messageId, targetUuid, result}, {user}) {
  const message = game.messages.get(messageId), token = foundry.utils.fromUuidSync(targetUuid);
  if (!message || !token?.actor?.testUserPermission(user, "OWNER") || !responseTargets(message).has(targetUuid)) throw new Error(sbsI18n("swade-better-effects.UI.Youcannotupdatethistargets_86e86126ca"));
  if (!user.isGM && (message.blind || message.whisper.length && !message.whisper.includes(user.id) && message.author.id !== user.id)) throw new Error(sbsI18n("swade-better-effects.UI.Thisrollisprivate_3e88e26503"));
  if (!Number.isFinite(result.total) || !["opposed", "shakeOff"].includes(result.mode)) throw new Error(sbsI18n("swade-better-effects.UI.Invalidtargetrollresult_65e80e749d"));
  if (requiresExplicitOpposition(message)) {
    const opposition = oppositionSource(message, targetUuid, user);
    if (result.mode !== "opposed" || !opposition) throw new Error(sbsI18n("swade-better-effects.UI.DamageCardResistanceUnavailable"));
    const trait = requiredOpposedTrait(token.actor, opposition.trait, opposedAttributes());
    if (trait && (result.trait?.kind !== trait.kind || result.trait?.key !== trait.key))
      throw new Error(sbsI18n("swade-better-effects.UI.Thistraitisnolongeravailable_7ce5a73b4b"));
  }
  const key = `${messageId}:${token.actor.uuid}`;
  const task = (saving.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
    if (result.payBenny) {
      if (token.actor.bennies < 1) throw new Error(sbsI18n("swade-better-effects.UI.NoBenniesremaining_7d9904a481"));
      await token.actor.update({"system.bennies.value": token.actor.bennies - 1});
      if (game.settings.get("swade", "hardChoices")) game.swade.sockets.giveBenny(game.users.filter(u => u.isGM && u.active).map(u => u.id));
      Hooks.callAll("swadeSpendBenny", token.actor);
    }
    const path = `targetResults.${token.id}.${result.mode}`;
    const previous = message.getFlag(MODULE_ID, path);
    await message.setFlag(MODULE_ID, path, {...result, previous: previous ? [previous.total, ...(previous.previous ?? [])].slice(0, 10) : []});
  });
  saving.set(key, task);
  try { await task; } finally { if (saving.get(key) === task) saving.delete(key); }
}

async function rerollChoice(token) {
  const count = () => Math.max(0, Number(token.actor.bennies ?? token.actor.system?.bennies?.value ?? 0) || 0);
  let dialog;
  const refresh = () => {
    const root = dialog?.element;
    const button = root?.querySelector('[data-action="benny"]');
    if (button) button.disabled = count() < 1;
    const value = root?.querySelector("[data-benny-count]");
    if (value) value.textContent = count();
  };
  const hook = Hooks.on("updateActor", refresh);
  try {
    return await foundry.applications.api.DialogV2.wait({window: {title: sbsI18n("swade-better-effects.UI.Reroll_a2c7482c1c", {p0: (token.name)})}, classes: ["sbe-app", "sbe-target-reroll"],
      render: (_event, app) => { dialog = app; refresh(); },
      content: `<p>${sbsI18n("swade-better-effects.UI.Benniesavailable_6674832359")} <strong data-benny-count>${count()}</strong></p>`, rejectClose: false,
      buttons: [{action: "free", label: sbsI18n("swade-better-effects.UI.Free_f411a1fb62")}, {action: "benny", label: sbsI18n("swade-better-effects.UI.Benny_0fac655825"), disabled: count() < 1,
        callback: () => count() > 0 ? "benny" : null}]});
  } finally { Hooks.off("updateActor", hook); }
}
const clean = value => String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();

export function opposedTN(message) {
  const total = damageRoll(message)?.total;
  const adjustment = Number(message.flags?.["swade-tools"]?.gmmod ?? 0);
  return Number.isFinite(total) && Number.isFinite(adjustment) ? total + adjustment : null;
}

function requiresExplicitOpposition(message) {
  return isDamageMessage(message) || !damageRoll(message) && templateOppositionRequests(message).length > 0;
}

export function castingTraitOpposition(source) {
  if (!source || !isTraitMessage(source) || isDamageMessage(source)) return null;
  const targetNumber = opposedTN(source);
  return targetNumber === null ? null : {source, targetNumber};
}

function oppositionSource(message, targetUuid, user = game.user) {
  if (!requiresExplicitOpposition(message)) return {source: message, targetNumber: opposedTN(message)};
  return templateOpposition(message, targetUuid, user, id => castingTraitOpposition(game.messages.get(id)));
}

function responseTargets(message) {
  const targets = new Map(messageTargets(message, messageContext(message)).map(token => [token.uuid, token]));
  for (const record of templateDamageRecords(message)) for (const uuid of record.context.targetUuids) {
    if (!targets.has(uuid)) {
      const token = foundry.utils.fromUuidSync(uuid);
      if (token) targets.set(uuid, token);
    }
  }
  return targets;
}

function ownedTargets(message) {
  return [...responseTargets(message).values()].filter(token => token.actor?.isOwner && (!token.hidden || game.user.isGM || token.isOwner));
}

function checkMessage(message, {opposed = false} = {}) {
  if (!message || message.visible === false || message.isContentVisible === false || game.messages.get(message.id) !== message) throw new Error(sbsI18n("swade-better-effects.UI.Theoriginalrollisnolonger_653ea0c74b"));
  if (requiresExplicitOpposition(message)) {
    if (!opposed || !templateOppositionRequests(message).length)
      throw new Error(sbsI18n("swade-better-effects.UI.DamageCardResistanceUnavailable"));
  } else if (opposedTN(message) === null) throw new Error(sbsI18n("swade-better-effects.UI.Thismessagehasnocompletedroll_9d8f362b7d"));
}

function oppositionData(message, defender, {source = message, targetNumber = opposedTN(message)} = {}) {
  const context = messageContext(source), {actor} = messageSources(source);
  return {messageUuid: message.uuid, targetNumber, flags: normalizeFlags(context.roll),
    actorUuid: context.actorUuid ?? actor?.uuid ?? null, tokenUuid: context.tokenUuid ?? null,
    defenderUuid: defender.uuid, whisper: [...message.whisper], blind: !!message.blind};
}

const opposedAttributes = () => Object.entries(CONFIG.SWADE.attributes).map(([key, data]) => ({key, name: game.i18n.localize(data.long)}));

export async function openOpposedRoll(message, {targetUuid} = {}) {
  checkMessage(message, {opposed: true});
  const targets = opposedTargets(message, targetUuid);
  if (!targets.length) throw new Error(sbsI18n("swade-better-effects.UI.Youneedownershipofatarget_47268d7a99"));
  if (targets.length === 1 && oppositionSource(message, targets[0].uuid)?.trait) return rollTargetOpposition(message, targets[0].uuid);
  const chooserKey = `${message.uuid}:${targetUuid ?? "all"}`;
  const existing = choosers.get(chooserKey);
  if (existing) { existing.bringToFront(); return existing; }
  const app = new OpposedRollChooser(message, targets, targetUuid, chooserKey);
  choosers.set(chooserKey, app);
  await app.render({force: true}); return app;
}

function opposedTargets(message, targetUuid) {
  return ownedTargets(message).filter(token => (!targetUuid || token.uuid === targetUuid) && oppositionSource(message, token.uuid));
}

class OpposedRollChooser extends foundry.applications.api.HandlebarsApplicationMixin(foundry.applications.api.ApplicationV2) {
  constructor(message, targets, fixedTarget, chooserKey) { super(); this.message = message; this.targetUuid = targets[0].uuid; this.fixedTarget = fixedTarget; this.chooserKey = chooserKey; this.query = ""; }
  static DEFAULT_OPTIONS = {classes: ["sbe-app", "sbe-opposed-chooser"], window: {get title() { return sbsI18n("swade-better-effects.UI.Opposeroll_e316eb5c3f"); }, icon: "fa-solid fa-dice"}, position: {width: 440},
    actions: {choose: async function (_event, target) {
      try { await this.choose(target.dataset.kind, target.dataset.trait); } catch (error) { ui.notifications.error(error.message, {console: true}); }
    }}};
  static PARTS = {choices: {template: `${TEMPLATE}/opposed-chooser.hbs`}};
  async _prepareContext() {
    const targets = opposedTargets(this.message, this.fixedTarget);
    if (!targets.some(token => token.uuid === this.targetUuid)) this.targetUuid = targets[0]?.uuid;
    const token = targets.find(token => token.uuid === this.targetUuid), actor = token?.actor;
    const die = data => `d${data?.sides ?? 4}${data?.modifier ? Number(data.modifier) > 0 ? ` +${data.modifier}` : ` ${data.modifier}` : ""}`;
    const opposition = oppositionSource(this.message, token?.uuid);
    const catalog = opposedAttributes();
    const required = actor && requiredOpposedTrait(actor, opposition?.trait, catalog);
    const attributes = catalog.filter(({key}) => actor?.system.attributes?.[key]?.die && (!required || required.kind === "attribute" && required.key === key))
      .map(({key, name}) => ({key, name, die: die(actor.system.attributes[key].die)}));
    const skills = ["character", "npc"].includes(actor?.type) ? actor.items.filter(item => item.type === "skill"
      && (!required || required.kind === "skill" && required.key === item.id))
      .map(item => ({key: item.id, name: item.name, die: die(item.system.die)})).sort((a,b) => a.name.localeCompare(b.name)) : [];
    if (required?.kind === "untrained") skills.push({...required, die: "d4 −2"});
    return {rootId: this.id, targets: targets.map(target => ({uuid: target.uuid, name: target.name})), multiple: targets.length > 1,
      selected: this.targetUuid, name: token?.name ?? sbsI18n("swade-better-effects.UI.Targetunavailable_06c6e81f76"),
      tn: opposition?.targetNumber, attributes, skills, query: this.query};
  }
  async _onRender(context, options) {
    await super._onRender(context, options);
    const search = this.element.querySelector('input[type="search"]');
    const filter = () => {
      this.query = search.value; const query = clean(this.query).trim();
      const choices = [...this.element.querySelectorAll(".sbe-trait-choice")];
      for (const choice of choices) choice.hidden = !clean(choice.dataset.name).includes(query);
      for (const group of this.element.querySelectorAll(".sbe-trait-group")) group.hidden = !group.querySelector(".sbe-trait-choice:not([hidden])");
      this.element.querySelector(".sbe-no-traits").hidden = choices.some(choice => !choice.hidden);
    };
    search.addEventListener("input", filter); filter();
    this.element.querySelector('select[name="target"]')?.addEventListener("change", event => { this.targetUuid = event.target.value; this.render(); });
    if (!this.focused) { search.focus(); this.focused = true; }
  }
  async choose(kind, key) {
    await this.close();
    return rollTargetOpposition(this.message, this.targetUuid, kind, key);
  }
  async _onClose(options) { choosers.delete(this.chooserKey); await super._onClose(options); }
}

export async function rollTargetOpposition(message, targetUuid, kind, key, payBenny = false) {
  checkMessage(message, {opposed: true});
  const token = ownedTargets(message).find(target => target.uuid === targetUuid);
  if (!token) throw new Error(sbsI18n("swade-better-effects.UI.Younolongerownthistarget_920bd490d1"));
  const opposition = oppositionSource(message, token.uuid);
  if (!opposition) throw new Error(sbsI18n("swade-better-effects.UI.TemplateOppositionUnavailable"));
  const actor = token.actor;
  const required = requiredOpposedTrait(actor, opposition.trait, opposedAttributes());
  if (required) ({kind, key} = required);
  const skill = kind === "skill" ? actor.items.get(key) : null;
  if (kind === "skill" ? skill?.type !== "skill" : kind === "attribute" ? !actor.system.attributes?.[key]?.die : required?.kind !== "untrained")
    throw new Error(sbsI18n("swade-better-effects.UI.Thistraitisnolongeravailable_7ce5a73b4b"));
  const name = required?.name ?? skill?.name ?? game.i18n.localize(CONFIG.SWADE.attributes[key].long);
  const sbeOpposition = {...oppositionData(message, token, opposition), inline: true, payBenny, trait: {kind, key, name}};
  const options = {sbeOpposition, sbsResistance: true, title: sbsI18n("swade-better-effects.UI.opposedrollTN_76a1ff5147", {p0: (name), p1: (sbeOpposition.targetNumber)}),
    flavour: `${foundry.utils.escapeHTML(name)} — opposed roll (TN ${sbeOpposition.targetNumber})`};
  if (kind === "untrained") return actor.makeUnskilledAttempt({...options, effectFlags: [name, "untrained"]});
  return kind === "skill" ? actor.rollSkill(key, options) : actor.rollAttribute(key, options);
}

function sourceItem(message, context = messageContext(message)) {
  return (context.itemUuid ? foundry.utils.fromUuidSync(context.itemUuid) : null) ?? messageSources(message).item;
}

export async function rollTargetShakeOff(message, targetUuid, strong = false, payBenny = false) {
  checkMessage(message);
  const token = ownedTargets(message).find(target => target.uuid === targetUuid);
  if (!token) throw new Error(sbsI18n("swade-better-effects.UI.Younolongerownthistarget_920bd490d1"));
  const item = sourceItem(message);
  const selected = shakeOffAction(item?.system.actions?.additional, strong);
  if (!selected) throw new Error(strong ? sbsI18n("swade-better-effects.UI.NoStrongShakeOffactionis_20b9cdc9cf") : sbsI18n("swade-better-effects.UI.NoShakeOffactionisdefined_57136f8ad2"));
  const [id, chosen] = selected, actor = token.actor;
  const action = {...chosen, name: chosen.name || (strong ? sbsI18n("swade-better-effects.ChatControls.StrongShakeOff") : sbsI18n("swade-better-effects.UI.ShakeOff_c3e5866333"))};
  const name = action.override || "vigor";
  const attribute = Object.entries(CONFIG.SWADE.attributes).find(([key, data]) =>
    [key, game.i18n.localize(data.long)].some(label => clean(label) === clean(name)))?.[0];
  const skill = !attribute && actor.items.find(skill => skill.type === "skill" && [skill.name, skill.system.swid].some(label => clean(label) === clean(name)));
  const response = {...oppositionData(message, token), inline: true, payBenny, targetNumber: 4, mode: "shakeOff", strong,
    trait: {kind: attribute ? "attribute" : "skill", key: attribute ?? skill?.id ?? null, name: action.name}, action: id};
  const options = {item: id ? item : undefined, sbsResistance: true, sbsTargetingAction: id, sbeResponse: response,
    additionalMods: action.modifier && Number(action.modifier) !== 0 ? [{label: action.name, value: action.modifier}] : [],
    rof: action.dice ?? 1, title: `${token.name}: ${action.name}`, flavour: action.name};
  return attribute ? actor.rollAttribute(attribute, options) : actor.rollSkill(skill?.id ?? null, options);
}

function targetRows(message, context, {damageCard, damageActions, records, targets, item}) {
  const ammunitionNotes = new Map();
  const section = document.createElement("section");
  section.className = "sbe-target-responses";
  section.setAttribute("aria-label", sbsI18n("swade-better-effects.UI.Targetresistancerolls_69521eff69"));
  const byUuid = new Map(targets.map(token => [token.uuid, token]));
  const damageByTarget = new Map();
  for (const record of records) for (const uuid of record.context.targetUuids) {
    if (!byUuid.has(uuid)) byUuid.set(uuid, foundry.utils.fromUuidSync(uuid));
    const saved = damageByTarget.get(uuid) ?? [];
    saved.push(record);
    damageByTarget.set(uuid, saved);
  }
  const called = messageCalledShot(message);
  const sourceTN = opposedTN(message);
  const explicit = requiresExplicitOpposition(message);
  for (const token of byUuid.values()) {
    if (!token?.actor || (token.hidden && !game.user.isGM && !token.isOwner)) continue;
    const requested = explicit && oppositionSource(message, token.uuid);
    if (explicit && !damageCard && !requested) continue;
    const responseModes = explicit ? (requested ? ["opposed"] : []) : sourceTN === null ? [] : ["opposed", "shakeOff"];
    const row = document.createElement("details"); row.className = "sbe-target-row";
    row.dataset.tokenUuid = token.uuid;
    const heading = document.createElement("summary"); heading.className = "sbe-target-heading";
    const name = document.createElement("span"); name.className = "sbe-target-name";
    const image = document.createElement("img"); image.src = token.texture.src; image.alt = "";
    image.className = "sbe-target-portrait";
    name.textContent = token.name;
    if (called?.tokenUuid === token.uuid) {
      const location = document.createElement("small"); location.className = "sbe-target-location";
      location.textContent = called.name; name.append(location);
    }
    const controls = document.createElement("span"); controls.className = "sbe-target-controls";
    const button = (action, icon, label, callback, disabled = false, rightClick) => {
      const a = document.createElement("a"); a.dataset.action = action;
      a.tabIndex = disabled ? -1 : 0; a.setAttribute("role", "button"); a.setAttribute("aria-label", label);
      a.dataset.tooltipText = label; a.setAttribute("aria-disabled", String(disabled));
      const glyph = document.createElement("i"); glyph.className = icon; a.append(glyph);
      const run = async event => {
        event.preventDefault(); event.stopPropagation();
        const right = event.type === "contextmenu";
        if ((right ? rightClick?.disabled ?? disabled : disabled) || a.dataset.busy) return;
        a.dataset.busy = "true";
        try { await (right ? rightClick.run(event) : callback(event)); } catch (error) { ui.notifications.error(error.message, {console: true}); }
        finally { delete a.dataset.busy; }
      };
      a.addEventListener("click", run);
      if (rightClick) a.addEventListener("contextmenu", run);
      a.addEventListener("keydown", event => { if (["Enter", " "].includes(event.key)) void run(event); });
      controls.append(a); return a;
    };
    for (const mode of responseModes) {
      const saved = message.getFlag(MODULE_ID, `targetResults.${token.id}.${mode}`);
      const label = mode === "opposed" ? sbsI18n("swade-better-effects.UI.OpposedRoll_e6332e73de") : sbsI18n("swade-better-effects.UI.ShakeOffShiftclickStrongShake_cb6d71c3bd");
      const rerun = async event => {
        if (saved) {
          const choice = await rerollChoice(token);
          if (!choice) return;
          if (mode === "opposed") return rollTargetOpposition(message, token.uuid, saved.trait.kind, saved.trait.key, choice === "benny");
          return rollTargetShakeOff(message, token.uuid, event.type === "contextmenu" || event.shiftKey || saved.strong, choice === "benny");
        }
        return mode === "opposed" ? openOpposedRoll(message, {targetUuid: token.uuid}) : rollTargetShakeOff(message, token.uuid, event.type === "contextmenu" || event.shiftKey);
      };
      const control = button(mode === "opposed" ? "opposed-roll" : "shake-off", mode === "opposed" ? "fa-solid fa-dice" : "fa-solid fa-person-running", label, rerun, !token.actor.isOwner,
        mode === "opposed" ? undefined : {run: rerun});
      const box = document.createElement("span"); box.className = "sbe-target-roll-box";
      control.before(box); box.append(control);
      if (mode === "opposed" && requested?.trait) {
        const trait = requiredOpposedTrait(token.actor, requested.trait, opposedAttributes());
        control.dataset.tooltipText = `${label} · ${trait.name}`;
      }
      if (!saved) continue;
      const tn = mode === "opposed" && !explicit ? sourceTN : saved.targetNumber;
      const outcome = opposedResult(saved.total, tn, saved.criticalFailure);
      const badge = document.createElement("span");
      box.dataset.rollOutcome = outcome.outcome === "Success" ? outcome.raises ? "raise" : "success" : "failure";
      badge.className = "sbe-target-result";
      badge.textContent = saved.total; control.append(badge);
      const tooltip = document.createElement("div");
      const title = document.createElement("strong"); title.textContent = sbsI18n("swade-better-effects.UI.TN_40a8723f1a", {p0: (saved.trait.name), p1: (tn)}); tooltip.append(title);
      for (const text of [`Result: ${saved.total} · ${outcome.outcome}${outcome.raises ? ` · ${outcome.raises} raises` : ""}`, saved.dice,
        (saved.modifiers ?? []).map(mod => `${mod.label}: ${mod.value}`).join("\n"), saved.previous?.length ? "Previous rolls: " + saved.previous.join(", ") : ""]) {
        if (!text) continue;
        tooltip.append(document.createElement("hr")); const section = document.createElement("div"); section.textContent = text; tooltip.append(section);
      }
      delete control.dataset.tooltipText;
      control.dataset.tooltipHtml = tooltip.outerHTML; control.dataset.tooltipClass = "sbe-resistance-tooltip";
    }
    const templateResults = (damageByTarget.get(token.uuid) ?? [])
      .map(record => inlineDamageMessage(message, token.uuid, record.id)).filter(Boolean);
    const object = calledShots()?.objectTarget?.(message, token);
    if (object && (damageCard || damageActions.length)) {
      const api = calledShots();
      const result = api.objectDamageResult(message, token);
      const ownedSource = !!item?.actor?.isOwner;
      const label = sbsI18n(`${MODULE_ID}.InlineDamage.Roll`);
      let rightClick;
      if (result?.revertible && game.user.isGM && object.isOwner) {
        rightClick = {disabled: false, run: event => damageMenu(event, [
          {key: "Revert", icon: "fa-solid fa-rotate-left", run: () => api.revertObjectDamage(message, token, result.id)}
        ])};
      } else if (result && !damageCard && !result.applied && ownedSource) {
        rightClick = {run: event => damageMenu(event, [
          {key: "Reroll", icon: "fa-solid fa-dice", run: () => api.openObjectDamage(message, token, {reroll: true})}
        ])};
      }
      const roll = button("target-damage", "fa-solid fa-burst", label, () => api.openObjectDamage(message, token),
        !!result?.applied || (!result && !ownedSource), rightClick);
      const box = document.createElement("span");
      box.className = "sbe-target-roll-box sbe-target-damage-box";
      if (result?.applied) box.dataset.resolution = "damaged";
      roll.before(box); box.append(roll);
      if (result) {
        const badge = document.createElement("span");
        badge.className = "sbe-target-result sbe-target-damage-result";
        badge.textContent = result.rawTotal;
        roll.append(badge);
      }
    } else if (!object && (damageCard || damageActions.length || templateResults.length)) {
      const ownedSource = item?.actor?.isOwner;
      const direct = damageCard ? message : inlineDamageMessage(message, token.uuid);
      const pending = templateResults.filter(result => !damageResolution(result, token)?.final);
      const saved = pending[0] ?? (direct && !damageResolution(direct, token)?.final ? direct : templateResults.at(-1) ?? direct);
      const resolution = damageResolution(saved ?? message, token);
      const label = sbsI18n(`${MODULE_ID}.InlineDamage.Roll`);
      let rightClick;
      if (resolution?.final && resolution.undo && game.user.isGM && token.actor.isOwner) {
        rightClick = {disabled: false, run: event => damageMenu(event, [
          {key: "Revert", icon: "fa-solid fa-rotate-left", run: () => revertDamageResolution(saved ?? message, token, resolution.resultKey)}
        ])};
      } else if (!saved?.templateDamageId && !resolution?.undo) {
        rightClick = {disabled: resolution ? !game.user.isGM : !ownedSource, run: event => {
          if (resolution) return unlockDamageResolution(message, token);
          if (!saved) return rollInlineDamage(message, token.uuid, {allTargets: true});
          return damageMenu(event, [["Reroll", false], ["RerollAll", true]].map(([key, allTargets]) => ({
            key, icon: "fa-solid fa-dice", run: () => rollInlineDamage(message, token.uuid, {allTargets})
          })));
        }};
      }
      const noEffect = resolution?.final && resolution.state === "none";
      const roll = button("target-damage", noEffect ? "fa-solid fa-shield" : "fa-solid fa-burst", label,
        () => saved ? resolveMessageDamage(saved, {tokens: [token]}) : rollInlineDamage(message, token.uuid),
        !!resolution?.final || (saved ? !game.user.isGM : !ownedSource), rightClick);
      const box = document.createElement("span"); box.className = "sbe-target-roll-box sbe-target-damage-box";
      if (saved?.templateDamageId) box.dataset.templateDamage = saved.templateDamageId;
      if (resolution) box.dataset.resolution = resolution.state;
      roll.before(box); box.append(roll);
      if (saved) {
        const savedRoll = damageRoll(saved);
        if (!damageCard) {
          const profiles = savedRoll.terms?.[0]?.options?.["swade-better-combat"]?.damage?.profiles;
          const note = game.modules.get("swade-better-combat")?.api?.ammunitionNote?.(profiles, "damage");
          if (note) ammunitionNotes.set(note.textContent, note);
        }
        const result = document.createElement("span");
        result.textContent = savedRoll.total;
        result.className = "sbe-target-result sbe-target-damage-result";
        roll.append(result);
        const tip = document.createElement("div");
        tip.className = "sbe-damage-tooltip";
        if (saved.templateDamageId) {
          const heading = document.createElement("div");
          heading.textContent = records.find(record => record.id === saved.templateDamageId)?.label ?? label;
          tip.append(heading);
        }
        const formula = document.createElement("strong");
        formula.textContent = savedRoll.formula;
        tip.append(formula, document.createElement("hr"));
        if (noEffect) {
          const outcome = document.createElement("div");
          outcome.textContent = resolution.reason ?? sbsI18n(`${MODULE_ID}.Damage.NoEffect`);
          tip.append(outcome, document.createElement("hr"));
        }
        const breakdown = game.modules.get("swade-better-combat")?.api?.damageBreakdown?.(savedRoll);
        if (breakdown) tip.append(breakdown);
        else if (savedRoll.dice?.length) {
          void savedRoll.getTooltip().then(html => {
            tip.insertAdjacentHTML("beforeend", html);
            roll.dataset.tooltipHtml = tip.outerHTML;
          }).catch(error => console.error(`${MODULE_ID} | Damage breakdown`, error));
        } else tip.append(sbsI18n(`${MODULE_ID}.Damage.NoDice`));
        roll.dataset.tooltipHtml = tip.outerHTML;
        delete roll.dataset.tooltipText;
      } else {
        roll.dataset.tooltipText = `${label} · ${damageActions[0]?.formula ?? ""}`;
      }
    }
    heading.append(image, name, controls);
    const flags = document.createElement("div"); flags.className = "sbe-target-flags";
    if (!game.user.isGM) heading.addEventListener("click", event => event.preventDefault());
    row.append(heading, flags);
    section.append(row);
  }
  section.append(...ammunitionNotes.values());
  return section;
}

function renderAttackOutcome(message, content, context, {damageCard, targets: allTargets, item}) {
  content.querySelector(".sbs-attack-outcomes")?.remove();
  const weapon = item?.type === "weapon" || item?.type === "shield" && item.system?.isMelee;
  if (damageCard || context.opposition || context.response || !weapon) return;
  const total = opposedTN(message);
  if (!Number.isFinite(total)) return;
  const group = document.createElement("div"); group.className = "sbs-attack-outcomes";
  const called = messageCalledShot(message);
  const targets = allTargets.filter(token => token.actor && (!token.hidden || game.user.isGM || token.isOwner));
  const results = targets.length ? targets.map(token => ({name: token.name, ...inlineAttackOutcome(message, token, context, item)}))
    : [{hit: !damageRoll(message)?.isCritfail && total >= (called?.targetNumber ?? damageRoll(message)?.targetNumber ?? 4),
      raise: !damageRoll(message)?.isCritfail && total >= (called?.targetNumber ?? damageRoll(message)?.targetNumber ?? 4) + 4}];
  for (const result of results) {
    const state = !result.hit ? "failure" : result.raise ? "raise" : "success";
    const row = document.createElement("p"); row.className = "sbs-attack-outcome"; row.dataset.outcome = state;
    const icon = document.createElement("i"); icon.className = "fa-solid " + (state === "failure" ? "fa-xmark" : state === "raise" ? "fa-check-double" : "fa-check");
    row.append((targets.length > 1 ? result.name + " · " : "") + sbsI18n(`${MODULE_ID}.AttackOutcome.${state}`), icon); group.append(row);
  }
  const roll = content.querySelector(".swade-roll-message") ?? content;
  const modifiers = roll.querySelector("details.modifiers");
  if (modifiers) modifiers.before(group); else roll.append(group);
}

export function managesAttackRows(message, context = messageContext(message), {
  records = templateDamageRecords(message), damageCard = isDamageMessage(message),
  targets = messageTargets(message, context), item = damageSource(message, context)
} = {}) {
  if (templateOppositionRequests(message).length && (damageCard || !damageRoll(message))) return targets.some(token => token.actor);
  if (messageCalledShot(message)?.kind === "item") return targets.some(token => {
    return (!token.hidden || game.user.isGM || token.isOwner) && calledShots()?.objectTarget?.(message, token);
  });
  if (records.length) return true;
  return !!(usesTargetRows({item: sourceItem(message, context) ?? item, context, damage: damageCard})
    && opposedTN(message) !== null && targets.some(token => token.actor));
}

export function renderOpposedRoll(message, html, context) {
  const content = html.querySelector(".message-content") ?? html;
  const view = {damageCard: isDamageMessage(message), targets: messageTargets(message, context),
    item: damageSource(message, context), records: templateDamageRecords(message)};
  renderAttackOutcome(message, content, context, view);
  if (!html.dataset.sbeSharedDamageBound && messageCalledShot(message)?.kind !== "item") {
    html.dataset.sbeSharedDamageBound = "true";
    html.addEventListener("contextmenu", event => {
      const button = event.target.closest('.damage-rolls button, [data-action="damage"], .swadetools-rolldamage');
      if (!button) return;
      const targets = messageTargets(message, messageContext(message));
      const target = targets.find(target => target.id === button.getAttribute("data-swadetools-targetid")) ?? targets[0];
      if (!target || !damageSource(message)?.actor?.isOwner) return;
      event.preventDefault(); event.stopImmediatePropagation();
      void rollInlineDamage(message, target.uuid, {allTargets: true, damageAction: button.dataset.action})
        .catch(error => ui.notifications.error(error.message, {console: true}));
    }, {capture: true});
  }
  if (context.opposition && Number.isFinite(opposedTN(message)) && Number.isFinite(context.opposition.targetNumber)) {
    const opposition = context.opposition, total = opposedTN(message);
    const result = opposedResult(total, opposition.targetNumber, !!damageRoll(message).isCritfail);
    const summary = document.createElement("p"); summary.className = "sbe-opposed-result";
    summary.textContent = sbsI18n("swade-better-effects.UI.OpposedrollTN_91ddc08d86", {p0: (opposition.targetNumber), p1: (result.outcome), p2: (result.raises ? ` · ${result.raises} raise${result.raises === 1 ? "" : "s"}` : "")});
    content.append(summary);
  }
  if (!managesAttackRows(message, context, view)) return;
  const damageActions = view.damageCard ? [] : inlineDamageActions(message, view.item);
  content.querySelector(".sbe-target-responses")?.remove();
  content.append(targetRows(message, context, {...view, damageActions}));
  html.classList.toggle("sbe-inline-damage-card", view.damageCard || damageActions.length > 0 || view.records.length > 0);
}

export function installOpposedRolls() {
  registerInlineDamage();
  Hooks.on("updateChatMessage", refreshInlineDamageResolvers);
  CONFIG.queries[RESULT_QUERY] = (request, context) => {
    if (!game.user.isGM) throw new Error(sbsI18n("swade-better-effects.UI.OnlyaGMmayhandleremote_8f4db2cf4d"));
    return saveTargetResult(request, context);
  };
  // Native dialogs reconstruct Roll.options from the terms. Restore the TN at
  // serialization, including native and Tools rerolls, before the card is saved.
  wrapMethod(CONFIG.Dice.SwadeRoll.prototype, "toMessage", async function (original, messageData = {}, options = {}) {
    const source = {...messageData, significantRoll: this, getFlag: (scope, key) => messageData.flags?.[scope]?.[key]};
    const context = messageContext(source);
    // Keep the native damage dialog while storing its result in the parent card.
    if (context.inlineDamage && isDamageMessage(source)) return null;
    const opposition = context.opposition ?? context.response;
    if (opposition) {
      opposition.modifiers = (this.modifiers ?? []).filter(mod => !mod.ignore).map(mod => ({label: game.i18n.localize(mod.label), value: String(mod.value)}));
      this.options.targetNumber = opposition.targetNumber;
      const defender = foundry.utils.fromUuidSync(opposition.defenderUuid);
      if (defender?.actor) messageData.speaker = ChatMessage.getSpeaker({actor: defender.actor, token: defender, scene: defender.parent});
    }
    if (context.request) {
      this.options.targetNumber = context.request.targetNumber;
      const token = context.request.tokenUuid ? foundry.utils.fromUuidSync(context.request.tokenUuid) : null;
      if (token?.actor) messageData.speaker = ChatMessage.getSpeaker({actor: token.actor, token, scene: token.parent});
    }
    if (opposition?.inline) {
      const parent = foundry.utils.fromUuidSync(opposition.messageUuid);
      const request = {messageId: parent?.id, targetUuid: opposition.defenderUuid, result: {
        mode: context.response ? "shakeOff" : "opposed", total: this.total, criticalFailure: !!this.isCritfail,
        targetNumber: opposition.targetNumber, trait: opposition.trait, strong: !!opposition.strong,
        payBenny: !!opposition.payBenny, modifiers: opposition.modifiers,
        dice: (this.dice ?? []).map(die => `d${die.faces}: ${(die.results ?? []).filter(r => r.active !== false).map(r => r.result).join(" + ")}`).join("; ")
      }};
      if (game.user.isGM || parent?.isOwner) await saveTargetResult(request, {user: game.user});
      else if (game.users.activeGM) await game.users.activeGM.query(RESULT_QUERY, request);
      else throw new Error(sbsI18n("swade-better-effects.UI.AnactiveGMisrequiredto_13be4fb2d3"));
      return null;
    }
    setRollContext(this, snapshotRollNotes(context, source));
    return original(messageData, context.request?.lingering ? {...options, messageMode: "public"} : options);
  });
  const refreshParent = message => {
    const context = storedRollContext(message);
    const uuid = (context?.opposition ?? context?.response)?.messageUuid;
    if (!uuid) return;
    const parent = foundry.utils.fromUuidSync(uuid);
    if (parent?.documentName === "ChatMessage") void refreshMountedChatMessage(parent);
  };
  for (const hook of ["createChatMessage", "updateChatMessage", "deleteChatMessage"]) Hooks.on(hook, refreshParent);
  Hooks.on("deleteChatMessage", message => {
    for (const [key, app] of choosers) if (key.startsWith(message.uuid + ":")) void app.close();
  });
  Hooks.on("renderRollDialog", app => {
    if (!app.ctx?.roll) return;
    const context = messageContext({significantRoll: app.ctx.roll, getFlag: () => undefined});
    const opposition = context.opposition ?? context.response;
    const request = context.request;
    if (!opposition && !request) return;
    app.element.querySelector(".sbe-opposed-tn")?.remove();
    const label = document.createElement("p"); label.className = "sbe-opposed-tn";
    label.textContent = sbsI18n("swade-better-effects.UI.Targetnumber_b76c6ec6d7", {p0: (context.response ? context.response.trait?.name ?? sbsI18n("swade-better-effects.UI.ShakeOff_c3e5866333") : opposition ? sbsI18n("swade-better-effects.UI.Opposedroll_6e1d1956ac") : sbsI18n("swade-better-effects.UI.Requestedroll_ba12d64e14")), p1: ((opposition ?? request).targetNumber)});
    (app.element.querySelector(".window-content") ?? app.element).prepend(label);
    const visibility = opposition ?? request;
    if (visibility?.lingering || visibility?.whisper?.length) {
      const mode = app.element.querySelector("#messageMode");
      mode.value = visibility.lingering ? "public" : visibility.blind ? "blind" : "gm";
      mode.disabled = true; mode.title = opposition ? sbsI18n("swade-better-effects.UI.Visibilityfollowstheoriginalroll_cc4a54417d") : sbsI18n("swade-better-effects.UI.Visibilityfollowstherollrequest_963f3f38c0");
    }
  });
}
