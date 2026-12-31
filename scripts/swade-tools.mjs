import {t as sbsI18n} from "./i18n.mjs";
import {damageFormula, sharedDamageRules} from "./damage-formulas.mjs";
import {damageRuleKey} from "./rules.mjs";
import {MODULE_ID} from "./constants.mjs";
import {actorWithDefense, prepareDamage, resolveMessageDamage} from "./damage.mjs";
import {hasDamageApplications, setToolsApplicationAttackHit} from "./applications.mjs";
import {wrapMethod} from "./effects.mjs";
import {damageAP, isDamageMessage, isTraitMessage, makeContext, messageBaseContext, messageContext, setRollContext, traitAdjustment} from "./roll-context.mjs";
import {withoutRollOutcome} from "./roll-outcomes.mjs";
import {isFlagSuppressed, isModifierSuppressed} from "./default-flags.mjs";
import {rollRestricted} from "./restrictions.mjs";
import {moduleScriptBase} from "./module-imports.mjs";
import {setInlineAttackOutcome, setInlineDamageDefense} from "./inline-damage.mjs";
import {toolsDamageHits} from "./inline-damage-data.mjs";
import {firingAction, isActionRecoil} from "./attack-penalties.mjs";
import {withModifierFlags} from "./roll-flags.mjs";
import {FATIGUE_INCAPACITY, isBruiseIncapacity} from "./counter-effects.mjs";

function toolsModifierFlags(roller, context) {
  return withModifierFlags(context, (roller.reasons ?? []).flatMap(reason => {
    const index = reason.lastIndexOf(": ");
    return index < 0 ? [] : [{label: reason.slice(0, index), value: reason.slice(index + 2)}];
  }));
}

// Keep SWADE Tools' target labels, application handlers, and soak workflow. Supply an
// equivalent defense only while its synchronous target calculation is running.
export async function initializeSwadeTools() {
  if (!game.modules.get("swade-tools")?.active) return;
  try {
    const base = await moduleScriptBase("swade-tools");
    const [{default: RollControl}, gb, {default: BasicRoll}, {default: CharRoll}, {default: StatusIcon}] = await Promise.all([
      import(new URL("scripts/class/RollControl.js", base).href),
      import(new URL("scripts/gb.js", base).href),
      import(new URL("scripts/class/BasicRoll.js", base).href),
      import(new URL("scripts/class/CharRoll.js", base).href),
      import(new URL("scripts/class/StatusIcon.js", base).href)
    ]);
    wrapMethod(StatusIcon.prototype, "markDefeated", function (original, ...args) {
      const actor = this.getActor();
      if (actor?.effects.some(effect => effect.active && (isBruiseIncapacity(effect) || effect.getFlag(MODULE_ID, FATIGUE_INCAPACITY)))) return;
      return original(...args);
    });
    setInlineDamageDefense((actor, area) => {
      if (actor.type === "vehicle") return {toughness: actor.system.toughness.total, armor: actor.system.toughness.armor};
      const armor = gb.getArmorArea(actor, area) ?? gb.getArmorArea(actor);
      return {armor, toughness: actor.system.stats.toughness.value - gb.getArmorArea(actor) + armor};
    });
    wrapMethod(CharRoll.prototype, "addModifier", function (original, value, label) {
      const action = firingAction(this.item, {action: this.action});
      const modifier = {label, value};
      if (isActionRecoil(action, modifier)) modifier.tags = ["recoil"];
      if (isModifierSuppressed(this.actor, modifier)) return;
      return original(value, label);
    });
    wrapMethod(CharRoll.prototype, "baseModifiers", function (original, damage = false) {
      const fatigue = isFlagSuppressed(this.actor, "fatigue"), wounds = isFlagSuppressed(this.actor, "wounds");
      if (damage || !fatigue && !wounds) return original(damage);
      // Tools reads counters directly before applying its shared allowance.
      // Suppress the relevant penalty before it consumes that allowance.
      const actor = this.actor;
      const system = new Proxy(actor.system, {get(target, key) {
        if (key === "fatigue" && fatigue || key === "wounds" && wounds) return {...target[key], ignored: target[key].value};
        return Reflect.get(target, key);
      }});
      this.actor = new Proxy(actor, {get(target, key) {
        if (key === "system") return system;
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      }});
      try { return original(damage); } finally { this.actor = actor; }
    });
    wrapMethod(CharRoll.prototype, "rollAtt", function (original, attribute, ...args) {
      if (rollRestricted(this.actor, () => makeContext(this.actor, this.item, [], {kind: "trait", attribute, powerTrappings: this.sbpTrappings?.power}), this.item)) return null;
      this.sbeAttribute = attribute;
      this.addFlag("attribute", attribute);
      return original(attribute, ...args);
    });
    wrapMethod(CharRoll.prototype, "rollSkill", function (original, name, ...args) {
      if (rollRestricted(this.actor, () => {
        const skill = this.actor.items.find(item => item.type === "skill" && item.name === name);
        const context = makeContext(this.actor, this.item, [], {kind: "trait", skill, powerTrappings: this.sbpTrappings?.power});
        if (skill) context.skill.swid = skill.system.swid;
        return context;
      }, this.item)) return null;
      return original(name, ...args);
    });
    wrapMethod(CharRoll.prototype, "rollDamage", function (original, ...args) {
      if (rollRestricted(this.actor, () => makeContext(this.actor, this.item, [], {powerTrappings: this.sbpTrappings?.power}), this.item)) return null;
      return original(...args);
    });
    wrapMethod(BasicRoll.prototype, "buildRoll", async function (original, die, wild, modifier, rof) {
      if (!this.actor || !this.skillName && !this.sbeAttribute) return original(die, wild, modifier, rof);
      const skill = this.actor.items.find(item => item.type === "skill" && item.name === this.skillName);
      const rangeTargets = String(this.usetarget ?? "").split(",").map(id => canvas.tokens?.get(id)?.document).filter(Boolean);
      const target = rangeTargets[0] ?? game.user.targets.first();
      const context = toolsModifierFlags(this, makeContext(this.actor, this.item, [], {kind: "trait", skill, attribute: this.sbeAttribute ?? skill?.system.attribute,
        action: this.action, rangeTargets: rangeTargets.length ? rangeTargets : undefined, powerTrappings: this.sbpTrappings?.power}));
      const castingTargets = this.item?.type === "power" ? (rangeTargets.length ? rangeTargets
        : [...game.user.targets].map(token => token.document ?? token)) : undefined;
      if (castingTargets?.length) context.targetUuids = castingTargets.map(token => token.uuid);
      const result = traitAdjustment(context, target, {includeDefender: !this.item, castingTargets});
      context.traitApplied = result.value;
      context.traitTargetUuid = !this.item ? (target?.document ?? target)?.uuid ?? null : null;
      for (const mod of result.applied) this.reasons.push(`${mod.label}: ${mod.value}`);
      const roll = await original(die, wild, Number(modifier || 0) + result.value, rof);
      setRollContext(roll, context);
      return roll;
    });
    wrapMethod(BasicRoll.prototype, "buildDamageRoll", async function (original, damage, modifier, raise, raisedie = 6) {
      const context = toolsModifierFlags(this, makeContext(this.actor, this.item, [], {action: this.action, powerTrappings: this.sbpTrappings?.power}));
      const targets = String(this.usetarget ?? "").split(",").map(id => canvas.tokens?.get(id)?.document.uuid).filter(Boolean);
      if (targets.length) context.targetUuids = targets;
      const rules = sharedDamageRules(context);
      if (!rules.length) return setRollContext(await original(damage, modifier, raise, raisedie), context);
      const bonus = raise ? `+1d${raisedie}x` : "";
      const base = `${this.explodeAllDice(damage)}${bonus}${this.prepareModifier(modifier)}`;
      this.roll = new CONFIG.Dice.SwadeRoll(damageFormula(base, rules, true));
      setRollContext(this.roll, {...context, damageRulesInRoll: rules.map(rule => damageRuleKey(rule))});
      return this.roll.evaluate();
    });
    wrapMethod(RollControl.prototype, "attackTarget", function (original, target, total, ...args) {
      if (!target?.actor) return original(target, total, ...args);
      const context = structuredClone(withoutRollOutcome(messageBaseContext(this.chat)));
      if (context.roll.includes("melee") && gb.setting("gangUp")) {
        context.roll = context.roll.filter(flag => flag !== "gang-up");
        const source = this.getActor(true);
        if (source && this.gangUp(source, target) > 0) context.roll.push("gang-up");
      }
      const result = traitAdjustment(context, target);
      const start = this.targetPrint.length;
      const returned = original(target, total + result.value - (context.traitApplied ?? 0), ...args);
      if (result.applied.length) {
        const description = foundry.utils.escapeHTML(result.applied.map(mod => `${mod.label}: ${mod.value}`).join("; "));
        for (const entry of this.targetPrint.slice(start)) entry.print = entry.print.replace('class="swadetools-targetname"', `class="swadetools-targetname" data-tooltip="${description}"`);
      }
      return returned;
    });
    setToolsApplicationAttackHit((message, token) => {
      const tools = message.flags["swade-tools"];
      if (tools?.rolltype !== "skill" || !tools.itemroll || token.parent !== canvas.scene || !token.object) return;
      const control = new RollControl(message, null, message.author);
      control.gmmod = Number(tools.gmmod) || 0;
      const results = Number(tools.userof) > 1 ? control.roll.terms[0]?.results?.map(entry => entry.result) : [control.roll.total];
      if (!results?.length) return;
      for (const [index, total] of results.entries()) control.attackTarget(token.object, total, index + 1);
      return control.targetPrint.some(entry => /swadetools-term-(?:hit|raise)\b/.test(entry.print));
    });
    setInlineAttackOutcome((message, token) => {
      const tools = message.flags["swade-tools"];
      if (tools?.rolltype !== "skill" || !tools.itemroll || token.parent !== canvas.scene || !token.object) return;
      const control = new RollControl(message, null, message.author);
      if (!control.getItemOwner()?.items.get(tools.itemroll)) return;
      control.gmmod = Number(tools.gmmod) || 0;
      const results = Number(tools.userof) > 1 ? control.roll.terms[0]?.results?.map(entry => entry.result) : [control.roll.total];
      if (!results?.length) return;
      const shots = [];
      for (const [index, total] of results.entries()) {
        const start = control.targetPrint.length;
        control.attackTarget(token.object, total, index + 1);
        shots.push(control.targetPrint.slice(start).map(entry => entry.print).join(""));
      }
      const output = control.targetPrint.map(entry => entry.print).join("");
      // Non-damaging base powers are intentionally skipped by the HUD's Tools guard.
      if (!output) return;
      const hits = toolsDamageHits(shots);
      const targetNumber = message.flags["swade-hud"]?.nativeAttack?.targets?.[token.id]?.targetNumber;
      const raises = hits.reduce((maximum, hit) => {
        if (!hit.raise) return maximum;
        const total = control.targetPrint.find(entry => entry.rof === hit.shot + 1)?.total;
        // Legacy Tools only exposes hit/raise when there is no recorded HUD TN.
        const count = Number.isFinite(targetNumber) && Number.isFinite(total) ? Math.floor((total - targetNumber) / 4) : 1;
        return Math.max(maximum, 1, count);
      }, 0);
      return {hit: hits.length > 0, raise: raises > 0, shots: hits, raises};
    });
    wrapMethod(RollControl.prototype, "findTargets", async function (original, ...args) {
      const result = await original(...args);
      if (this.targetFunction && isDamageMessage(this.chat) && hasDamageApplications(this.chat)) {
        this.targetFunction = targetId => {
          const token = canvas.tokens.get(targetId);
          if (game.user.isGM && token) return resolveMessageDamage(this.chat, {tokens: [token]});
        };
      }
      return result;
    });
    wrapMethod(RollControl.prototype, "damageTarget", function (original, target, newWounds = null, ...rest) {
      if (newWounds !== null || !target?.actor || !isDamageMessage(this.chat)) return original(target, newWounds, ...rest);
      const actor = target.actor;
      const item = this.getItemOwner()?.items.get(this.chat.flags["swade-tools"]?.itemroll);
      if (!item) return original(target, newWounds, ...rest);
      const vehicle = actor.type === "vehicle";
      const area = this.chat.flags["swade-tools"].usecalled || "torso";
      const armor = vehicle ? actor.system.toughness.armor : gb.getArmorArea(actor, area);
      const base = vehicle ? actor.system.toughness.total : actor.system.stats.toughness.value;
      const toughness = vehicle ? base : base - gb.getArmorArea(actor) + armor;
      const values = prepareDamage(actor, target.document, this.chat, {damage: this.roll.total + this.gmmod,
        ap: damageAP(this.chat), toughness, armor});
      if (!values.applied.length) return original(target, newWounds, ...rest);

      // SWADE Tools has its own AP and hit-location calculation. Offset its final
      // threshold to the resolved one, leaving its armor and item data intact.
      let toolsAP = 0;
      if (item.system.ap) {
        const action = item.system.actions.additional[this.chat.flags["swade-tools"].useaction];
        toolsAP = Math.max(0, Number(action?.ap || item.system.ap)
          + (this.getItemOwner().system.stats?.globalMods.ap ?? []).reduce((sum, mod) => sum + Number(mod.value), 0));
      }
      const toolsDefense = toughness - Math.min(toolsAP, armor);
      const defense = actorWithDefense(actor, {toughness: base + values.effectiveToughness - toolsDefense,
        armor: vehicle ? actor.system.toughness.armor : actor.system.stats.toughness.armor});
      const adjustedTarget = new Proxy(target, {get(object, key) {
        if (key === "actor") return defense;
        return Reflect.get(object, key, object);
      }});
      const roll = this.roll;
      const start = this.targetShow.length;
      const adjustedTotal = (values.immune ? values.effectiveToughness - 1 : values.damage) - this.gmmod;
      this.roll = new Proxy(roll, {get(object, key) {
        if (key === "total") return adjustedTotal;
        return Reflect.get(object, key, object);
      }});
      try {
        const result = original(adjustedTarget, newWounds, ...rest);
        const explanation = foundry.utils.escapeHTML(`${values.immunity || `Damage ${values.damage} vs Toughness ${values.effectiveToughness}.`} `
          + values.applied.map(rule => `${rule.label}: ${rule.before} → ${rule.after}${rule.formula ? ` (${rule.formula} = ${rule.rolledValue})` : ""}`).join("; "));
        this.targetShow = this.targetShow.slice(0, start) + this.targetShow.slice(start)
          .replace('class="swadetools-targetname"', `class="swadetools-targetname" data-tooltip="${explanation}"`);
        return result;
      } finally { this.roll = roll; }
    });
    wrapMethod(RollControl.prototype, "rerollBasic", function (original, ...args) {
      if (isDamageMessage(this.chat)) setRollContext(this.chat.rolls[0], {...structuredClone(messageContext(this.chat)),
        rollType: "damage", ap: damageAP(this.chat)});
      else if (isTraitMessage(this.chat)) setRollContext(this.chat.rolls[0], messageContext(this.chat));
      return original(...args);
    });
    wrapMethod(RollControl.prototype, "addButtons", function (original, ...args) {
      const result = original(...args);
      if (isDamageMessage(this.chat) || isTraitMessage(this.chat)) {
        const html = this.html[0];
        const toolbar = html.querySelector(".swadetools-relative");
        const total = html.querySelector(".dice-total");
        if (toolbar && total) { html.classList.add("sbe-tools-damage"); total.after(toolbar); }
      }
      return result;
    });
  } catch (error) {
    console.error(`${MODULE_ID} | SWADE Tools integration could not be loaded`, error);
    ui.notifications.error(sbsI18n("swade-better-effects.UI.BetterEffectscouldnotloadits_31e39a9ba8"));
  }
}
