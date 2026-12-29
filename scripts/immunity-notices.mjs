import {MODULE_ID} from "./constants.mjs";
import {hiddenFromPlayers} from "./visibility.mjs";
import {messageTargets} from "./chat-flags.mjs";
import {damageRulesForTarget} from "./damage-formulas.mjs";
import {collectEffectRules} from "./effects.mjs";
import {documentFlags, rollTarget} from "./flags.mjs";
import {excludedFlags} from "./default-flags.mjs";
import {isDamageMessage, isTraitMessage, messageContext} from "./roll-context.mjs";
import {matchingDamageRules, matchesFlag, normalizeFlags, testPredicate} from "./rules.mjs";
import {pendingOnset} from "./onset-data.mjs";
import {withSuppressionScope} from "./flag-changes.mjs";

// Only report flags from successful branches, including positive flags under
// double negation. A matching owner/target condition alone names no roll flags.
function matchedFlags(node, context, negated = false) {
  if (!node || testPredicate(node, context) === negated) return [];
  if (node.op === "not") return matchedFlags(node.child, context, !negated);
  if (node.op === "flag") {
    return !negated && node.source === "roll" ? context.roll.filter(flag => matchesFlag(node.flag, [flag])) : [];
  }
  return node.children.flatMap(child => matchedFlags(child, context, negated));
}

export function immunityMatch({context, defenderRules}, {requireFlag = false} = {}) {
  const rules = [...matchingDamageRules({context, defenderRules})].filter(rule => rule.selector === "immunity");
  const flags = normalizeFlags(rules.flatMap(rule => matchedFlags(rule.predicate, {...context, actor: rule.ownerFlags ?? []})));
  return rules.length && (!requireFlag || flags.length) ? flags : null;
}

const gmIds = () => game.users.filter(user => user.isGM).map(user => user.id);
const flagText = flags => flags.length ? ` (${flags.join(", ")})` : "";

function announce(lines, whisper = []) {
  if (!lines.length) return;
  ui.notifications.warn(lines.join(" "));
  const escape = foundry.utils.escapeHTML;
  const content = `<div class="sbe-immunity-notice">${lines.map(line => `<div>${escape(line)}</div>`).join("")}</div>`;
  void CONFIG.ChatMessage.documentClass.create({content, speaker: {alias: game.i18n.localize("SBE.Immunity")}, whisper},
    {notify: false}).catch(error => console.error(`${MODULE_ID} | Immunity notice`, error));
}

function noticeForRoll(message, _options, userId) {
  const damage = isDamageMessage(message);
  if ((!damage && !isTraitMessage(message)) || !message.isContentVisible) return;
  // The user who rolls usually posts the notice. For a blind player roll,
  // only a GM who can see that roll may post it.
  const author = game.users.get(userId);
  const shouldDelegate = message.blind && !author?.isGM;
  const publisher = shouldDelegate
    ? game.users.getDesignatedUser(user => user.active && user.isGM && message.whisper.includes(user.id))
    : author;
  if (game.user.id !== publisher?.id) return;

  const context = messageContext(message);
  const targets = messageTargets(message, context);
  if (!targets.length && context.opposition?.actorUuid && !context.opposition.tokenUuid) {
    const actor = foundry.utils.fromUuidSync(context.opposition.actorUuid);
    if (actor) targets.push({actor, name: actor.name});
  }
  const lines = [], hidden = [];
  for (const token of targets) {
    if (!token.actor || (token.hidden && !game.user.isGM)) continue;
    const flags = immunityMatch(damageRulesForTarget(context, token.actor, token), {requireFlag: !damage});
    if (!flags) continue;
    const line = game.i18n.format(damage ? "SBE.ImmuneToDamage" : "SBE.ImmuneToRoll", {name: token.name, flags: flagText(flags)});
    (token.hidden ? hidden : lines).push(line);
  }
  const audience = shouldDelegate ? message.whisper.filter(id => id !== author?.id) : [...message.whisper];
  announce(lines, audience);
  const privateRecipients = audience.length ? audience.filter(id => game.users.get(id)?.isGM) : gmIds();
  if (privateRecipients.length) announce(hidden, privateRecipients);
}

export function blockedEffectNotice(actor, token, name, flags, {privateEffect = false, whisper = []} = {}) {
  const tokens = token ? [token] : actor.getActiveTokens(false, true);
  const hidden = privateEffect || tokens.length && tokens.every(token => token.hidden);
  const line = game.i18n.format("SBE.BlockedEffect", {name: token?.name ?? actor.name, effect: name, flags: flagText(flags)});
  if (hidden && !game.user.isGM) {
    ui.notifications.warn(line);
    return;
  }
  announce([line], hidden ? gmIds() : whisper);
}

export function effectApplicationImmunity(actor, effect) {
  const defenses = [...actor.allApplicableEffects()].filter(defense => defense !== effect && !defense.disabled
    && (defense._source.system?.changes?.some(change => change.key === "sbe.immunity")
      || defense.flags[MODULE_ID]?.rules?.some?.(rule => rule.selector === "immunity")));
  if (!defenses.length) return;
  const excluded = new Set(excludedFlags(effect));
  const document = effect.documentName ? effect : {...effect, documentName: "ActiveEffect"};
  const roll = normalizeFlags([...documentFlags(document), ...(effect.statuses ?? [])]).filter(flag => !excluded.has(flag));
  if (!roll.length) return;
  const token = actor.token;
  const context = {hasRoll: true, roll};
  context.target = rollTarget(context, token, actor).flags;
  const defenderRules = withSuppressionScope(actor, () => collectEffectRules(defenses, context.target));
  const flags = immunityMatch({context, defenderRules}, {requireFlag: true});
  return flags || undefined;
}

export function blockImmuneEffect(actor, effect) {
  const flags = effectApplicationImmunity(actor, effect);
  if (!flags) return false;
  const token = actor.token;
  blockedEffectNotice(actor, token, effect.name, flags, {privateEffect: hiddenFromPlayers(effect)});
  return true;
}

function preventImmuneEffect(effect, options, userId) {
  if (game.user.id !== userId || options.revertingDamage || pendingOnset(effect)) return;
  const actor = effect.parent;
  if (actor?.documentName !== "Actor" || actor.pack || !blockImmuneEffect(actor, effect)) return;
  return false;
}

export function registerImmunityNotices() {
  Hooks.on("createChatMessage", noticeForRoll);
  Hooks.on("preCreateActiveEffect", (effect, _data, options, userId) => {
    if (!effect.disabled) return preventImmuneEffect(effect, options, userId);
  });
  Hooks.on("preUpdateActiveEffect", (effect, changes, options, userId) => {
    if (effect.disabled && changes.disabled === false) return preventImmuneEffect(effect, options, userId);
  });
}
