import {t as sbsI18n} from "./i18n.mjs";
import {APPLICATION_KEY, MODULE_ID} from "./constants.mjs";
import {applicationMatches, damageConditions} from "./application-data.mjs";
import {sourceBinding} from "./lingering-opposition.mjs";
import {resolveApplicationItem, resolveApplicationMacro} from "./application-config.mjs";
import {messageTargets} from "./chat-flags.mjs";
import {isGear} from "./default-flags.mjs";
import {collectRules, effectConditions, effectApplicationData} from "./effects.mjs";
import {documentFlags, rollTarget} from "./flags.mjs";
import {blockedEffectNotice, immunityMatch} from "./immunity-notices.mjs";
import {hiddenFromPlayers} from "./visibility.mjs";
import {resolveOutcomeEffect} from "./lingering-config.mjs";
import {buildRollRequest, postApplicationRequest} from "./requests.mjs";
import {damageRoll, isDamageMessage, isTraitMessage, messageContext, traitAdjustment} from "./roll-context.mjs";
import {criticalFailure} from "./roll-outcomes.mjs";
import {hasCondition, normalizeFlags} from "./rules.mjs";
import {inlineDamageMessage} from "./inline-damage.mjs";
import {rollFlagsAtTarget} from "./attack-range.mjs";
import {withGrantedRollFlags} from "./roll-flags.mjs";

const damageQuery = `${MODULE_ID}.applicationDamage`;
const removalQuery = `${MODULE_ID}.applicationRemove`;
const macroQuery = `${MODULE_ID}.applicationMacro`;
const COMBAT_ID = "swade-better-combat";
const combatFlag = (message, key) => message.flags?.[COMBAT_ID]?.[key]
  ?? (game.modules.get(COMBAT_ID)?.active ? message.getFlag(COMBAT_ID, key) : undefined);
const pendingRemoval = new Set();
const runningMacros = new Set();
const fired = new Set();
const log = error => console.error(`${MODULE_ID} | Application`, error);
const owns = (actor, user) => !!actor && !!user && actor.testUserPermission(user, "OWNER");
const resolve = uuid => typeof uuid === "string" && uuid ? foundry.utils.fromUuidSync(uuid) : null;
let toolsAttackHit;

export function setToolsApplicationAttackHit(test) { toolsAttackHit = test; }

function effectRules(effect) {
  if (!effect.active) return [];
  const conditions = effectConditions(effect);
  return effect._source.system.changes.flatMap((change, index) => change.key === APPLICATION_KEY && change.type === "add"
    && change.value && conditions[index] !== null && !hasCondition(conditions[index]?.predicate) ? [{effect, index, rule: change.value}] : []);
}

export function snapshotItemApplications(item) {
  return Array.from(item.effects ?? []).flatMap(effect => effectRules(effect)
    .filter(({rule}) => rule.behaviour !== "macro" && rule.enabled !== false)
    .map(({index, rule}) => ({id: effect.id + ":" + index, name: effect.name, flags: documentFlags(effect), rule: structuredClone(rule)})));
}

function combatData(message) {
  const roll = damageRoll(message);
  const damage = combatFlag(message, "damage") ?? roll?.terms?.[0]?.options?.[COMBAT_ID]?.damage;
  const attack = combatFlag(message, "attack");
  const data = isDamageMessage(message) ? damage : attack;
  return {data, charged: !!data?.profiles?.some(profile => profile.kind === "pack")
    && (!data?.hitCost || data.powerPaidOnHit)};
}

function profileRules(actor, profiles) {
  return (profiles ?? []).flatMap(profile => (profile.applications ?? []).filter(entry => entry.rule && entry.rule.behaviour !== "macro")
    .map(({id, name, flags, rule}) => ({actor, name, flags, rule, snapshot: true, id: profile.code + ":" + id})));
}

function applicationRules(context, author, message) {
  const actor = resolve(context.actorUuid);
  if (actor?.documentName !== "Actor" || !owns(actor, author)) return [];
  const resolved = resolve(context.itemUuid);
  const item = resolved?.documentName === "Item" && owns(resolved.actor, author) ? resolved : null;
  const effects = new Set(actor.allApplicableEffects());
  for (const effect of item?.effects ?? []) effects.add(effect);
  const rules = [...effects].filter(effect => effect.parent === item || !isGear(effect.parent) && effect.parent?.type !== "power")
    .flatMap(effect => effectRules(effect).map(entry => ({actor, item, ...entry})));
  return item && message ? [...rules, ...profileRules(actor, combatData(message).data?.profiles)] : rules;
}

export function hasDamageApplications(message, context = messageContext(message)) {
  return applicationRules(context, message.author, message).some(({rule}) => rule.enabled !== false && damageConditions.includes(rule.condition));
}

function audience(message, target, recipient) {
  const hidden = target.hidden || recipient?.token?.hidden;
  if (!hidden && !message.whisper.length) return [];
  const ids = hidden ? [] : message.whisper.filter(id => !message.blind || game.users.get(id)?.isGM);
  return [...new Set([game.user.id, ...ids, ...game.users.filter(user => user.isGM || owns(recipient?.actor, user)).map(user => user.id)])];
}

function immune(actor, token, context, flags) {
  if (!flags.length) return null;
  const target = rollTarget({}, token, actor).flags;
  const defenderRules = collectRules(actor, undefined, target);
  return immunityMatch({context: {...context, hasRoll: true, roll: flags, target}, defenderRules}, {requireFlag: true});
}

async function askRemove(effect) {
  if (!effect?.isOwner || effect.documentName !== "ActiveEffect" || !effect.actor) return;
  const content = document.createElement("div");
  content.textContent = sbsI18n("swade-better-effects.UI.RemovefromnowthatitsApplication_1dd8460362", {p0: (effect.name), p1: (effect.parent.name)});
  const remove = await foundry.applications.api.DialogV2.confirm({
    window: {title: sbsI18n("swade-better-effects.UI.RemoveonUse_3486d826a6")}, content, rejectClose: false,
    yes: {label: sbsI18n("swade-better-effects.UI.Remove_c3812fc4ac")}, no: {label: sbsI18n("swade-better-effects.UI.Keep_183f00f483"), default: true}
  });
  if (remove && resolve(effect.uuid) === effect) await effect.delete();
}

function promptRemove(message, effect) {
  if (pendingRemoval.has(effect.uuid)) return;
  pendingRemoval.add(effect.uuid);
  const author = message.author;
  const owner = author?.active && effect.testUserPermission(author, "OWNER") ? author : game.user;
  const task = owner.isSelf ? askRemove(effect) : owner.query(removalQuery, {effectUuid: effect.uuid});
  void task.catch(log).finally(() => pendingRemoval.delete(effect.uuid));
}

async function runMacro({messageUuid, tokenUuid, effectUuid, index, attempt, attack, shaken, wounds, charged}) {
  const message = resolve(messageUuid);
  if (message?.documentName !== "ChatMessage" || message.author?.id !== game.user.id) return false;
  const target = resolve(tokenUuid);
  if (target?.documentName !== "Token" || !target.actor) return false;
  const context = messageContext(message);
  const entry = applicationRules(context, game.user).find(candidate => candidate.effect?.uuid === effectUuid && candidate.index === index);
  const event = {attempt, attack, shaken, wounds, charged};
  if (entry?.rule.behaviour !== "macro" || !applicationMatches(entry.rule, event)) return false;
  const macro = await resolveApplicationMacro(entry.rule.macroUuid);
  if (!macro) throw new Error(sbsI18n("swade-better-effects.UI.TheApplicationmacroisunavailableor_d5057c8085"));
  const key = `${effectUuid}:${index}`;
  if (runningMacros.has(key)) return false;
  runningMacros.add(key);
  try {
    const {actor, item, effect} = entry;
    const sourceToken = resolve(context.tokenUuid);
    const flags = normalizeFlags([...documentFlags(effect), ...normalizeFlags(entry.rule.flags)]);
    await macro.execute({actor, token: sourceToken?.object ?? null, sourceToken, item, targetActor: target.actor,
      targetToken: target, effect, message, application: {...event, condition: entry.rule.condition, flags}});
    return true;
  } finally { runningMacros.delete(key); }
}

function claimTrigger(entry, recipient, event) {
  if (!event.id || !entry.snapshot && !entry.effect?.getFlag(MODULE_ID, "combatAbility")) return true;
  const key = JSON.stringify([event.id, recipient?.uuid, entry.effect?.uuid ?? entry.id, entry.index, entry.rule.condition]);
  if (fired.has(key)) return false;
  fired.add(key);
  if (fired.size > 1000) fired.delete(fired.values().next().value);
  return true;
}

async function offerTemplate(message, target, source, label, uuid, author) {
  const templates = game.modules.get("swade-better-templates")?.api;
  if (!templates?.placeTemplate) return false;
  const item = await resolveApplicationItem(uuid, author);
  if (!item || !templates.readCastAutomation(item).shapes.length) return false;
  const escape = foundry.utils.escapeHTML;
  const whisper = audience(message, target, source);
  await CONFIG.ChatMessage.documentClass.create({
    content: '<p><strong>' + escape(label) + '</strong></p><button type="button" class="sbe-place-application-template">Place '
      + escape(item.name) + '</button>', speaker: {alias: source.token?.name ?? source.actor.name}, whisper,
    flags: {[MODULE_ID]: {applicationTemplate: {itemUuid: item.uuid, actorUuid: source.actor.uuid, tokenUuid: source.token?.uuid,
      originId: message.id}}}
  }, {messageMode: whisper.length ? "gm" : "public"});
  return true;
}

function renderTemplateOffer(message, html) {
  const data = message.getFlag(MODULE_ID, "applicationTemplate");
  if (!data) return;
  const button = html.querySelector(".sbe-place-application-template");
  if (!button) return;
  const actor = resolve(data.actorUuid);
  if (!message.isContentVisible || !owns(actor, game.user)) return button.remove();
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const templates = game.modules.get("swade-better-templates")?.api;
      const item = await resolveApplicationItem(data.itemUuid);
      if (!templates?.placeTemplate || !item) throw new Error("The linked Better Templates item is unavailable.");
      const original = game.messages.get(data.originId);
      const cast = original && game.modules.get("swade-better-powers")?.api?.getCastContext?.(original);
      await templates.placeTemplate(item, null, {source: resolve(data.tokenUuid), chatMessageId: message.id,
        castContext: cast?.itemUuid === item.uuid ? cast : undefined});
    } catch (error) { ui.notifications.warn(error.message); }
    finally { button.disabled = false; }
  });
}

async function runApplications(message, context, events, rules, author = message.author) {
  const used = new Set();
  for (const {target, ...event} of events) {
    const notes = [];
    const sfx = {messageId: message.id, sourceUuid: context.tokenUuid, targetUuid: target.uuid, itemUuid: context.itemUuid,
      rollFlags: context.hasRoll ? withGrantedRollFlags({...context, roll: rollFlagsAtTarget(context, target.uuid)}).roll : undefined};
    for (const entry of rules) {
      const {effect, actor, index, rule} = entry;
      if (!applicationMatches(rule, event) || event.selfOnly && (rule.recipient === "target" && !["note", "template"].includes(rule.behaviour)
        || rule.behaviour === "macro")) continue;
      const name = effect?.name ?? entry.name;
      const flags = normalizeFlags([...(effect ? documentFlags(effect) : entry.flags ?? []), ...normalizeFlags(rule.flags)]);
      const sourceToken = resolve(context.tokenUuid);
      const source = {actor, token: sourceToken?.actor?.uuid === actor.uuid ? sourceToken : null};
      const defender = {actor: target.actor, token: target};
      const recipients = rule.recipient === "both" ? [defender, source] : [rule.recipient === "source" ? source : defender];
      let ran = false;
      try {
        if (rule.behaviour === "note" && typeof rule.note === "string" && rule.note.trim()
          && !immune(defender.actor, target, context, flags) && claimTrigger(entry, target, event)) {
          notes.push({label: name, text: rule.note});
          ran = true;
        }
        if (rule.behaviour === "template" && !immune(defender.actor, target, context, flags) && claimTrigger(entry, source.actor, event)) {
          ran = await offerTemplate(message, target, source, name, rule.templateUuid, author);
        }
        if (effect && rule.behaviour === "macro" && !immune(defender.actor, target, context, flags) && claimTrigger(entry, target, event)) {
          const execution = {messageUuid: message.uuid, tokenUuid: target.uuid, effectUuid: effect.uuid, index, ...event};
          if (message.author.isSelf) ran = await runMacro(execution);
          else if (message.author.active) ran = await message.author.query(macroQuery, execution);
          else ui.notifications.warn(sbsI18n("swade-better-effects.UI.TheApplicationmacroneedstobe_8db8fc1412", {p0: (message.author.name)}));
        }
        const seen = new Set();
        for (const recipient of recipients) {
          if (!["request", "effect", "modifier"].includes(rule.behaviour) || !recipient.actor.isOwner || seen.has(recipient.actor.uuid)) continue;
          seen.add(recipient.actor.uuid);
          if (!claimTrigger(entry, recipient.token ?? recipient.actor, event)) continue;
          const blocked = (name, effectFlags, privateEffect) => {
            const match = immune(recipient.actor, recipient.token, context, effectFlags);
            if (match && ["effect", "modifier"].includes(rule.behaviour)) {
              blockedEffectNotice(recipient.actor, recipient.token, name, match, {privateEffect, whisper: audience(message, target, recipient)});
            }
            return !!match;
          };
          if (blocked(name, flags, hiddenFromPlayers(effect))) continue;
          if (rule.behaviour === "request" && ["character", "npc"].includes(recipient.actor.type)) {
            await postApplicationRequest(buildRollRequest({...rule, flags}), {...recipient, name,
              whisper: audience(message, target, recipient)});
            ran = true;
          } else if (rule.behaviour === "effect") {
            const reference = await resolveOutcomeEffect(rule.effectUuid);
            if (!reference?.source.testUserPermission(author, "LIMITED")) throw new Error(sbsI18n("swade-better-effects.UI.Thelinkedeffectisunavailable_93b251ef57"));
            const applicable = reference.effects.filter(source => !blocked(source.name,
              [...flags, ...documentFlags(source), ...source.statuses], hiddenFromPlayers(source)));
            if (!applicable.length) continue;
            const effects = await recipient.actor.createEmbeddedDocuments("ActiveEffect",
              applicable.map(effect => ({...effectApplicationData(effect, reference.source.uuid, sourceBinding(actor, sourceToken)), disabled: false})),
              {betterCombatSfx: sfx});
            ran ||= effects.length > 0;
          } else if (rule.behaviour === "modifier") {
            const power = await resolveApplicationItem(rule.modifierUuid, author);
            const powers = game.modules.get("swade-better-powers")?.api;
            const effects = await powers?.prepareCombatModifierEffects?.(power, rule.modifierKey, author) ?? [];
            const applicable = effects.filter(data => !blocked(data.name,
              [...flags, ...documentFlags(data), ...(data.statuses ?? [])], hiddenFromPlayers(data)));
            for (const data of applicable) {
              data.flags ??= {};
              data.flags[MODULE_ID] = {...data.flags[MODULE_ID], lingeringSource: sourceBinding(actor, sourceToken)};
            }
            if (applicable.length) {
              const applied = await recipient.actor.createEmbeddedDocuments("ActiveEffect", applicable,
                {betterCombatSfx: sfx});
              ran ||= applied.length > 0;
            }
          }
        }
      } catch (error) { log(error); }
      if (ran && effect && rule.removeOnUse) used.add(effect);
    }
    if (notes.length) {
      const escape = foundry.utils.escapeHTML;
      const content = `<section class="sbe-roll-notes"><strong>${escape(target.name)}</strong>${notes.map(({label, text}) =>
        `<div class="sbe-roll-note"><strong class="sbe-roll-note-label">${escape(label)}</strong><p class="sbe-roll-note-body">${escape(text).replace(/\r\n?|\n/g, `<br>`)}</p></div>`).join("")}</section>`;
      const whisper = audience(message, target);
      await CONFIG.ChatMessage.documentClass.create({content, speaker: {alias: sbsI18n("swade-better-effects.UI.Application_e7ad522ea3")}, whisper}, {messageMode: whisper.length ? "gm" : "public"});
    }
  }
  for (const effect of used) promptRemove(message, effect);
}

function successfulAttack(message, context, target) {
  const roll = damageRoll(message);
  if (criticalFailure(roll)) return false;
  const tools = toolsAttackHit?.(message, target);
  if (typeof tools === "boolean") return tools;
  const conditional = traitAdjustment(context, target).value - (context.traitApplied ?? 0);
  const called = message.flags?.["swade-better-called-shots"]?.shot ?? roll.options?.["swade-better-called-shots"];
  if (!called?.tokenUuid || called.tokenUuid === target.uuid) {
    const native = game.modules.get(COMBAT_ID)?.api?.attackOutcome?.(message, target, called ? 0 : conditional, called?.targetNumber);
    if (native) return native.hit;
  }
  const adjustment = conditional + (Number(message.flags?.["swade-tools"]?.gmmod) || 0);
  const tn = context.roll.includes("melee") ? target.actor.system.stats?.parry?.value ?? 4 : roll.targetNumber ?? 4;
  if (!Number.isFinite(roll.total)) return false;
  const pool = roll.terms[0];
  if (!roll.isValidTraitRoll || !pool?.results?.length) return roll.total + adjustment >= tn;
  const modifier = roll.total - pool.total + adjustment;
  return pool.results.some(result => result.active !== false && !result.discarded && result.result + modifier >= tn);
}

async function onAttack(message) {
  const gm = game.users.activeGM;
  const coordinator = gm && (!message.whisper.length || message.whisper.includes(gm.id)) ? gm : message.author;
  if (game.user.id !== coordinator?.id || !message.isContentVisible || !isTraitMessage(message)) return;
  const context = messageContext(message);
  if (!context.roll.includes("attack") || context.request || context.opposition) return;
  const {data, charged} = combatData(message);
  if (data?.reactionOnly) return;
  const rules = applicationRules(context, message.author, message).filter(({rule}) => ["attack", "attempt"].includes(rule.condition));
  if (!rules.length) return;
  const event = {id: data?.id ?? message.id, attempt: true, charged};
  const events = messageTargets(message, context).filter(target => target.actor)
    .map(target => ({...event, target, attack: successfulAttack(message, context, target)}));
  if (!events.length) {
    const target = resolve(context.tokenUuid);
    if (target?.actor?.uuid === context.actorUuid) events.push({...event, target, selfOnly: true});
  }
  await runApplications(message, context, events, rules);
}

async function onDamage({messageUuid, tokenUuid, shaken, wounds, inlineTargetUuid, templateDamageId}, {user}) {
  let message = resolve(messageUuid);
  if (inlineTargetUuid && inlineTargetUuid === tokenUuid && message) message = inlineDamageMessage(message, tokenUuid, templateDamageId);
  const target = resolve(tokenUuid);
  if (message?.documentName !== "ChatMessage" || target?.documentName !== "Token" || !owns(target.actor, user) || !isDamageMessage(message)) return;
  await applyDamageApplications(message, target, {shaken, wounds});
}

async function applyDamageApplications(message, target, {shaken, wounds}) {
  const context = messageContext(message);
  const rules = applicationRules(context, message.author, message);
  const event = {target, id: message.inlineDamageResultId ?? message.id, charged: combatData(message).charged,
    shaken: shaken === true && target.actor.statuses.has("shaken"),
    wounds: Number.isSafeInteger(wounds) && wounds > 0 && (target.actor.system.wounds.value >= wounds || target.actor.statuses.has("incapacitated")) ? wounds : 0};
  await runApplications(message, context, [event], rules);
}

export async function runDefensiveApplications(message, token, attacker, entries, incoming, id) {
  if (!game.user.isGM || !token?.actor || !attacker?.actor) return;
  const actor = token.actor;
  const author = game.users.find(user => !user.isGM && owns(actor, user)) ?? game.user;
  const context = {...messageContext(message), actorUuid: actor.uuid, tokenUuid: token.uuid};
  for (const {item, charged, profile} of entries) {
    const rules = Array.from(item.effects).flatMap(effect => effectRules(effect))
      .filter(({rule}) => rule.condition === incoming && rule.behaviour !== "macro")
      .map(entry => ({...entry, actor, item}));
    if (profile) rules.push(...profileRules(actor, [profile]));
    await runApplications(message, context, [{target: attacker, incoming, charged, id: id + ":" + item.uuid}], rules, author);
  }
}

export async function damageApplied(message, token, {shaken, wounds}, {automatic = false} = {}) {
  if (!shaken && !wounds) return;
  if (automatic) {
    if (game.user.isGM && token?.actor?.isOwner) await applyDamageApplications(message, token, {shaken, wounds});
    return;
  }
  const gm = game.users.activeGM;
  const event = {messageUuid: message.uuid, tokenUuid: (token.document ?? token).uuid, shaken, wounds,
    inlineTargetUuid: message.inlineDamageTargetUuid, templateDamageId: message.templateDamageId};
  try {
    if (gm && !gm.isSelf) await gm.query(damageQuery, event);
    else await onDamage(event, {user: game.user});
  } catch (error) { log(error); }
}

export function registerApplications() {
  CONFIG.queries[damageQuery] = (data, context) => {
    if (game.user.isGM) return onDamage(data, context);
  };
  CONFIG.queries[removalQuery] = ({effectUuid}, {user}) => {
    if (user.isGM) return askRemove(resolve(effectUuid));
  };
  CONFIG.queries[macroQuery] = (data, {user}) => {
    if (user.isGM) return runMacro(data);
  };
  Hooks.on("createChatMessage", message => { void onAttack(message).catch(log); });
  Hooks.on("renderChatMessageHTML", renderTemplateOffer);
}
