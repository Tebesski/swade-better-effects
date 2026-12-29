import {MODULE_ID, REGENERATION_KEY, REGENERATION_SUPPRESSED} from "./constants.mjs";
import {applyDamageWounds} from "./damage-state.mjs";
import {effectConditions, wrapMethod} from "./effects.mjs";
import {withSuppressionScope} from "./flag-changes.mjs";
import {regenerationConfig, regenerationText as text} from "./regeneration-config.mjs";
import {setRollContext} from "./roll-context.mjs";
import {criticalFailure} from "./roll-outcomes.mjs";
import {flagMatcher, normalizeFlags} from "./rules.mjs";

const incapacitated = "incapacitated";
const combatModule = "swade-better-combat";
const pending = new Map();
const handledDamage = new WeakSet();
const report = error => console.error(`${MODULE_ID} | Regeneration`, error);

function rulesFor(actor) {
  return withSuppressionScope(actor, () => {
    const rules = [];
    for (const effect of actor.allApplicableEffects()) {
      const changes = effect._source.system.changes;
      if (!changes.some(change => change.key === REGENERATION_KEY) || !effect.active) continue;
      const conditions = effectConditions(effect);
      for (const [index, change] of changes.entries()) {
        if (change.key !== REGENERATION_KEY || conditions[index] === null || !change.value || typeof change.value !== "object") continue;
        rules.push({...regenerationConfig(change.value), label: conditions[index]?.customName || text("Name")});
      }
    }
    return rules;
  });
}

export {rulesFor as regenerationRules};

export function regenerationRule(rules, {wounds, shaken, incapacitated: down}) {
  let best;
  for (const rule of rules) {
    if (down ? !rule.whileIncapacitated : !(wounds > 0 || shaken && rule.removeShaken)) continue;
    if (!best || rule.modifier > best.modifier
      || rule.modifier === best.modifier && rule.removeShaken && !best.removeShaken) best = rule;
  }
  return best;
}

function durationSeconds({duration, unit}) {
  const calendar = globalThis.game?.time?.calendar;
  if (unit === "rounds") return duration * (globalThis.CONFIG?.time?.roundTime || 6);
  return calendar?.componentsToTime({[unit.slice(0, -1)]: duration}) ?? duration * (unit === "minutes" ? 60 : 3600);
}

export function matchingSuppression(rules, context) {
  if (!(context.wounds?.taken > 0 || context.shakenAfterDamage === true)) return;
  const flags = normalizeFlags(context.flags);
  if (!flags.length) return;
  let longest;
  for (const rule of rules) {
    if (!rule.flags.some(pattern => flags.some(flagMatcher(pattern)))) continue;
    if (!longest || durationSeconds(rule) > durationSeconds(longest)) longest = rule;
  }
  return longest;
}

const suppressionMarker = effect => effect.flags?.[MODULE_ID]?.[REGENERATION_SUPPRESSED] === true;
const activeSuppression = effect => suppressionMarker(effect) && effect.active && (effect.updateDuration().remaining ?? Infinity) > 0;
const isPermanent = effect => !Number.isFinite(effect._source.duration.value);
const actorSuppression = actor => actor.effects.find(activeSuppression);
const isDown = actor => actor.statuses.has(incapacitated);
const isFatal = actor => actor.statuses.has(CONFIG.specialStatusEffects.DEFEATED)
  && actor.effects.some(effect => effect.active && effect.flags?.[combatModule]?.fatal);

export function regenerationStatus(actor) {
  const suppression = actorSuppression(actor);
  const remaining = suppression ? suppression.duration.secondsRemaining ?? Infinity : 0;
  return {down: isDown(actor), fatal: isFatal(actor),
    suppression: Math.min(101, Math.ceil(remaining / (globalThis.CONFIG?.time?.roundTime || 6)))};
}

function encounter(actor, tokenUuid) {
  const includes = combat => combat?.active && combat.started && combat.combatants.some(entry => tokenUuid
    ? entry.token?.uuid === tokenUuid : entry.actor?.uuid === actor.uuid);
  const current = game.combat;
  return includes(current) ? current : game.combats?.find(combat => combat !== current && includes(combat));
}

function suppressionStart(combat, actor, tokenUuid) {
  const start = CONFIG.ActiveEffect.documentClass.getEffectStart(combat);
  if (!combat) return start;
  const entry = combat.combatants.find(combatant => tokenUuid
    ? combatant.token?.uuid === tokenUuid : combatant.actor?.uuid === actor.uuid);
  return {...start, combatant: entry?.id ?? start.combatant, initiative: entry?.initiative ?? start.initiative};
}

function enqueue(actor, work) {
  const key = actor.uuid;
  const task = (pending.get(key) ?? Promise.resolve()).catch(report).then(work);
  pending.set(key, task);
  return task.finally(() => { if (pending.get(key) === task) pending.delete(key); });
}

async function makeSuppressionPermanent(actor, effects = actor.effects.filter(activeSuppression)) {
  if (!isDown(actor)) return;
  const updates = effects.filter(effect => !isPermanent(effect))
    .map(effect => ({_id: effect.id, "duration.value": null, "duration.expiry": null, "duration.expired": false}));
  if (updates.length) await actor.updateEmbeddedDocuments("ActiveEffect", updates);
}

export function regenerationAfterDamage(actor, context) {
  if (actor.type !== "npc") return;
  handledDamage.add(context);
  const combat = encounter(actor, context.tokenUuid);
  if (!combat) return;
  const landed = context.wounds?.taken > 0 || context.shakenAfterDamage === true;
  if (!landed && !pending.has(actor.uuid)) return;
  return enqueue(actor, async () => {
    const active = actor.effects.filter(activeSuppression);
    await makeSuppressionPermanent(actor, active);
    if (!landed || active.some(effect => isPermanent(actor.effects.get(effect.id) ?? effect)) || !context.flags?.length) return;
    const matched = matchingSuppression(rulesFor(actor), context);
    if (!matched) return;
    const permanent = isDown(actor);
    const duration = {value: permanent ? null : matched.duration, units: matched.unit,
      expiry: !permanent && matched.unit === "rounds" ? "roundStart" : null, expired: false};
    const start = suppressionStart(combat, actor, context.tokenUuid);
    const current = active[0];
    if (current) {
      const seconds = durationSeconds(matched);
      if (!active.some(effect => (effect.duration.secondsRemaining ?? Infinity) >= seconds)) await current.update({duration, start});
      return;
    }
    await actor.createEmbeddedDocuments("ActiveEffect", [{
      name: text("Suppressed"), type: "base", img: "icons/svg/downgrade.svg", showIcon: 2, transfer: false, duration, start,
      system: {changes: [], removeEffect: true}, flags: {[MODULE_ID]: {[REGENERATION_SUPPRESSED]: true}}
    }]);
  });
}

export function regenerationOutcome(roll) {
  if (criticalFailure(roll)) return {healed: 0, added: 1};
  return {healed: Math.min(2, Math.max(0, roll.successes)), added: 0};
}

async function rollVigor(actor, token, rule) {
  const options = {suppressChat: true, isRerollable: false, effectFlags: ["regeneration", "natural-healing"],
    sbeRegeneration: {tokenUuid: token?.uuid},
    additionalMods: rule.modifier ? [{label: rule.label, value: rule.modifier}] : []};
  let roll = await actor.rollAttribute("vigor", options);
  if (!roll) return null;
  // SWADE's suppressChat path leaves out the first binary operator.
  const [pool, first, ...rest] = roll.terms;
  const {OperatorTerm, NumericTerm} = foundry.dice.terms;
  if (first && !(first instanceof OperatorTerm)) {
    const context = roll.options?.[MODULE_ID] ?? pool?.options?.[MODULE_ID];
    const negative = first instanceof NumericTerm && first.number < 0;
    const modifier = negative ? new NumericTerm({number: -first.number, options: first.options}) : first;
    roll = roll.constructor.fromTerms([pool, new OperatorTerm({operator: negative ? "-" : "+"}), modifier, ...rest], roll.options);
    if (context) setRollContext(roll, context);
  }
  roll.targetNumber = 4;
  roll.setRerollable(false);
  await roll.evaluate();
  await roll.toMessage({speaker: ChatMessage.getSpeaker({actor, token}), flavor: text("Name")},
    {messageMode: token?.hidden ? "gmroll" : game.settings.get("core", "messageMode")});
  return roll;
}

async function recoverIncapacitation(actor, combat) {
  await actor.toggleActiveEffect(incapacitated, {active: false});
  if (isDown(actor)) return;
  const integration = game.modules.get(combatModule)?.api;
  if (integration?.waitForDamageRecovery) await integration.waitForDamageRecovery(actor);
  else {
    const defeated = CONFIG.specialStatusEffects.DEFEATED;
    if (actor.statuses.has(defeated)) await actor.toggleActiveEffect(defeated, {active: false});
    const updates = combat.combatants.filter(entry => entry.defeated && entry.actor?.uuid === actor.uuid)
      .map(entry => ({_id: entry.id, defeated: false}));
    if (updates.length) await combat.updateEmbeddedDocuments("Combatant", updates);
  }
}

async function regenerate(combat, combatant, actor, round) {
  const task = pending.get(actor.uuid);
  if (task) await task;
  if (!combat.active || combat.round !== round || isFatal(actor) || actorSuppression(actor)) return;
  const rule = regenerationRule(rulesFor(actor), {wounds: actor.system.wounds.value,
    shaken: actor.statuses.has("shaken"), incapacitated: isDown(actor)});
  if (!rule) return;
  const token = combatant.token;
  const roll = await rollVigor(actor, token, rule);
  const latest = pending.get(actor.uuid);
  if (latest) await latest;
  if (!roll || combat.round !== round || isFatal(actor) || actorSuppression(actor)) return;
  const {healed, added} = regenerationOutcome(roll);
  const {value: wounds, max} = actor.system.wounds;
  if (added && (!isDown(actor) || wounds < max)) await applyDamageWounds(actor, token, added, {gritty: false});
  if (!healed) return;
  if (wounds > 0) await actor.update({"system.wounds.value": Math.max(0, wounds - healed)});
  if (rule.removeShaken && actor.statuses.has("shaken")) await actor.toggleActiveEffect("shaken", {active: false});
  if (rule.whileIncapacitated && isDown(actor)) await recoverIncapacitation(actor, combat);
}

export function registerRegeneration() {
  const rounds = new WeakMap();
  wrapMethod(CONFIG.Combat.documentClass.prototype, "_onStartRound", async function (original, context) {
    await original(context);
    const {round, skipped} = context;
    if (!this.active || skipped || round <= (rounds.get(this) ?? 0)) return;
    rounds.set(this, round);
    const seen = new Set();
    for (const combatant of this.combatants) {
      const actor = combatant.actor;
      if (actor?.type !== "npc" || seen.has(actor.uuid)
        || !(actor.system.wounds.value > 0 || actor.statuses.has("shaken") || isDown(actor))) continue;
      seen.add(actor.uuid);
      await regenerate(this, combatant, actor, round).catch(report);
    }
  });
  Hooks.on("swadeBetterEffectsRequiresDamageResolver", (actor, token, options) => {
    if (!options.required && actor.type === "npc" && encounter(actor, token.uuid) && rulesFor(actor).some(rule => rule.flags.length)) {
      options.required = true;
    }
  });
  Hooks.on("swadeTakeDamage", (actor, context) => {
    if (!handledDamage.has(context)) regenerationAfterDamage(actor, context)?.catch(report);
  });
  Hooks.on("preCreateActiveEffect", (effect, _data, options) => {
    const actor = effect.parent;
    if (options.revertingDamage || actor?.type !== "npc" || !suppressionMarker(effect)) return;
    const combat = encounter(actor);
    if (combat && (options.sbeApplyOnset || !effect._source.start?.combat)) effect.updateSource({start: suppressionStart(combat, actor)});
    if (isDown(actor)) effect.updateSource({"duration.value": null, "duration.expiry": null, "duration.expired": false});
  });
  const onStatus = (effect, options, userId) => {
    if (options.revertingDamage || (game.users.activeGM?.id ?? userId) !== game.user.id) return;
    const actor = effect.parent;
    if (actor?.type !== "npc" || !(suppressionMarker(effect) || effect.statuses.has(incapacitated))
      || !isDown(actor) || !actorSuppression(actor)) return;
    void enqueue(actor, () => makeSuppressionPermanent(actor)).catch(report);
  };
  Hooks.on("createActiveEffect", onStatus);
  Hooks.on("updateActiveEffect", (effect, changes, options, userId) => {
    if (Object.hasOwn(changes, "disabled") || Object.hasOwn(changes, "statuses")) onStatus(effect, options, userId);
  });
}
