import {t as sbsI18n} from "./i18n.mjs";
// No Foundry globals: this is also the executable rules specification used by tests.
import {DAMAGE_TYPE_KEY, DEFENSES, MAP_KEY, ROLL_FLAGS_KEY} from "./constants.mjs";
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*(?![\s\S])/;
export function normalizeFlag(value) {
  if (typeof value === "string" && value.length <= 80 && slug.test(value)) return value;
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().trim().replace(/[^\p{L}\p{N}\p{M}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/g, "");
}

export function normalizeFlags(values) {
  return [...flagSet(values)].sort();
}

function flagSet(values) {
  const flags = new Set();
  for (const value of Array.isArray(values) ? values : [values]) {
    const text = String(value ?? "");
    for (const entry of text.includes(",") ? text.split(",") : [text]) {
      const flag = normalizeFlag(entry);
      if (flag) flags.add(flag);
    }
  }
  return flags;
}

export function normalizePattern(value) {
  if (typeof value === "string" && value.length <= 80 && slug.test(value)) return value;
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim()
    .replace(/[^\p{L}\p{N}\p{M}*]+/gu, "-").replace(/^-+|-+$/g, "").replace(/\*+/g, "*").slice(0, 80).replace(/-+$/g, "");
}

export function flagMatcher(pattern) {
  const normalized = normalizePattern(pattern);
  if (!normalized) return () => false;
  if (!normalized.includes("*")) return flag => flag === normalized;
  const parts = normalized.split("*");
  const prefix = parts.shift(), suffix = parts.pop();
  return flag => {
    if (!flag.startsWith(prefix) || !flag.endsWith(suffix)) return false;
    const limit = flag.length - suffix.length;
    let offset = prefix.length;
    if (offset > limit) return false;
    for (const part of parts) {
      const start = flag.indexOf(part, offset);
      if (start < 0 || start + part.length > limit) return false;
      offset = start + part.length;
    }
    return true;
  };
}

export function matchesFlag(pattern, flags) {
  return normalizeFlags(flags).some(flagMatcher(pattern));
}

export function validatePredicate(node, depth = 0) {
  if (depth > 12 || !node || typeof node !== "object") return false;
  if (node.op === "flag") return ["roll", "opposed", "attacker", "target", "item", "actor"].includes(node.source) && !!normalizePattern(node.flag);
  if (node.op === "not") return validatePredicate(node.child, depth + 1);
  return ["all", "any"].includes(node.op) && Array.isArray(node.children) && node.children.length <= 64
    && node.children.every(c => validatePredicate(c, depth + 1));
}

export function testPredicate(node, context = {}, depth = 0) {
  return predicateTester(context)(node, context.actor, depth);
}

// Share normalized flag sets across the rules evaluated for one roll and target.
// A later resolution reads fresh flags, including any changes to the same array.
export function predicateTester(context) {
  const normalized = new Map();
  const matchers = new Map();
  const hasOpposed = Array.isArray(context.opposed);
  function evaluate(entry, actor) {
    // A missing roll must never make IF NOT silver an unconditional resistance.
    if (entry.op === "flag" || entry.op === "not") {
      if (!context.hasRoll && needsContext(entry)) return false;
      if (!hasOpposed && needsOpposedContext(entry)) return false;
    }
    if (entry.op === "flag") {
      const values = entry.source === "actor" ? actor : context[entry.source];
      if (!normalized.has(values)) normalized.set(values, flagSet(values));
      const flags = normalized.get(values);
      if (!matchers.has(entry.flag)) {
        const pattern = normalizePattern(entry.flag);
        matchers.set(entry.flag, pattern.includes("*") ? flagMatcher(pattern) : pattern);
      }
      const match = matchers.get(entry.flag);
      if (typeof match === "string") return flags.has(match);
      for (const flag of flags) if (match(flag)) return true;
      return false;
    }
    if (entry.op === "not") return !evaluate(entry.child, actor);
    return entry.op === "all" ? entry.children.every(child => evaluate(child, actor)) : entry.children.some(child => evaluate(child, actor));
  }
  return (node, actor, depth = 0) => validatePredicate(node, depth) && evaluate(node, actor);
}

function needsOpposedContext(node) {
  if (node?.op === "flag") return node.source === "opposed";
  if (node?.op === "not") return needsOpposedContext(node.child);
  return (node?.children ?? []).some(needsOpposedContext);
}

export function needsContext(node) {
  if (node?.op === "flag") return node.source !== "actor";
  if (node?.op === "not") return needsContext(node.child);
  return (node?.children ?? []).some(needsContext);
}

export function usesFlagSource(node, sources) {
  if (node?.op === "flag") return sources.includes(node.source);
  if (node?.op === "not") return usesFlagSource(node.child, sources);
  return (node?.children ?? []).some(child => usesFlagSource(child, sources));
}

export function predicateFlags(node) {
  if (node?.op === "flag") return String(node.flag).includes("*") ? [] : normalizeFlags([node.flag]);
  if (node?.op === "not") return predicateFlags(node.child);
  return Array.isArray(node?.children) ? normalizeFlags(node.children.flatMap(predicateFlags)) : [];
}

export const emptyPredicate = () => ({op: "all", children: []});
export const hasCondition = p => p != null && !(p.op === "all" && Array.isArray(p.children) && !p.children.length);

// Owner flags are available during actor preparation. These changes belong in
// the actor's normal stats, rather than being added again at roll resolution.
export const isOwnerCondition = (change, predicate) => hasCondition(predicate) && !needsContext(predicate)
  && (change.key.startsWith("system.") || change.key.startsWith("@Skill{"));

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
  }
  return value;
}

export function changeSignature(change, legacy = false) {
  const value = change.value;
  return JSON.stringify([change.key, change.type ?? "add", !legacy && value && typeof value === "object"
    ? stableValue(value) : String(value ?? ""), change.phase ?? "initial", change.priority ?? null]);
}

// Null marks a row that needs review. Undefined means the row has no metadata.
export function bindConditions(changes, conditions = []) {
  if (!Array.isArray(conditions)) return changes.map(() => null);
  if (!conditions.length) return changes.map(() => undefined);
  const signatures = changes.map(change => changeSignature(change));
  const valid = entry => !entry?.predicate || validatePredicate(entry.predicate);
  if (conditions.length === changes.length && conditions.every((entry, index) =>
    !entry || entry.signature === signatures[index] || entry.signature === changeSignature(changes[index], true))) {
    return changes.map((_, index) => valid(conditions[index]) ? conditions[index] ?? undefined : null);
  }
  const used = new Set();
  const bySignature = new Map();
  for (let index = conditions.length - 1; index >= 0; index--) {
    const signature = conditions[index]?.signature;
    if (!signature) continue;
    if (!bySignature.has(signature)) bySignature.set(signature, []);
    bySignature.get(signature).push(index);
  }
  const result = signatures.map(signature => {
    const index = bySignature.get(signature)?.pop();
    if (index === undefined) return undefined;
    used.add(index);
    return valid(conditions[index]) ? conditions[index] : null;
  });
  const pending = conditions.some((entry, index) => !used.has(index) && hasCondition(entry?.predicate));
  return pending ? result.map(entry => entry ?? null) : result;
}

export function conditionFor(change, index, conditions = []) {
  const entry = conditions[index];
  return entry?.signature === changeSignature(change) ? entry.predicate : undefined;
}

export function customChangeName(change, index, conditions = []) {
  const entry = conditions[index];
  return entry?.signature === changeSignature(change) && typeof entry.customName === "string" ? entry.customName.trim() : "";
}

export function selectorForKey(key) {
  if (key === MAP_KEY) return "map";
  if (key === ROLL_FLAGS_KEY) return "roll-flags";
  if (key === DAMAGE_TYPE_KEY) return "damage-type";
  if (Object.hasOwn(DEFENSES, key)) return DEFENSES[key].selector;
  if (/^sbe\.powerRoll\.(power-preparation|power-maintain)$/.test(key)) return `power-roll:${key.split(".").at(-1)}`;
  if (key.startsWith("sbe.targetRoll.")) return `target-roll:${key.slice("sbe.targetRoll.".length)}`;
  const skill = key.match(/^@Skill\{(.+)\}\[system\.die\.modifier\]$/);
  if (skill) return `skill:${skill[1]}`;
  const attribute = key.match(/^system\.attributes\.(agility|smarts|spirit|strength|vigor)\.die\.modifier$/);
  if (attribute) return `attribute:${attribute[1]}`;
  const global = key.match(/^system\.stats\.globalMods\.(trait|agility|smarts|spirit|strength|vigor|attack|targetAttack|targetAttackRanged|targetAttackMelee|gangUpAttack|gangUpDefend)$/);
  if (global) return `global:${global[1]}`;
  return ({"system.stats.toughness.value": "toughness", "system.toughness.total": "toughness",
    "system.stats.toughness.armor": "armor", "system.toughness.armor": "armor",
    "system.stats.globalMods.damage": "outgoing-damage", "system.stats.globalMods.targetDamage": "incoming-damage",
    "system.stats.globalMods.ap": "ap"})[key];
}

export function numericChange(current, type, value) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(sbsI18n("swade-better-effects.UI.Conditionalrulesrequireafinitenumeric_c2e9c02f4f"));
  switch (type) {
    case "add": return current + n;
    case "subtract": return current - n;
    case "multiply": return current * n;
    case "override": return n;
    case "upgrade": return Math.max(current, n);
    case "downgrade": return Math.min(current, n);
    default: throw new Error(sbsI18n("swade-better-effects.UI.Unsupportedconditionaloperation_f2c8193420", {p0: (type)}));
  }
}

export function resolveMapPenalty({penalty, context = {}, rules = []}) {
  let value = Math.abs(Number(penalty));
  if (!Number.isFinite(value)) throw new Error(sbsI18n("swade-better-effects.UI.MAPmustbeafinitenumber_95bb348a4c"));
  const applied = [];
  // Choosing no multi-action penalty must never become a bonus or a penalty.
  if (!value) return {penalty: 0, applied};
  const matches = predicateTester(context);
  const priority = {multiply: 10, add: 20, subtract: 20, downgrade: 30, upgrade: 40, override: 50};
  for (const rule of [...rules].sort((a,b) => (a.priority ?? priority[a.type] ?? 20) - (b.priority ?? priority[b.type] ?? 20))) {
    if (rule.selector !== "map" || rule.predicate != null && !matches(rule.predicate, rule.ownerFlags)) continue;
    const before = value;
    value = numericChange(value, rule.type ?? "add", rule.value);
    if (!Number.isFinite(value)) throw new Error(sbsI18n("swade-better-effects.UI.AMAPchangeproducedanon_13f766e13c"));
    applied.push({label: rule.label ?? sbsI18n("swade-better-effects.UI.ModifyMAP_d26f345a84"), before, after: value});
  }
  return {penalty: value > 0 ? -value : 0, applied};
}

export const damageRuleKey = (rule, side = rule.side) =>
  JSON.stringify([side, rule.selector, rule.type ?? "add", String(rule.formula ?? rule.value), rule.label ?? ""]);

const damageDefenses = Object.values(DEFENSES);
const damageDefenseOrder = {weakness: 1, resistance: 2, immunity: 3};

export function* matchingDamageRules({context = {}, attackerRules = [], defenderRules = [], skipRolled = true}) {
  if (!attackerRules.length && !defenderRules.length) return;
  const rolled = new Map();
  if (skipRolled) for (const key of context.damageRulesInRoll ?? []) rolled.set(key, (rolled.get(key) ?? 0) + 1);
  const matches = predicateTester(context);
  const defaults = {multiply: 10, add: 20, subtract: 20, downgrade: 30, upgrade: 40, override: 50};
  const rules = [...attackerRules.map(r => ({...r, side: "attacker"})), ...defenderRules.map(r => ({...r, side: "defender"}))]
    .sort((a, b) => (a.side === b.side ? 0 : a.side === "attacker" ? -1 : 1)
      || (damageDefenseOrder[a.selector] ?? 0) - (damageDefenseOrder[b.selector] ?? 0)
      || (a.priority ?? defaults[a.type] ?? 20) - (b.priority ?? defaults[b.type] ?? 20));
  for (const rule of rules) {
    const incomingAP = rule.side === "defender" && rule.selector === "target-roll:ap";
    if (rule.side === "defender" && ["target-roll:damage", "target-roll:targetDamage"].includes(rule.selector)) rule.selector = "incoming-damage";
    if (rule.side === "defender" && rule.selector === "target-roll:ap") rule.selector = "ap";
    if (rule.side === "defender" && rule.selector === "ap" && !incomingAP) continue;
    if (rule.side === "attacker" && !["outgoing-damage", "ap"].includes(rule.selector)) continue;
    const defense = damageDefenses.find(defense => defense.selector === rule.selector);
    if (rule.side === "defender" && !defense && !["incoming-damage", "toughness", "armor", "ap"].includes(rule.selector)) continue;
    if (defense && (rule.type !== defense.type || !Number.isFinite(Number(rule.value)) || Number(rule.value) < 0)) continue;
    if (rule.predicate != null && !matches(rule.predicate, rule.ownerFlags)) continue;
    const key = rolled.size ? damageRuleKey(rule) : undefined;
    const count = rolled.get(key);
    if (!count) yield rule;
    else if (count === 1) rolled.delete(key);
    else rolled.set(key, count - 1);
  }
}

export function resolveDamage({damage, ap = 0, toughness, armor = 0, skipUnrolled = false, ...rules}) {
  const values = {damage: Number(damage), ap: Number(ap), toughness: Number(toughness), armor: Number(armor)};
  if (!Object.values(values).every(Number.isFinite)) throw new Error(sbsI18n("swade-better-effects.UI.Damageanddefensesmustbefinite_e620d153bf"));
  const applied = [];
  let immunity;
  for (const rule of matchingDamageRules(rules)) {
    const defense = Object.hasOwn(damageDefenseOrder, rule.selector);
    const key = defense || rule.selector.endsWith("-damage") ? "damage" : rule.selector;
    if (!(key in values) || (skipUnrolled && key === "damage" && !Number.isFinite(Number(rule.value)))) continue;
    const before = values[key];
    values[key] = rule.selector === "immunity" ? 0 : numericChange(before, rule.type ?? "add", rule.value);
    if (rule.selector === "immunity") immunity ??= rule.label || sbsI18n("swade-better-effects.UI.Immunity_806f8b53f4");
    if (!Number.isFinite(values[key])) throw new Error(sbsI18n("swade-better-effects.UI.Aconditionalruleproducedanon_1a4b1f7914"));
    if (key === "armor") values.armor = Math.max(0, values.armor);
    // Armor is part of total Toughness, so conditional armor changes both values.
    if (key === "armor") values.toughness += values.armor - before;
    const change = {label: rule.label ?? sbsI18n("swade-better-effects.UI.Conditionaleffect_61fd3d5eef"), selector: rule.selector, before, after: values[key]};
    if (key === "damage") Object.assign(change, {type: rule.type ?? "add", rolledValue: Number(rule.value)});
    if (rule.formula) change.formula = rule.formula;
    if (rule.breakdown) change.breakdown = rule.breakdown;
    applied.push(change);
  }
  values.damage = Math.max(0, Math.floor(values.damage));
  values.armor = Math.max(0, values.armor);
  values.ap = Math.max(0, values.ap);
  values.effectiveToughness = values.toughness - Math.min(values.ap, values.armor);
  return {...values, applied, ...(immunity ? {immune: true, immunity} : {})};
}

export function resolveTrait({context, attackerRules = [], defenderRules = []}) {
  if (!attackerRules.length && !defenderRules.length) return {value: 0, applied: []};
  let value = 0;
  const applied = [];
  const traitFields = {skill: Number(context.skill?.modifier ?? 0), attribute: Number(context.attributeModifier ?? 0)};
  const rollFlags = normalizeFlags(context.rollKinds ?? context.roll);
  const matches = predicateTester(context);
  const matchesKind = kind => kind === "trait" || kind === context.attribute
    || kind === "attack" && rollFlags.includes("attack")
    || kind === "targetAttack" && rollFlags.includes("attack")
    || kind === "targetAttackRanged" && rollFlags.includes("attack") && rollFlags.includes("ranged")
    || kind === "targetAttackMelee" && rollFlags.includes("attack") && rollFlags.includes("melee")
    || (kind === "gangUpAttack" || kind === "gangUpDefend") && rollFlags.includes("gang-up");
  const priority = {multiply: 10, add: 20, subtract: 20, downgrade: 30, upgrade: 40, override: 50};
  for (const [side, rules] of [["attacker", attackerRules], ["defender", defenderRules]]) {
    for (const rule of [...rules].sort((a,b) => (a.priority ?? priority[a.type] ?? 20) - (b.priority ?? priority[b.type] ?? 20))) {
      const [category, ...parts] = rule.selector.split(":");
      const kind = parts.join(":");
      if (category === "skill" || category === "attribute") {
        if (side !== "attacker") continue;
        if (category === "attribute" && (context.skill || context.attribute !== kind)) continue;
        if (category === "skill" && (!context.skill || !(kind === context.skill.id || kind.toLocaleLowerCase() === context.skill.name?.toLocaleLowerCase()))) continue;
      } else if (category !== "global" && category !== "target-roll") continue;
      const incoming = category === "target-roll" || kind.startsWith("target") || kind === "gangUpDefend";
      if (["global", "target-roll"].includes(category) && ((side === "defender") !== incoming || !matchesKind(kind))) continue;
      if (rule.predicate != null && !matches(rule.predicate, rule.ownerFlags)) continue;
      const before = value;
      if (["skill", "attribute"].includes(category) && rule.type && rule.type !== "add") {
        const fieldBefore = traitFields[category];
        traitFields[category] = numericChange(fieldBefore, rule.type, rule.value);
        value += traitFields[category] - fieldBefore;
      } else value = numericChange(value, rule.type ?? "add", category === "global" && kind === "gangUpDefend" ? -Number(rule.value) : rule.value);
      applied.push({label: rule.label, value: value - before});
    }
  }
  return {value, applied};
}

export function calculateWounds({damage, effectiveToughness, shaken = false, hardy = false, woundCap = false, immune = false}) {
  const excess = damage - effectiveToughness;
  if (immune || excess < 0) return {wounds: 0, status: "none"};
  let wounds = Math.max(0, Math.floor(excess / 4));
  let status = wounds ? "wounded" : "shaken";
  if (!wounds && shaken && !hardy) { wounds = 1; status = "wounded"; }
  if (woundCap) wounds = Math.min(4, wounds);
  return {wounds, status};
}
