import {t as sbsI18n} from "./i18n.mjs";
import {MODULE_ID, TEMPLATE} from "./constants.mjs";
import {renderRollNotes} from "./roll-notes.mjs";
import {collectRules} from "./effects.mjs";
import {calculateWounds, matchingDamageRules, normalizeFlags, resolveDamage} from "./rules.mjs";
import {damageAP, damageIsHeavyWeapon, damageRoll, isDamageMessage, isTraitMessage, messageContext} from "./roll-context.mjs";
import {renderChatFlags} from "./chat-flags.mjs";
import {renderOpposedRoll} from "./opposed.mjs";
import {templateOppositionRequests} from "./template-opposition.mjs";
import {damageRulesForTarget} from "./damage-formulas.mjs";
import {damageApplied, hasDamageApplications} from "./applications.mjs";
import {inlineDamageMessage, lingeringDamageMessage, inlineDamageDefense, recordDamageResolution, damageResolution, resolutionKey, templateDamageRecords} from "./inline-damage.mjs";
import {applyDamageWounds, damageChange, damageState} from "./damage-state.mjs";
import {recordDamageHistory} from "./damage-history.mjs";
import {regenerationAfterDamage} from "./regeneration.mjs";

const openDamage = new Map();

export function refreshInlineDamageResolvers(message) {
  for (const app of openDamage.values()) {
    const source = app.sbeMessage;
    if (source?.uuid !== message.uuid || !source.inlineDamageTargetUuid || source.templateDamageId) continue;
    const token = foundry.utils.fromUuidSync(source.inlineDamageTargetUuid);
    if (message.getFlag(MODULE_ID, `inlineDamage.${token?.id}`)?.id !== source.inlineDamageResultId) void app.close();
  }
}

export function lingeringDamageRoll(message) {
  const data = message?.getFlag(MODULE_ID, "lingeringResult")?.damage;
  return data ? {roll: Roll.fromData(data.roll), context: data.context} : null;
}

function baseDamage(message) {
  const gmAdjustment = game.modules.get("swade-better-combat")?.api?.rollAdjustment?.(message)
    ?? (Number(message.flags?.["swade-tools"]?.gmmod) || 0);
  return damageRoll(message).total + gmAdjustment;
}

const tinyMelee = context => context.attacker?.includes("size-4") && context.roll?.includes("melee");

export function prepareDamage(actor, token, message, {damage, ap, toughness, armor, context = messageContext(message),
  heavyWeapon = damageIsHeavyWeapon(message), customFlags = []} = {}) {
  const rollFlags = (context.roll ?? []).filter(flag => flag !== "heavy-weapon");
  context = {...context, roll: normalizeFlags([...rollFlags, ...customFlags, ...(heavyWeapon ? ["heavy-weapon"] : [])])};
  const rules = damageRulesForTarget(context, actor, token);
  const defense = actor.type === "vehicle" ? actor.system.toughness : actor.system.stats.toughness;
  const location = inlineDamageDefense(actor, context);
  const powered = game.modules.get("swade-better-combat")?.api?.armorDefenseFor?.(message, token, context.calledShotId ?? context.hitLocation);
  const protection = {toughness: powered?.toughness ?? toughness ?? location?.toughness ?? (actor.type === "vehicle" ? defense.total : defense.value),
    armor: powered?.armor ?? armor ?? location?.armor ?? defense.armor,
    location: !!(powered && powered.location !== "torso" || location && context.hitLocation !== "torso" && armor == null && toughness == null)};
  Hooks.callAll("swadeBetterEffectsAdjustDefense", actor, token, protection);
  const resolved = resolveDamage({damage: damage ?? baseDamage(message), ap: ap ?? damageAP(message), toughness: protection.toughness,
    armor: protection.armor, skipUnrolled: true, ...rules});
  const tiny = tinyMelee(rules.context);
  if (tiny) resolved.damage = Math.min(resolved.damage, 1);
  const blocked = tiny && ((actor.system.stats?.scale ?? actor.system.scale ?? 0) >= -2 || resolved.toughness > 1);
  const immunity = resolved.immunity ? `Immune to this damage (${resolved.immunity}).`
    : blocked ? sbsI18n("swade-better-effects.UI.Tinymeleecannotharmthistarget_ad3f8371e9")
    : (powered?.heavyArmor ?? actor.hasHeavyArmor) && !heavyWeapon ? sbsI18n("swade-better-effects.UI.HeavyArmorrequiresaHeavyWeapon_b627a6dc09") : "";
  return {...resolved, flags: rules.context.roll, targetFlags: rules.context.target, heavyWeapon, immune: !!immunity, immunity};
}

async function commitDamage(app, actor, token, message, values) {
  if (!app.sbeDamageCommit) {
    const pending = [];
    Hooks.callAll("swadeBetterEffectsCommitDamage", {actor, token, message, values, waitFor: promise => pending.push(promise)});
    if (!pending.length) return;
    app.sbeCommittedValues = values;
    app.sbeDamageCommit = Promise.all(pending);
  }
  try { await app.sbeDamageCommit; }
  catch (error) {
    app.sbeDamageCommit = null;
    app.sbeCommittedValues = null;
    throw error;
  }
}

function resultFor(actor, values) {
  return calculateWounds({...values, shaken: actor.statuses.has("shaken"), hardy: actor.getFlag("swade", "hardy"), woundCap: game.settings.get("swade", "woundCap")});
}

async function ensureStatus(actor, id, active) {
  if (actor.statuses.has(id) === active) return;
  return actor.toggleActiveEffect(id, {active});
}

export function actorWithDefense(actor, values) {
  const toughness = {...actor.system.stats?.toughness, value: values.toughness, armor: values.armor};
  const system = new Proxy(actor.system, {get(target, key) {
    if (key === "stats") return {...target.stats, toughness};
    if (key === "toughness") return {...target.toughness, total: values.toughness, armor: values.armor};
    return Reflect.get(target, key);
  }});
  return new Proxy(actor, {get(target, key) {
    if (key === "system") return system;
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
}

export class ConditionalDamageApplicator extends foundry.applications.api.HandlebarsApplicationMixin(foundry.applications.api.ApplicationV2) {
  constructor({actor, token, message, key}) {
    super(); this.actor = actor; this.token = token; this.message = message; this.sbeKey = key;
    this.damage = baseDamage(message); this.ap = damageAP(message); this.bestSoak = 0; this.attemptedSoak = false;
    this.heavyWeapon = damageIsHeavyWeapon(message);
    this.customFlags = "";
  }
  static DEFAULT_OPTIONS = {tag: "form", classes: ["sbe-app"], position: {width: 390}, window: {get title() { return sbsI18n("swade-better-effects.UI.ResolveConditionalDamage_2dd5552948"); }},
    form: {handler: function () { return this.recalculate(); }, closeOnSubmit: false},
    actions: {recalculate: function () { return this.recalculate(); },
      take: async function () { await this.takeDamage(); }, freeSoak: async function () { await this.soak(false); },
      bennySoak: async function () { await this.soak(true); }, dismiss: async function () { await this.close(); }}};
  static PARTS = {form: {template: `${TEMPLATE}/damage-resolver.hbs`}};
  recalculate() {
    if (this.readInputs()) return this.render();
  }
  readInputs() {
    if (this.sbeCommittedValues || !this.element) return true;
    const fields = this.element.elements;
    const {damage, ap, heavyWeapon, customFlags} = fields;
    if (!damage.reportValidity() || !ap.reportValidity()) return false;
    if (damage.valueAsNumber !== this.damage || ap.valueAsNumber !== this.ap || heavyWeapon.checked !== this.heavyWeapon
      || normalizeFlags(customFlags.value).join(",") !== normalizeFlags(this.customFlags).join(",")) {
      this.bestSoak = 0;
      this.attemptedSoak = false;
    }
    Object.assign(this, {damage: damage.valueAsNumber, ap: ap.valueAsNumber, heavyWeapon: heavyWeapon.checked, customFlags: customFlags.value});
    return true;
  }
  evaluate() {
    const input = {damage: this.damage, ap: this.ap, heavyWeapon: this.heavyWeapon, customFlags: normalizeFlags(this.customFlags)};
    if (!this.sbeCommittedValues) Hooks.callAll("swadeBetterEffectsDamageValues", this.actor, this.token, this.message, input);
    this.values = this.sbeCommittedValues ?? input.values ?? prepareDamage(this.actor, this.token, this.message, input);
    this.result = resultFor(this.actor, this.values);
    this.remaining = Math.max(0, this.result.wounds - this.bestSoak);
  }
  async _prepareContext() {
    this.evaluate();
    const roll = damageRoll(this.message);
    const combat = game.modules.get("swade-better-combat")?.api;
    const breakdown = combat?.damageBreakdown?.(roll)?.outerHTML ?? await roll?.getTooltip?.();
    return {breakdown, breakdownOpen: this.element?.querySelector(".sbe-damage-breakdown")?.open,
      actor: this.actor, damage: this.damage, ap: this.ap, sbe: this.values, result: this.result, remaining: this.remaining,
      heavyWeapon: this.heavyWeapon, customFlags: this.customFlags, editDamageFlags: true,
      flagsOpen: this.element?.querySelector(".sbe-damage-flags")?.open,
      shaken: this.result.status !== "none" && (this.result.wounds === 0 || this.remaining > 0),
      canSoak: this.result.wounds > 0 && this.actor.type !== "vehicle", attemptedSoak: this.attemptedSoak, bestSoak: this.bestSoak,
      damageCommitted: !!this.sbeCommittedValues, canSpendBenny: this.actor.system.bennies?.value > 0};
  }
  async soak(spend) {
    if (!game.user.isGM || this.applying || this.actor.type === "vehicle" || !this.readInputs()) return;
    this.evaluate();
    if (!this.actor.isOwner || !this.result.wounds) return;
    if (spend && !(this.actor.system.bennies?.value > 0)) {
      return ui.notifications.warn(sbsI18n("swade-better-effects.UI.NoBenniesavailable_e7fdb2f94c"));
    }
    this.applying = true;
    try {
      await commitDamage(this, this.actor, this.token, this.message, this.values);
      if (spend) await this.actor.spendBenny();
      const mods = [{label: sbsI18n("swade-better-effects.UI.Soakmodifier_050a7ab5b3"), value: this.actor.system.attributes.vigor.soakBonus ?? 0}];
      if (game.settings.get("swade", "unarmoredHero") && this.actor.isUnarmored) mods.push({label: sbsI18n("swade-better-effects.UI.UnarmoredHero_54ec93cd7f"), value: 2});
      if (spend && this.attemptedSoak && this.actor.getFlag("swade", "elan")) mods.push({label: sbsI18n("swade-better-effects.UI.Elan_8f66a253c5"), value: 2});
      const roll = await this.actor.rollAttribute("vigor", {title: sbsI18n("swade-better-effects.UI.SoakRoll_bf2941268e"), flavour: sbsI18n("swade-better-effects.UI.SoakRoll_bf2941268e"), additionalMods: mods, isRerollable: false});
      if (!roll) return;
      this.attemptedSoak = true;
      if (!roll.isCritfail) this.bestSoak = Math.max(this.bestSoak, Math.max(0, Math.floor(roll.total / 4)));
      this.sbeOutcome = "soaked";
      await recordDamageResolution(this.message, this.token, "soaked", false);
      if (this.rendered) this.render();
    } finally {
      this.applying = false;
    }
  }
  async takeDamage({automatic = false, onApplied, report = true} = {}) {
    if (!game.user.isGM || this.applying || !this.actor.isOwner || !this.readInputs()) return;
    if (this.message.lingeringDamage) {
      const source = game.messages.get(this.message.id);
      if (!source || !lingeringDamageMessage(source, this.token)) return;
    }
    this.evaluate(); this.applying = true;
    try {
      const remaining = this.remaining, result = {...this.result};
      const wasShaken = this.actor.statuses.has("shaken");
      const context = {damage: {total: this.values.damage, ap: this.values.ap}, status: result.status,
        wounds: {applied: result.wounds, taken: remaining, soaked: this.bestSoak}, isHeavyWeapon: this.values.heavyWeapon,
        flags: this.values.flags, tokenUuid: this.token.uuid,
        doubleShaken: result.wounds === 1 && this.values.damage < this.values.effectiveToughness + 4 && wasShaken};
      const combat = game.modules.get("swade-better-combat")?.api;
      // Targeted Damage vetoes the native system flow so it can resolve damage
      // itself. This dialog has already taken over that flow.
      const allowed = combat?.canApplyDamage?.(this.actor, context, remaining, result.status)
        ?? (game.modules.get("swade-targeted-damage")?.active
          || Hooks.call("swadePreCalcWounds", this.actor, context, remaining, result.status) !== false);
      if (allowed === false) return;
      await commitDamage(this, this.actor, this.token, this.message, this.values);
      const before = damageState(this.actor);
      const damageApplicationId = remaining ? foundry.utils.randomID() : undefined;
      const injuries = remaining ? await applyDamageWounds(this.actor, this.token, remaining, {gritty: !context.doubleShaken,
        location: this.message.flags?.["swade-better-called-shots"]?.shot?.id, source: this.message.speaker, message: this.message,
        automatic, damageApplicationId, appliedDamage: this.values.damage, damageFlags: this.values.flags,
        damageTargetFlags: this.values.targetFlags}) : {};
      const fullySoaked = this.attemptedSoak && this.bestSoak >= result.wounds && result.wounds > 0;
      context.shakenAfterDamage = !fullySoaked && result.status !== "none";
      try {
        if (fullySoaked || result.status !== "none") {
          const shaken = !fullySoaked;
          await ensureStatus(this.actor, "shaken", shaken);
          if (onApplied && this.actor.statuses.has("shaken") !== shaken)
            throw new Error(`Foundry could not update Shaken for ${this.token.name ?? this.actor.name}.`);
        }
      } catch (error) {
        if (!onApplied || !remaining) throw error;
        ui.notifications.error(error.message, {console: true});
      }
      const applied = {shaken: !wasShaken && this.actor.statuses.has("shaken"), wounds: remaining, ...injuries};
      context.shakenByDamage = applied.shaken;
      await regenerationAfterDamage(this.actor, context)?.catch(error => console.error(`${MODULE_ID} | Regeneration`, error));
      const undo = fullySoaked ? undefined : damageChange(this.actor, before, damageApplicationId);
      await recordDamageHistory(this.message, this.token, resolutionKey(this.message, this.token), this.values.targetFlags, undo)
        .catch(error => {
          console.error(`${MODULE_ID} | Damage history`, error);
          ui.notifications.warn(sbsI18n("SBE.DamageHistoryUnavailable"));
        });
      this.sbeOutcome = fullySoaked ? "soaked" : undo ? "damaged" : "none";
      const resolution = {...applied, damage: this.values.damage, state: this.sbeOutcome, undo,
        ...(automatic && this.sbeOutcome === "none" && this.values.immunity && {reason: this.values.immunity})};
      if (!automatic) await recordDamageResolution(this.message, this.token, this.sbeOutcome, true, undo);
      onApplied?.(resolution);
      await combat?.spendArmorForDamage?.(this.message, this.token, {wounds: remaining,
        shaken: !wasShaken && this.actor.statuses.has("shaken"), id: resolutionKey(this.message, this.token)});
      if (!game.modules.get("swade-better-combat")?.api && remaining && this.actor.isWildcard && game.settings.get("swade", "grittyDamage") && !context.doubleShaken) {
        const uuid = game.settings.get("swade", "injuryTable");
        if (uuid) await (await foundry.utils.fromUuid(uuid))?.draw();
      }
      Hooks.callAll("swadeTakeDamage", this.actor, context, this.message);
      if (!combat && report) {
        const summary = await foundry.applications.handlebars.renderTemplate(`${TEMPLATE}/damage-result.hbs`, {name: this.actor.name, remaining, fullySoaked, shaken: !fullySoaked && result.status !== "none", sbe: this.values});
        await CONFIG.ChatMessage.documentClass.create({speaker: CONFIG.ChatMessage.documentClass.getSpeaker({actor: this.actor}), content: summary}, {messageMode: game.settings.get("core", "messageMode")});
      }
      if (!automatic) {
        await this.close();
      }
      await combat?.stunAfterDamage?.(this.message, this.token, {...applied, id: resolutionKey(this.message, this.token)});
      await combat?.poweredAfterDamage?.(this.message, this.token, {...applied, id: resolutionKey(this.message, this.token)});
      if (this.sbeApplications) await damageApplied(this.message, this.token, applied, {automatic});
      return resolution;
    } finally { this.applying = false; }
  }
  async _onClose(options) {
    openDamage.delete(this.sbeKey);
    if (!this.applying && this.sbeOutcome) await recordDamageResolution(this.message, this.token, this.sbeOutcome, false);
    await super._onClose(options);
  }
}

export async function applyAutomaticDamage(message, token, {onApplied, report} = {}) {
  if (!game.user.isGM || !token?.actor?.isOwner) return false;
  const app = new ConditionalDamageApplicator({actor: token.actor, token, message, key: resolutionKey(message, token)});
  app.sbeApplications = hasDamageApplications(message);
  return app.takeDamage({automatic: true, onApplied, report});
}

export async function openDamageRequest({messageUuid, tokenUuid, rollData, inlineTargetUuid, templateDamageId}, {user = game.user} = {}) {
  if (!game.user.isGM || !user.isGM) throw new Error("Only a GM can resolve damage.");
  let [message, token] = await Promise.all([foundry.utils.fromUuid(messageUuid).catch(() => null), foundry.utils.fromUuid(tokenUuid)]);
  if ((inlineTargetUuid || templateDamageId) && inlineTargetUuid !== tokenUuid) throw new Error(sbsI18n("swade-better-effects.UI.Thistokenisnotthetarget_fda03ce96e"));
  if (inlineTargetUuid && message?.isContentVisible !== false && message?.visible) message = inlineDamageMessage(message, tokenUuid, templateDamageId);
  const visible = message?.visible && message.isContentVisible !== false;
  if (visible && !inlineTargetUuid && message.getFlag(MODULE_ID, "lingeringResult")?.damage) {
    message = lingeringDamageMessage(message, token);
    if (!message) throw new Error(sbsI18n("swade-better-effects.UI.Thistokenisnotthetarget_fda03ce96e"));
  }
  // Inline results can be supplied without a separate damage message.
  if ((!message?.visible || message.isContentVisible === false) && rollData && Number.isFinite(rollData.total) && Number.isFinite(rollData.ap)) {
    const context = structuredClone(rollData.context);
    message = {id: messageUuid.split(".").at(-1), uuid: messageUuid, visible: true,
      damageResolutionKey: rollData.resolutionKey, inlineDamageResultId: rollData.resultId, inlineDamageTargetUuid: inlineTargetUuid, templateDamageId,
      significantRoll: {total: rollData.total, ap: rollData.ap,
      isHeavyWeapon: !!rollData.isHeavyWeapon, options: {rollType: "damage"}}, getFlag: (scope, key) => scope === MODULE_ID && key === "context" ? context
          : scope === "swade-better-called-shots" && key === "shot" ? rollData.calledShot : undefined};
  }
  const actor = token?.actor;
  if (!actor?.isOwner || !message?.visible || message.isContentVisible === false || !isDamageMessage(message)) throw new Error(sbsI18n("swade-better-effects.UI.Thisdamagerequestisnotaccessible_c5ed32de59"));
  await game.modules.get("swade-better-combat")?.api?.waitForHitArmor?.(message);
  if (damageResolution(message, token)?.final) return {opened: false};
  const vehicleDamage = game.modules.get("swade-better-vehicles")?.api?.takeDamage;
  if (actor.type === "vehicle" && vehicleDamage) {
    const result = await vehicleDamage(actor, {message, total: baseDamage(message), ap: damageAP(message), heavyWeapon: damageIsHeavyWeapon(message)}, token);
    if (result) {
      await recordDamageResolution(message, token, result.hit ? "damaged" : "none");
      const applied = {wounds: result.wounds, shaken: false};
      await game.modules.get("swade-better-combat")?.api?.poweredAfterDamage?.(message, token, {...applied, id: resolutionKey(message, token)});
      if (rollData?.applications ?? hasDamageApplications(message)) await damageApplied(message, token, applied);
    }
    return {opened: !!result};
  }
  const key = templateDamageId ? `${messageUuid}:${tokenUuid}:${templateDamageId}` : `${messageUuid}:${tokenUuid}`;
  const existing = openDamage.get(key);
  if (existing) {
    if (inlineTargetUuid && existing.sbeMessage?.inlineDamageResultId !== message.inlineDamageResultId) await existing.close();
    else { existing.bringToFront(); return {opened: true}; }
  }
  const app = new ConditionalDamageApplicator({actor, token, message, key});
  app.sbeMessage = message; app.sbeKey = key;
  app.sbeApplications = rollData?.applications ?? hasDamageApplications(message);
  openDamage.set(key, app);
  try { await app.render({force: true}); } catch (error) { openDamage.delete(key); throw error; }
  return {opened: true};
}

export async function resolveMessageDamage(message, {tokens: chosenTokens} = {}) {
  const shot = message.flags?.["swade-better-called-shots"]?.shot ?? message.significantRoll?.options?.["swade-better-called-shots"];
  if (shot?.kind === "item") return;
  if (!game.user.isGM) return ui.notifications.warn("Only a GM can resolve damage.");
  const combat = game.modules.get("swade-better-combat")?.api;
  const context = messageContext(message);
  const tokens = chosenTokens ?? (context.lingeringDamage ? (context.targetUuids ?? []).map(uuid => foundry.utils.fromUuidSync(uuid)).filter(Boolean)
    : combat?.damageTargets?.(message) ?? canvas.tokens?.controlled ?? []);
  if (!tokens.length) return ui.notifications.warn(combat ? sbsI18n("swade-better-effects.UI.Targetatleastonetokenfirst_b3378c80ec") : sbsI18n("swade-better-effects.UI.Selectatleastonetokenfirst_4050501bd5"));
  const rollData = {total: baseDamage(message), ap: damageAP(message), isHeavyWeapon: !!damageIsHeavyWeapon(message),
    context: structuredClone(context), applications: hasDamageApplications(message, context),
    calledShot: message.flags?.["swade-better-called-shots"]?.shot};
  for (const token of tokens) {
    const actor = token.actor;
    if (!actor) continue;
    const request = {messageUuid: message.uuid, tokenUuid: (token.document ?? token).uuid, inlineTargetUuid: message.inlineDamageTargetUuid,
      templateDamageId: message.templateDamageId,
      rollData: {...rollData, resultId: message.inlineDamageResultId, resolutionKey: resolutionKey(message, token.document ?? token)}};
    await openDamageRequest(request);
  }
}

export function renderDamageMessage(message, html) {
  const saved = message.getFlag(MODULE_ID, "context");
  const savedNotes = Array.isArray(saved?.notes);
  if (savedNotes) renderRollNotes(message, html, saved).catch(error => console.error(`${MODULE_ID} | Roll notes`, error));
  const damage = isDamageMessage(message);
  if (message.isContentVisible === false) return;
  if (!damage && !isTraitMessage(message)) {
    if (saved?.rollType === "other" && saved.roll?.length && !html.querySelector(".sbe-chat-roll-flags")) {
      renderChatFlags(message, html, messageContext(message));
    }
    if (templateDamageRecords(message).length || templateOppositionRequests(message).length) renderOpposedRoll(message, html, messageContext(message));
    return;
  }
  if (html.dataset.sbeDamageBound) return;
  html.dataset.sbeDamageBound = "true";
  const view = {damageCard: damage};
  const context = messageContext(message, view);
  renderOpposedRoll(message, html, context, view);
  renderChatFlags(message, html, context, view.targets);
  if (!savedNotes) renderRollNotes(message, html, context).catch(error => console.error(`${MODULE_ID} | Roll notes`, error));
  if (!damage || game.modules.get("swade-better-combat")?.active) return;
  html.addEventListener("click", event => {
    if (!event.target.closest("button.calculate-wounds")) return;
    const tokens = canvas.tokens?.controlled ?? [];
    if (!context.lingeringDamage && !tinyMelee(context) && !context.attackerRules?.length && !hasDamageApplications(message, context)
      && !tokens.some(t => t.actor && (collectRules(t.actor).length
        || requiresResolver(t.actor, t.document ?? t)
        || [...matchingDamageRules(damageRulesForTarget(context, t.actor, t.document ?? t))].some(rule => rule.resolutionOnly)))) return;
    event.preventDefault(); event.stopImmediatePropagation();
    resolveMessageDamage(message).catch(error => ui.notifications.error(error.message, {console: true}));
  }, {capture: true});
}

function requiresResolver(actor, token) {
  const options = {required: false};
  Hooks.callAll("swadeBetterEffectsRequiresDamageResolver", actor, token, options);
  return options.required;
}
