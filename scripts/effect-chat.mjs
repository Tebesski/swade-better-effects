import {CHAT_MESSAGE_KEY, MODULE_ID} from "./constants.mjs";
import {effectConditions} from "./effects.mjs";
import {documentFlags} from "./flags.mjs";
import {emptyPredicate, flagMatcher, normalizePattern, testPredicate} from "./rules.mjs";
import {cleanRollNote} from "./roll-notes.mjs";
import {withSuppressionScope} from "./flag-changes.mjs";
import {effectLevel} from "./effect-levels.mjs";

const MODES = {public: "PublicCharacter", gm: "PrivateGM", blind: "BlindGM", self: "SelfOnly"};
const TIMES = {end: "AtTurnEnd", start: "AtTurnStart", gain: "OnReceivingFlag", loss: "OnLosingFlag"};
const text = key => game.i18n.localize(`SBE.ChatBehaviour.${key}`);

export function configureEffectChat(rule = {}, {scheduled = false} = {}) {
  const form = document.createElement("div");
  function field(name, key, control) {
    const group = document.createElement("label");
    group.className = "form-group";
    const label = document.createElement("span");
    label.textContent = text(key);
    control.setAttribute("name", name);
    group.append(label, control);
    form.append(group);
    return group;
  }
  function choices(entries, selected) {
    const select = document.createElement("select");
    for (const [value, label] of Object.entries(entries)) select.add(new Option(text(label), value, value === selected));
    return select;
  }
  field("mode", "Mode", choices(MODES, rule.mode ?? "public"));
  if (!scheduled) {
    field("timing", "Timing", choices(TIMES, rule.timing ?? "end"));
    const flag = Object.assign(document.createElement("input"), {type: "text", autocomplete: "off",
      placeholder: "wounded-*", defaultValue: rule.flag ?? ""});
    field("flag", "FlagPattern", flag).dataset.chatFlag = "";
  }
  const editor = foundry.applications.elements.HTMLProseMirrorElement.create({
    name: "sbeChatMessage", value: rule.html ?? "", height: 200
  });
  form.append(editor);
  return foundry.applications.api.DialogV2.prompt({
    classes: ["sbe-app"], window: {title: text("Name")}, position: {width: 540}, content: form, rejectClose: false,
    render: (_event, dialog) => {
      if (scheduled) return;
      const timing = dialog.element.querySelector('[name="timing"]');
      const group = dialog.element.querySelector("[data-chat-flag]");
      const toggle = () => { group.hidden = !["gain", "loss"].includes(timing.value); };
      timing.addEventListener("change", toggle);
      toggle();
    },
    ok: {label: text("Save"), callback: (_event, button) => {
      const {mode, timing, flag} = button.form.elements;
      const data = {mode: mode.value, html: button.form.querySelector("prose-mirror").value};
      return scheduled ? validateChatContent(data) : validateEffectChat({...data, timing: timing.value, flag: flag.value});
    }}
  });
}

export function validateChatContent(data = {}) {
  const {mode} = data;
  const html = cleanRollNote(data.html);
  if (!Object.hasOwn(MODES, mode)
    || (!html.replace(/<[^>]*>/g, "").trim() && !/<img\b/i.test(html))) throw new Error(text("Invalid"));
  return {mode, html};
}

export function validateEffectChat(data = {}) {
  const {timing} = data;
  const flag = normalizePattern(data.flag);
  if (!Object.hasOwn(TIMES, timing) || (["gain", "loss"].includes(timing) && !flag)) throw new Error(text("Invalid"));
  return {...validateChatContent(data), timing, ...(["gain", "loss"].includes(timing) ? {flag} : {})};
}

export function changedFlagMatches(timing, pattern, previous, current) {
  const match = flagMatcher(pattern);
  if (timing === "gain") return [...current].some(flag => !previous.has(flag) && match(flag));
  if (timing === "loss") return [...previous].some(flag => !current.has(flag) && match(flag));
  return false;
}

function rulesFor(actor, timings) {
  const rules = [];
  return withSuppressionScope(actor, () => {
    for (const effect of actor.allApplicableEffects()) {
      const changes = effect._source.system.changes;
      if (!changes.some(change => change.key === CHAT_MESSAGE_KEY && timings.includes(change.value?.timing))
        || !effect.active) continue;
      const conditions = effectConditions(effect);
      for (const [index, change] of changes.entries()) {
        if (change.key !== CHAT_MESSAGE_KEY || conditions[index] === null || !timings.includes(change.value?.timing)) continue;
        rules.push({rule: change.value, predicate: conditions[index]?.predicate ?? emptyPredicate(), effect});
      }
    }
    return rules;
  });
}

function owner(actor, userId) {
  const owns = user => user?.active && actor.testUserPermission(user, "OWNER");
  const user = game.users.get(userId);
  if (owns(user) && !user.isGM) return user;
  return game.users.find(user => user.character?.uuid === actor.uuid && owns(user))
    ?? game.users.find(user => !user.isGM && owns(user)) ?? game.user;
}

const report = error => console.error(`${MODULE_ID} | Effect chat`, error);
const authority = actor => game.users.activeGM ?? game.users.find(user => user.active && actor.testUserPermission(user, "OWNER"));
const flagsFor = (actor, token) => documentFlags(actor, token ?? actor.token);

export async function postEffectChat(actor, token, {rule, effect}, userId) {
  const ChatMessage = CONFIG.ChatMessage.documentClass;
  const html = cleanRollNote(rule.html, {publicContent: true}).replace(/@level\b/g, String(effectLevel(effect)));
  const content = await foundry.applications.ux.TextEditor.implementation.enrichHTML(html, {
    secrets: false, relativeTo: actor, rollData: actor.getRollData(), embeds: false
  });
  const hidden = token?.hidden || effect.getFlag(MODULE_ID, "hideFromPlayers");
  const gm = ChatMessage.getWhisperRecipients("GM").map(user => user.id);
  const whisper = hidden || ["gm", "blind"].includes(rule.mode) ? gm
    : rule.mode === "self" ? [owner(actor, userId).id] : [];
  if ((hidden || rule.mode !== "public") && !whisper.length) return;
  await ChatMessage.create({content, speaker: ChatMessage.getSpeaker({actor, token}), whisper,
    style: whisper.length ? CONST.CHAT_MESSAGE_STYLES.OTHER : CONST.CHAT_MESSAGE_STYLES.IC,
    blind: rule.mode === "blind"});
}

const sentTurns = new Set();
export async function sendTurnMessages(combat, combatant, timing, turn) {
  const actor = combatant?.actor;
  if (!actor || turn?.skipped || !authority(actor)?.isSelf) return;
  const rules = rulesFor(actor, [timing]);
  if (!rules.length) return;
  const key = `${combat.id}:${combatant.id}:${turn?.round}:${turn?.turn}:${timing}`;
  if (sentTurns.has(key)) return;
  sentTurns.add(key);
  if (sentTurns.size > 400) sentTurns.delete(sentTurns.values().next().value);
  const flags = flagsFor(actor, combatant.token);
  for (const entry of rules) if (testPredicate(entry.predicate, {actor: flags})) {
    await postEffectChat(actor, combatant.token, entry).catch(report);
  }
}

export function registerEffectChat() {
  const snapshots = new Map();
  const queued = new Map();
  const timings = ["gain", "loss"];
  function check(actor, token, userId, baseline) {
    if (!authority(actor)?.isSelf) return;
    const rules = rulesFor(actor, timings);
    if (!rules.length) {
      snapshots.delete(actor.uuid);
      return;
    }
    const current = new Set(flagsFor(actor, token));
    const previous = snapshots.get(actor.uuid);
    snapshots.set(actor.uuid, current);
    if (!previous || baseline) return;
    const context = {actor: [...current]};
    for (const entry of rules) {
      const {timing, flag} = entry.rule;
      if (changedFlagMatches(timing, flag, previous, current) && testPredicate(entry.predicate, context)) {
        void postEffectChat(actor, token, entry, userId).catch(report);
      }
    }
  }
  function schedule(actor, userId, token) {
    if (!actor || !game.ready) return;
    const uuid = actor.uuid;
    const pending = queued.has(uuid);
    queued.set(uuid, {actor, userId, token});
    if (pending) return;
    queueMicrotask(() => {
      const current = queued.get(uuid);
      queued.delete(uuid);
      try { check(current.actor, current.token, current.userId); }
      catch (error) { report(error); }
    });
  }
  function seedTokens() {
    for (const token of canvas.scene?.tokens ?? []) {
      if (!token.actorLink && token.actor) check(token.actor, token, undefined, true);
    }
  }
  Hooks.once("ready", () => {
    for (const actor of game.actors) check(actor, undefined, undefined, true);
    seedTokens();
  });
  Hooks.on("canvasReady", seedTokens);
  Hooks.on("updateActor", (actor, _changes, _options, userId) => schedule(actor, userId));
  for (const operation of ["create", "update", "delete"]) for (const type of ["Item", "ActiveEffect"]) {
    Hooks.on(`${operation}${type}`, (document, ...args) => schedule(document.actor, args.at(-1)));
  }
  Hooks.on("updateToken", (token, changes, _options, userId) => {
    const changedActor = changes.delta || changes.actorId || changes.actorLink !== undefined;
    if (!changedActor && !snapshots.size) return;
    const actor = token.actor;
    if (changedActor || snapshots.has(actor?.uuid)) schedule(actor, userId, token);
  });
  Hooks.on("updateCombatant", (combatant, _changes, _options, userId) => {
    if (snapshots.has(combatant.actor?.uuid)) schedule(combatant.actor, userId, combatant.token);
  });
  Hooks.on("deleteToken", token => { if (!token.actorLink) snapshots.delete(token.actor?.uuid); });
  Hooks.on("deleteActor", actor => snapshots.delete(actor.uuid));
}
