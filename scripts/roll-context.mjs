import {t as sbsI18n} from "./i18n.mjs";
import {MODULE_ID} from "./constants.mjs";
import {collectRollEffects, collectRollNotes, collectRules, wrapMethod} from "./effects.mjs";
import {documentFlags, rememberFlags, rollTarget} from "./flags.mjs";
import {normalizeFlags, resolveTrait} from "./rules.mjs";
import {excludedFlags, hudActionFlag, rollCategoryFlags} from "./default-flags.mjs";
import {withOpposition} from "./opposed-context.mjs";
import {messageCalledShot, messageTargets} from "./chat-flags.mjs";
import {resolveRollNotes} from "./note-rules.mjs";
import {cleanRollNote} from "./roll-notes.mjs";
import {messageCriticalFailure, withRollOutcome, withoutRollOutcome} from "./roll-outcomes.mjs";
import {attackRollResults} from "./inline-damage.mjs";
import {applyDamageFormula, sharedDamageRules, snapshotDamageFormulas} from "./damage-formulas.mjs";
import {inlineDamageModifiers} from "./inline-damage-data.mjs";
import {ATTACK_RANGE_FLAGS, attackRanges, rollFlagsAtTarget} from "./attack-range.mjs";
import {firingAction} from "./attack-penalties.mjs";
import {actionNameFlag, withCalledShotFlags, withGrantedRollFlags, withModifierFlags} from "./roll-flags.mjs";
import {damageTypeFlag, inferredDamageFlags} from "./damage-types.mjs";
import {applyArcaneProtectionToTrait, applyArcaneResistanceToTrait, deferArcaneResistance, snapshotArcaneProtection} from "./arcane-resistance.mjs";

function actorToken(actor) {
  if (actor?.token) return actor.token;
  const tokens = actor?.getActiveTokens?.(false, true);
  return tokens?.find(token => token.object?.controlled) ?? tokens?.[0];
}

export function makeContext(actor, item, flags = [], options = {}) {
  const token = options.token?.document ?? options.token ?? actorToken(actor);
  const attackerFlags = normalizeFlags([...documentFlags(actor, token), ...documentFlags(token)]);
  const itemFlags = documentFlags(item, undefined, options);
  const actionFlags = normalizeFlags(flags);
  const excludedDamageTypes = normalizeFlags(options.excludedDamageTypes).filter(damageTypeFlag);
  const excludedTypes = normalizeFlags([...excludedFlags(item).filter(damageTypeFlag), ...excludedDamageTypes]);
  const {rules: attackerRules, notes: attackerNotes, levelFlags} = collectRollEffects(actor, item, attackerFlags);
  const context = {version: 2, hasRoll: true, actionFlags, excludedRollFlags: excludedTypes,
    ...(excludedDamageTypes.length && {excludedDamageTypes}),
    roll: normalizeFlags([...actionFlags, ...itemFlags, ...levelFlags, actionNameFlag(item, options), ...rollCategoryFlags(item, {...options, actionFlags})]).filter(flag => !excludedTypes.includes(flag)), attacker: attackerFlags, item: itemFlags,
    attribute: options.attribute ?? options.skill?.system?.attribute, rollType: options.kind ?? "damage",
    skill: options.skill ? {id: options.skill.id ?? null, name: options.skill.name ?? String(options.skill), modifier: Number(options.skill.system?.die?.modifier ?? 0)} : null,
    attributeModifier: Number(actor?.system.attributes?.[options.attribute]?.die?.modifier ?? 0),
    actorUuid: actor?.uuid ?? null, tokenUuid: token?.uuid ?? null, sourceDisposition: token?.disposition, itemUuid: item?.uuid ?? null,
    targetUuids: [...(game.user.targets ?? [])].map(target => target.document.uuid),
    attackerRules, attackerNotes};
  if (options.kind === "trait" && options.rangeAttack !== false && (firingAction(item, options) || options.recoil)) {
    context.roll = normalizeFlags([...context.roll, "recoil"]);
  }
  const ranges = attackRanges(actor, item, {...options, token});
  if (ranges) {
    context.attackRanges = ranges;
    context.roll = normalizeFlags([...context.roll.filter(flag => !ATTACK_RANGE_FLAGS.includes(flag)), ranges[0].flag]);
  }
  Hooks.callAll("swadeBetterEffectsRollContext", context, actor, item);
  return withGrantedRollFlags(context);
}

export function snapshotRollNotes(context, message) {
  if (Array.isArray(context.notes)) return context;
  const tokens = context.opposition ? (context.opposition.tokenUuid ? [foundry.utils.fromUuidSync(context.opposition.tokenUuid)].filter(Boolean) : [])
    : messageTargets(message, context);
  const targets = tokens.map(token => {
    let flags;
    const getFlags = () => flags ??= rollTarget(context, token).flags;
    const notes = collectRollNotes(token.actor, undefined, getFlags);
    return {uuid: token.uuid, name: token.name, flags: notes.length || context.attackerNotes?.length ? getFlags() : [], notes};
  });
  context.notes = resolveRollNotes({context, attackerNotes: context.attackerNotes, targets})
    .map(note => ({...note, html: cleanRollNote(note.html, {publicContent: true})}));
  const description = context.request?.description;
  if (typeof description === "string" && description.trim()) {
    context.notes.unshift({label: sbsI18n("swade-better-effects.UI.Description_526e0087cc"), html: foundry.utils.escapeHTML(description).replace(/\r\n?|\n/g, `<br>`)});
  }
  delete context.attackerNotes;
  return context;
}

const nativeDamage = new WeakMap();
const inlineDamageTerms = new WeakMap();
const traitTrappings = new WeakMap();

export function refreshPowerTrappings(roll, modifiers, trappings) {
  return traitTrappings.get(roll)?.(modifiers, trappings);
}

export function tagRoll(roll, flags, {actor, item, token, targetUuids, deferDamage = false, inlineDamage = false, action, flavour, modifiers, calledShot, powerTrappings, excludedDamageTypes, sourceFlags = flags} = {}) {
  const damageFlags = normalizeFlags([...normalizeFlags(flags), ...inferredDamageFlags(sourceFlags, excludedFlags(item))]);
  const context = withCalledShotFlags(withModifierFlags(makeContext(actor, item, damageFlags, {token, action, flavour, powerTrappings, excludedDamageTypes}), modifiers), calledShot);
  context.rollType = "damage";
  if (inlineDamage) context.inlineDamage = true;
  if (targetUuids) context.targetUuids = targetUuids;
  if (deferDamage && roll.terms[0]) nativeDamage.set(roll.terms[0], context);
  const applied = !deferDamage && !roll._evaluated ? applyDamageFormula(roll, context, sharedDamageRules(context), roll.acing) : context;
  return setRollContext(roll, applied);
}

export function setRollContext(roll, context) {
  context = structuredClone(context);
  roll.options[MODULE_ID] = context;
  // SWADE's RollDialog rebuilds rolls from their terms, discarding Roll.options. Term options survive that rebuild.
  if (roll.terms[0]) roll.terms[0].options[MODULE_ID] = structuredClone(context);
  // SWADE Tools copies the dice options, rather than the enclosing PoolTerm options, on rerolls.
  for (const die of roll.terms[0]?.dice ?? []) die.options[MODULE_ID] = structuredClone(context);
  return roll;
}

export function damageRoll(message) { return message.significantRoll ?? message.rolls?.at(-1); }

export function isDamageMessage(message) {
  const roll = damageRoll(message);
  return !!roll && (roll.options?.rollType === "damage" || message.flags?.["swade-tools"]?.rolltype === "damage"
    || message.getFlag(MODULE_ID, "context")?.rollType === "damage" || fromTerms(roll.terms)?.rollType === "damage");
}

export function isTraitMessage(message) {
  const roll = damageRoll(message);
  return !!roll && (roll.options?.rollType === "trait" || ["skill", "attribute"].includes(message.flags?.["swade-tools"]?.rolltype)
    || message.getFlag(MODULE_ID, "context")?.rollType === "trait" || fromTerms(roll.terms)?.rollType === "trait");
}

export function traitAdjustment(context, token, {includeDefender = true, castingTargets} = {}) {
  if (castingTargets) snapshotArcaneProtection(context, castingTargets);
  context = withCalledShotFlags(context);
  const actor = token?.actor;
  const {flags: target} = rollTarget(context, token);
  const roll = rollFlagsAtTarget(context, token?.document?.uuid ?? token?.uuid);
  if (roll !== context.roll) context = {...context, roll};
  context = withGrantedRollFlags(context);
  const result = resolveTrait({context: {...context, target}, attackerRules: context.attackerRules ?? [],
    defenderRules: includeDefender ? collectRules(actor, undefined, target) : []});
  if (context.roll?.includes("power") && (!castingTargets || !deferArcaneResistance(castingTargets, context))) applyArcaneResistanceToTrait(context, actor, result, token);
  if (!castingTargets || castingTargets.length < 2) applyArcaneProtectionToTrait(context, token, actor, result);
  Hooks.callAll("swadeBetterEffectsTraitAdjustment", context, token, result);
  return result;
}

export function messageSources(message) {
  const native = game.modules.get("swade-better-combat")?.api?.attackSource?.(message);
  if (native) return {actor: native.actor, item: native};
  const tools = message.flags?.["swade-tools"];
  const tokenId = tools?.usevehicletoken ?? tools?.usetoken ?? message.speaker?.token;
  const scene = game.scenes?.get(message.speaker?.scene) ?? canvas.scene;
  const actor = scene?.tokens.get(tokenId)?.actor ?? game.actors.get(tools?.usevehicle ?? tools?.useactor) ?? message.speakerActor;
  return {actor, item: actor?.items.get(tools?.itemroll)};
}

export function damageAP(message) {
  const roll = damageRoll(message);
  if (roll?.ap !== undefined) return roll.ap;
  const savedAP = messageContext(message).ap;
  if (Number.isFinite(savedAP)) return savedAP;
  const {actor, item} = messageSources(message);
  const action = item?.system.actions?.additional?.[message.flags?.["swade-tools"]?.useaction];
  const ap = Number(action?.ap ?? item?.system.ap ?? 0);
  return Math.max(0, ap + (actor?.system.stats?.globalMods.ap ?? []).reduce((sum, mod) => sum + Number(mod.value), 0));
}

export function damageIsHeavyWeapon(message) {
  return damageRoll(message)?.isHeavyWeapon ?? messageContext(message).isHeavyWeapon ?? messageSources(message).item?.system.isHeavyWeapon ?? false;
}

function fromTerms(terms) {
  for (const term of terms ?? []) {
    if (term.options?.[MODULE_ID]) return term.options[MODULE_ID];
    const nested = fromTerms(term.roll?.terms) ?? (term.rolls ?? []).map(r => fromTerms(r.terms)).find(Boolean);
    if (nested) return nested;
  }
}

export function storedRollContext(message) {
  const roll = damageRoll(message);
  return message.getFlag(MODULE_ID, "context") ?? roll?.options?.[MODULE_ID] ?? fromTerms(roll?.terms);
}

export function messageBaseContext(message) {
  const saved = storedRollContext(message);
  const roll = damageRoll(message);
  const shot = messageCalledShot(message);
  if (saved) {
    return withCalledShotFlags(withModifierFlags(saved, roll?.options?.modifiers), shot);
  }
  const {actor, item} = messageSources(message);
  const tools = message.flags?.["swade-tools"];
  const skill = actor?.items.find(i => i.type === "skill" && i.name === tools?.skill);
  const context = makeContext(actor, item, [], {kind: isTraitMessage(message) ? "trait" : "damage", skill,
    attribute: tools?.attribute, flavour: message.flavor, rangeAttack: false});
  return withCalledShotFlags(withModifierFlags(context, roll?.options?.modifiers), shot);
}

export function messageContext(message, view) {
  return outcomeContext(message, messageBaseContext(message), view);
}

export function rollAdjustment(message) {
  return game.modules.get("swade-better-combat")?.api?.rollAdjustment?.(message)
    ?? (Number(message.flags?.["swade-tools"]?.gmmod) || 0);
}

export function traitRollResult(message, context) {
  const roll = damageRoll(message);
  const targetNumber = context.opposition?.targetNumber ?? context.response?.targetNumber ?? context.request?.targetNumber
    ?? messageCalledShot(message)?.targetNumber ?? roll?.targetNumber ?? roll?.options?.targetNumber ?? 4;
  return {total: roll?.total + rollAdjustment(message), targetNumber, criticalFailure: messageCriticalFailure(message, roll)};
}

function outcomeContext(message, context, view) {
  if (isDamageMessage(message) || !isTraitMessage(message)) return context;
  const result = traitRollResult(message, context);
  if (!Number.isFinite(result.total)) return context;
  const base = withGrantedRollFlags(withoutRollOutcome(context));
  if (!result.criticalFailure && !context.opposition && !context.response && !context.request) {
    const attacks = attackRollResults(message, base, view);
    if (view) view.attackResults = attacks;
    if (attacks.length) {
      // A card-wide flag represents the best outcome across its targets and shots.
      result.hit = attacks.some(attack => attack.hit);
      result.raises = Math.max(...attacks.map(attack => attack.raises));
    }
  }
  return withGrantedRollFlags(withRollOutcome(base, result));
}

export function registerRollHooks() {
  // Document creation awaits this workflow after preCreateChatMessage snapshots
  // the rules. Every client and target then uses the same rolled values.
  wrapMethod(CONFIG.ChatMessage.documentClass, "_preCreateOperation", async function (original, messages, ...args) {
    const allowed = await original(messages, ...args);
    if (allowed !== false) await Promise.all(messages.map(snapshotDamageFormulas));
    return allowed;
  });
  Hooks.on("updateChatMessage", (message, changes) => {
    if (!Object.hasOwn(changes, "rolls") && !Object.hasOwn(changes, "flags.swade-tools.gmmod")
      && !Object.hasOwn(changes.flags?.["swade-tools"] ?? {}, "gmmod")
      && !Object.hasOwn(changes, "flags.swade-better-combat.adjustment")
      && !Object.hasOwn(changes.flags?.["swade-better-combat"] ?? {}, "adjustment")) return;
    if (isTraitMessage(message)) rememberFlags(messageContext(message).roll);
  });
  wrapMethod(CONFIG.Dice.DamageRoll.prototype, "toMessage", function (original, ...args) {
    // The native dialog still evaluates the roll and applies AP and Heavy Weapon.
    // Inline damage saves that result on the attack card instead of posting it.
    if (this.options[MODULE_ID]?.inlineDamage) return;
    return original(...args);
  });
  Hooks.on("renderApplicationV2", (app, html) => {
    if (!(app instanceof game.swade.RollDialog) || !app.ctx.roll.options[MODULE_ID]?.inlineDamage) return;
    const mode = html.querySelector("#messageMode")?.closest(".form-group");
    if (mode) mode.hidden = true;
  });
  wrapMethod(CONFIG.Dice.DamageRoll, "fromTerms", function (original, terms, ...args) {
    const context = nativeDamage.get(terms[0]);
    const baseLength = inlineDamageTerms.get(terms[0]);
    if (context?.inlineDamage && terms.length > baseLength && !(terms[baseLength] instanceof foundry.dice.terms.OperatorTerm)) {
      // Parsing a leading +modifier removes its unary +. Native suppressChat
      // concatenates those parsed terms to the base without restoring the join.
      terms = [...terms.slice(0, baseLength), new foundry.dice.terms.OperatorTerm({operator: "+"}), ...terms.slice(baseLength)];
    }
    const roll = original(terms, ...args);
    if (!context) return roll;
    const updated = context.inlineDamage || context.calledShotId ? context
      : {...context, targetUuids: [...game.user.targets].map(target => target.document.uuid)};
    const rules = sharedDamageRules(updated);
    return setRollContext(roll, rules.length ? applyDamageFormula(roll, updated, rules) : updated);
  });
  Hooks.on("swadeRollDamage", (actor, item, roll, modifiers, options) => {
    const targetUuid = options?.sbeInlineTargetUuid;
    if (targetUuid) {
      // Native SWADE reads targetDamage from the first canvas target. A row roll
      // belongs to its own defender, without changing the user's canvas targets.
      const current = game.user.targets.first()?.actor?.system.stats?.globalMods?.targetDamage ?? [];
      const target = foundry.utils.fromUuidSync(targetUuid);
      for (let i = modifiers.length - 1; i >= 0; i--) if (current.includes(modifiers[i])) modifiers.splice(i, 1);
      modifiers.push(...(target?.actor?.system.stats?.globalMods?.targetDamage ?? []));
      if (item.isMeleeWeapon && actor.system.stats?.gangUpDamage) {
        const source = actor.token ?? actor.getActiveTokens()[0]?.document;
        const oldTarget = game.user.targets.first()?.document;
        const gangUp = game.i18n.localize("SWADE.GangUp"), defend = game.i18n.localize("SWADE.GlobalMod.TargetGangUp");
        const effect = actor.effects.find(effect => !effect.disabled && effect.changes.some(change => change.key === "system.stats.gangUpDamage"));
        const defenderLabel = token => (token?.actor?.system.stats?.globalMods?.gangUpDefend ?? []).map(mod => mod.label).join(" + ") || defend;
        const labels = new Set([effect?.name ?? gangUp, defenderLabel(oldTarget)]);
        const offset = actor.system.stats.globalMods.damage.length;
        while (modifiers[offset] && labels.has(modifiers[offset].label)) modifiers.splice(offset, 1);
        if (source && target) {
          const native = game.swade.util.getDefaultAttackModifiers(source, target, item, false, true);
          const wanted = new Set([gangUp, defenderLabel(target)]);
          modifiers.splice(offset, 0, ...native.additionalMods.filter(mod => wanted.has(mod.label))
            .map(mod => mod.label === gangUp && effect ? {...mod, label: effect.name} : mod));
        }
      }
      modifiers.splice(0, modifiers.length, ...inlineDamageModifiers(modifiers));
    }
    tagRoll(roll, options?.effectFlags ?? [], {actor, item, modifiers, action: options?.sbsTargetingAction ?? options?.action, flavour: options?.flavour, deferDamage: true, inlineDamage: !!targetUuid,
      sourceFlags: targetUuid || options?.betterCombatAutoDamage ? [] : options?.effectFlags,
      calledShot: options?.["swade-better-called-shots"], targetUuids: targetUuid ? [targetUuid] : undefined, powerTrappings: options?.sbpPowerTrappings});
    if (targetUuid && roll.terms[0]) {
      inlineDamageTerms.set(roll.terms[0], roll.terms.length);
    }
  });
  const trait = (actor, skillOrAttribute, roll, modifiers, options, isAttribute) => {
    const flags = [...(options.effectFlags ?? [])];
    flags.push(hudActionFlag(options.item, game.combat?.started));
    if (modifiers.some(mod => mod.label === "SWADE.GangUp" || mod.label === game.i18n.localize("SWADE.GangUp"))) flags.push("gang-up");
    const tokenUuid = options.sbeOpposition?.defenderUuid ?? options.sbeResponse?.defenderUuid ?? options.sbeRequest?.tokenUuid
      ?? options.sbeLingeringSource?.tokenUuid ?? options.sbeRegeneration?.tokenUuid;
    const defender = tokenUuid ? foundry.utils.fromUuidSync(tokenUuid) : null;
    const makeTraitContext = (mods, powerTrappings) => withOpposition(withModifierFlags(makeContext(actor, options.item, flags, {kind: "trait", token: defender, skill: isAttribute ? null : skillOrAttribute,
      attribute: isAttribute ? skillOrAttribute : skillOrAttribute.system.attribute, action: options.sbsTargetingAction ?? options.action,
      flavour: options.flavour, recoil: options.betterCombatRecoil !== undefined, powerTrappings,
      resistance: !!(options.sbsResistance || options.betterCombatPoweredResistance || options.sbeLingeringSource),
      rangeAttack: !options.sbeRequest && !options.sbeOpposition && !options.sbeResponse && !options.sbsResistance
        && !options.betterCombatPoweredResistance && !options.sbeLingeringSource}), mods), options.sbeOpposition);
    const context = makeTraitContext(modifiers, options.sbpPowerTrappings);
    if (options.sbeRequest) { context.request = structuredClone(options.sbeRequest); roll.targetNumber = options.sbeRequest.targetNumber; }
    if (options.sbeResponse) { context.response = structuredClone(options.sbeResponse); roll.targetNumber = options.sbeResponse.targetNumber; }
    if (options.sbsResistance || options.betterCombatPoweredResistance || options.sbeLingeringSource
      || options.item?.system.actions?.additional?.[options.sbsTargetingAction ?? options.action]?.type === "resist") context.resistance = true;
    const lingeringOpposition = options.sbeRequest?.opposition;
    if (lingeringOpposition) {
      context.opposed = lingeringOpposition.flags;
      context.rollKinds = normalizeFlags([...rollCategoryFlags(options.item, {kind: "trait", skill: isAttribute ? null : skillOrAttribute}), "opposed"]);
    }
    const opponent = context.opposition;
    const originalActor = opponent?.actorUuid ? foundry.utils.fromUuidSync(opponent.actorUuid) : null;
    const untargeted = options.sbeRequest?.lingering || options.sbeRequest?.application || options.sbeResponse || options.sbeRegeneration;
    let target = untargeted ? null : opponent ? (opponent.tokenUuid ? foundry.utils.fromUuidSync(opponent.tokenUuid) : null)
      ?? (originalActor ? {actor: originalActor, document: originalActor, uuid: originalActor.uuid} : null) : game.user.targets.first()?.document;
    const opposing = options.sbeLingeringSource ?? lingeringOpposition;
    if (opposing) {
      const uuid = options.sbeLingeringSource ? opposing.targetUuid : opposing.tokenUuid;
      const actorUuid = options.sbeLingeringSource ? opposing.targetActorUuid : opposing.actorUuid;
      target = (uuid ? foundry.utils.fromUuidSync(uuid) : null) ?? (actorUuid ? {actor: foundry.utils.fromUuidSync(actorUuid)} : null);
    }
    if (opponent) roll.targetNumber = opponent.targetNumber;
    if (untargeted) context.targetUuids = [];
    if (options.sbeLingeringSource) context.targetUuids = options.sbeLingeringSource.targetUuid ? [options.sbeLingeringSource.targetUuid] : [];
    const castingTargets = options.item?.type === "power" && !untargeted && !opponent && !opposing
      ? [...game.user.targets].map(token => token.document ?? token) : undefined;
    const result = traitAdjustment(context, target, {castingTargets});
    modifiers.push(...result.applied);
    if (options.sbeLingeringSource || options.sbeRegeneration) {
      // Native suppressChat serializes every modifier, including ignored ones.
      for (let i = modifiers.length - 1; i >= 0; i--) if (modifiers[i].ignore) modifiers.splice(i, 1);
    }
    context.traitApplied = result.value;
    context.traitTargetUuid = target?.uuid ?? null;
    setRollContext(roll, context);
    if (!options.suppressChat && castingTargets && !context.resistance) {
      let applied = result.applied;
      const ignored = new Map();
      traitTrappings.set(roll, (mods, trappings) => {
        const previous = new Set(applied);
        const baseMods = mods.filter(mod => !previous.has(mod));
        const next = makeTraitContext(baseMods, trappings);
        next.targetUuids = context.targetUuids;
        next.traitTargetUuid = context.traitTargetUuid;
        const adjustment = traitAdjustment(next, target, {castingTargets});
        next.traitApplied = adjustment.value;
        const key = mod => JSON.stringify({...mod, ignore: undefined});
        for (const mod of applied) ignored.set(key(mod), mod.ignore);
        const unchanged = applied.length === adjustment.applied.length
          && applied.every((mod, index) => key(mod) === key(adjustment.applied[index]));
        if (!unchanged) {
          applied = adjustment.applied;
          for (const mod of applied) if (ignored.has(key(mod))) mod.ignore = ignored.get(key(mod));
          mods.splice(0, mods.length, ...baseMods, ...applied);
        }
        setRollContext(roll, next);
        return !unchanged;
      });
    }
  };
  Hooks.on("swadePreRollSkill", (actor, skill, roll, modifiers, options) => trait(actor, skill, roll, modifiers, options, false));
  Hooks.on("swadePreRollAttribute", (actor, attribute, roll, modifiers, options) => trait(actor, attribute, roll, modifiers, options, true));
  Hooks.on("preCreateChatMessage", message => {
    const damage = isDamageMessage(message);
    const trait = isTraitMessage(message);
    if (!damage && !trait) {
      const roll = damageRoll(message);
      if (!roll) return;
      const shot = messageCalledShot(message);
      const context = withCalledShotFlags(withModifierFlags({roll: [], rollType: "other"}, roll.options?.modifiers), shot);
      if (context.roll.length) message.updateSource({[`flags.${MODULE_ID}.context`]: context});
      return;
    }
    const context = structuredClone(messageContext(message));
    context.rollType = damage ? "damage" : "trait";
    if (damage) { context.ap = damageAP(message); context.isHeavyWeapon = damageIsHeavyWeapon(message); }
    context.roll = normalizeFlags(context.roll);
    if (context.opposition) {
      const opposition = context.opposition;
      const token = opposition.tokenUuid ? foundry.utils.fromUuidSync(opposition.tokenUuid) : null;
      message.updateSource({"flags.swade.targets": token ? [{uuid: token.uuid, name: token.name}] : []});
      if (opposition.whisper?.length) message.updateSource({whisper: opposition.whisper, blind: !!opposition.blind});
    }
    if (context.response) {
      context.targetUuids = [];
      message.updateSource({"flags.swade.targets": []});
      if (context.response.whisper?.length) message.updateSource({whisper: context.response.whisper, blind: !!context.response.blind});
    }
    if (context.request?.whisper?.length) message.updateSource({whisper: context.request.whisper, blind: false});
    if (context.request?.lingering) {
      message.updateSource({whisper: [], blind: false, style: CONST.CHAT_MESSAGE_STYLES.OTHER});
    }
    if (context.request?.lingering || context.request?.application || context.lingeringDamage) {
      const targets = (context.targetUuids ?? []).map(uuid => foundry.utils.fromUuidSync(uuid)).filter(Boolean);
      message.updateSource({"flags.swade.targets": targets.map(token => ({uuid: token.uuid, name: token.name}))});
    }
    snapshotRollNotes(context, message);
    message.updateSource({[`flags.${MODULE_ID}.context`]: context});
  });
}

