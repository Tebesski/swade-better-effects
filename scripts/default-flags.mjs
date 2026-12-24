import {normalizeFlag, normalizeFlags} from "./rules.mjs";
import {applyFlagChanges, suppressionMatcher, suppressesFlag} from "./flag-changes.mjs";
import {ATTACK_RANGE_FLAGS} from "./attack-range.mjs";
import {attackPenaltyFlags} from "./attack-penalties.mjs";
import {effectLevelFlag} from "./effect-levels.mjs";
import {effectCounter} from "./counter-data.mjs";

export const EQUIPMENT_FLAGS = ["stored", "carried", "equipped", "off-hand", "main-hand", "two-hands"];
const LIGHT_FLAGS = ["bright-light", "dim-light", "dark-light", "pitch-dark-light"];
const CARD_RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "jack", "queen", "king", "ace"];
const NATIVE_MODIFIER_FLAGS = {
  "SWADE.Wounds": "wounds", "SWADE.Fatigue": "fatigue", "SWADE.Distr": "distracted",
  "SWADE.Encumbered": "encumbered", "SWADE.Conv": "conviction", "SWADE.Joker": "joker",
  "SWADE.Running": "running", "SWADE.TargetVulnerable": "target-is-vulnerable",
  "SWADE.Unfamiliar.2": "unfamiliar-2", "SWADE.Unfamiliar.4": "unfamiliar-4",
  "SWADE.Aiming": "aiming", "SWADE.Snapfire": "snapfire", "SWADE.UnstablePlatform": "unstable-platform",
  "SWADE.DesperateAttack.2": "desperate-attack-2", "SWADE.DesperateAttack.4": "desperate-attack-4",
  "SWADE.GangUp": "gang-up", "SWADE.ScaleDifference": "scale-difference"
};
const JOKER_RANKS = {96: "green-joker", 97: "blue-joker", 98: "black-joker", 99: "red-joker"};
export const STANDARD_FLAGS = ["wounds", "fatigue", "distracted", "encumbered", "conviction", "joker", "attack", "damage", "trait", "opposed", "support", "test", "success", "fail", "critical-failure", "raise-1", "power-preparation", "power-maintain", "attribute", "skill", "power", "weapon", "melee", "ranged", "gear", "armor", "shield", "consumable", "edge", "hindrance", "ability", "ancestry", "wildcard", "extra", "agility", "smarts", "spirit", "strength", "vigor", ...EQUIPMENT_FLAGS,
  "vehicle", "free-attack", "called-shot", "called-shot-head", "wounded-1", "wounded-2", "wounded-3", ...Object.values(NATIVE_MODIFIER_FLAGS),
  ...ATTACK_RANGE_FLAGS, "range-penalty", "recoil", ...LIGHT_FLAGS, ...LIGHT_FLAGS.slice(1).map(flag => `${flag}-penalty`),
  ...["light", "medium", "heavy", "near-total"].flatMap(level => [`${level}-cover`, `${level}-cover-penalty`]),
  "shake-off", "opposed-roll", "card-face", "card-number", "card-joker", ...[...CARD_RANKS, ...Object.values(JOKER_RANKS)].map(rank => `card-${rank}`)];
const physical = new Set(["weapon", "armor", "shield", "gear", "consumable"]);
const resolvingActorFlags = new WeakSet();
const resolvingDocumentFlags = new WeakSet();
export const isGear = doc => doc?.documentName === "Item" && physical.has(doc.type);
export const customFlags = doc => normalizeFlags(doc?.getFlag?.("swade-better-effects", "tags") ?? doc?.flags?.["swade-better-effects"]?.tags ?? []);
export const excludedFlags = doc => normalizeFlags(doc?.getFlag?.("swade-better-effects", "excludedTags") ?? doc?.flags?.["swade-better-effects"]?.excludedTags ?? []);
export const flagActivation = doc => doc?.getFlag?.("swade-better-effects", "flagActivation") ?? doc?.flags?.["swade-better-effects"]?.flagActivation ?? "equipped";

export function equipmentFlags(item) {
  if (!isGear(item) || item.system.equipStatus === undefined || item.system.equipStatus === null) return [];
  const state = Number(item.system.equipStatus);
  const name = ["stored", "carried", "off-hand", "equipped", "main-hand", "two-hands"][state];
  return normalizeFlags([name]);
}

export function itemGrantsFlags(item) {
  if (!isGear(item)) return true;
  if (Number(item.system.quantity ?? 1) <= 0) return false;
  const state = Number(item.system.equipStatus ?? 0);
  return flagActivation(item) === "carried" ? state >= 1 : state > 1;
}

function actionCardFlags(actor, token) {
  const combatant = token ? token.combatant : actor.getCombatant?.(globalThis.game?.combat);
  const holder = combatant?.groupLeader ?? combatant;
  // SWADE can set cardValue for sorting even when no card has been dealt.
  if (holder?.initiative == null || !holder.cardString) return [];
  const value = holder.cardValue;
  if (holder.hasJoker) return ["card-joker", JOKER_RANKS[value] && `card-${JOKER_RANKS[value]}`];
  const rank = CARD_RANKS[value - 2];
  if (!rank) return [];
  const category = value <= 10 ? "card-number" : value <= 13 ? "card-face" : "";
  return [`card-${rank}`, category];
}

export function automaticFlags(doc, token, options = {}) {
  const {powerTrappings} = options;
  if (doc?.documentName === "ActiveEffect") return normalizeFlags([
    effectCounter(doc) === "wounds" ? "" : normalizeFlag(doc.name), effectLevelFlag(doc)
  ]);
  if (doc?.documentName === "Item") {
    const flags = [normalizeFlag(doc.name), ...equipmentFlags(doc)];
    if (doc.type === "shield") flags.push("shield");
    if (doc.type === "armor") {
      flags.push("armor");
      for (const [location, covered] of Object.entries(doc.system?.locations ?? {})) {
        if (covered) flags.push(`armor-${location}`);
      }
    }
    if (doc.type === "power") {
      flags.push(normalizeFlag(doc.system?.arcane), ...normalizeFlags(powerTrappings ?? doc.system?.trapping).map(name => `trapping-${name}`));
    }
    globalThis.Hooks?.callAll("swadeBetterEffectsAutomaticFlags", doc, flags, options);
    return normalizeFlags(flags);
  }
  if (doc?.documentName !== "Actor") return [];
  const vehicle = doc.type === "vehicle";
  const size = vehicle ? doc.system?.size : doc.system?.stats?.size;
  const wounds = doc.system?.wounds?.value;
  return normalizeFlags([vehicle ? "vehicle" : "", ancestryFlag(doc), Number.isInteger(size) ? `size${size}` : "",
    Number.isInteger(wounds) && wounds > 0 ? `wounded-${wounds}` : "", ...actionCardFlags(doc, token)]);
}

export function isWoundModifier(modifier) {
  return ["SWADE.Wounds", "wounds", globalThis.game?.i18n?.localize("SWADE.Wounds")]
    .some(label => label && String(modifier.label ?? "").toLowerCase() === label.toLowerCase());
}

export function ancestryFlag(doc) {
  for (const item of doc.items ?? []) {
    if (item.type === "ancestry") return normalizeFlag(item.name ?? doc.system.details?.species?.name);
  }
  return normalizeFlag(doc.system.details?.species?.name);
}

function flagEffects(doc) {
  if (doc?.documentName !== "Actor") return [];
  const effects = [];
  for (const effect of doc.allApplicableEffects?.() ?? doc.effects ?? []) {
    if (!isGear(effect.parent) || itemGrantsFlags(effect.parent)) effects.push(effect);
  }
  return effects;
}

export function isFlagSuppressed(doc, flag) { return suppressesFlag(flagEffects(doc), flag); }

// Native modifiers have labels rather than flags. Give standard penalties stable
// names across languages, and accept explicit flags supplied by integrations.
export function modifierFlags(modifier = {}) {
  const label = String(modifier.label ?? "");
  const flags = Array.isArray(modifier.flags) || typeof modifier.flags === "string" ? modifier.flags
    : modifier.flags?.["swade-better-effects"]?.tags;
  return normalizeFlags([modifier.aim ? "aiming" : "", label, ...normalizeFlags(flags), ...normalizeFlags(modifier.tags), ...attackPenaltyFlags(modifier), ...Object.entries(NATIVE_MODIFIER_FLAGS)
    .filter(([key]) => label === key || label === globalThis.game?.i18n?.localize(key)).map(([, flag]) => flag)]);
}

export function isModifierSuppressed(actor, modifier) {
  const matches = suppressionMatcher(flagEffects(actor));
  return matches ? modifierFlags(modifier).some(matches) : false;
}

export function filterSuppressedModifiers(actor, modifiers) {
  if (!modifiers.length) return modifiers;
  const matches = suppressionMatcher(flagEffects(actor));
  if (matches) for (let i = modifiers.length - 1; i >= 0; i--) {
    if (modifierFlags(modifiers[i]).some(matches)) modifiers.splice(i, 1);
  }
  return modifiers;
}

function equippedItemFlags(doc) {
  if (doc.documentName !== "Actor") return [];
  const flags = [];
  for (const item of doc.items ?? []) {
    if (isGear(item) && Number(item.system.equipStatus) > 1 && Number(item.system.quantity ?? 1) > 0) {
      flags.push(...effectiveFlags(item));
    }
  }
  globalThis.Hooks?.callAll("swadeBetterEffectsEquipmentFlags", doc, flags);
  return flags;
}

function suppliedFlags(doc, token, equipment = [], options) {
  let flags = normalizeFlags([...automaticFlags(doc, token, options), ...customFlags(doc), ...equipment]);
  if (isGear(doc)) {
    const state = equipmentFlags(doc)[0];
    flags = flags.filter(flag => !EQUIPMENT_FLAGS.includes(flag) || flag === state);
  }
  return applyFlagChanges(flags, flagEffects(doc));
}

export function effectiveFlags(doc, token, options) {
  if (!doc) return [];
  const isActor = doc.documentName === "Actor";
  const resolving = isActor ? resolvingActorFlags : resolvingDocumentFlags;
  // A hook can access a lazy token actor while it is being constructed. Foundry
  // may construct another Actor for the same Token before publishing the first.
  const key = isActor ? doc.token ?? doc : doc;
  let flags;
  if (resolving.has(key)) flags = suppliedFlags(doc, token, [], options);
  else {
    resolving.add(key);
    try {
      flags = suppliedFlags(doc, token, equippedItemFlags(doc), options);
      globalThis.Hooks?.callAll("swadeBetterEffectsDocumentFlags", doc, token, flags);
    }
    finally { resolving.delete(key); }
  }
  const excluded = new Set(excludedFlags(doc));
  return normalizeFlags(flags).filter(flag => !excluded.has(flag));
}

export function flagInputData(doc, value) {
  const requested = new Set(normalizeFlags(value));
  const equipment = equippedItemFlags(doc);
  const generated = new Set([...automaticFlags(doc), ...equipment, ...applyFlagChanges([], flagEffects(doc))]);
  const current = new Set(effectiveFlags(doc));
  // Preserve stored flags hidden by an effect, but respect deletions from the
  // visible list, including deletions of generated and effect-supplied flags.
  const preserved = customFlags(doc).filter(flag => !current.has(flag) || requested.has(flag) && generated.has(flag));
  let tags = normalizeFlags([...preserved, ...[...requested].filter(flag => !generated.has(flag))]);
  if (isGear(doc)) tags = tags.filter(flag => !EQUIPMENT_FLAGS.includes(flag));
  const excludedTags = normalizeFlags([...excludedFlags(doc), ...suppliedFlags(doc, undefined, equipment).filter(flag => !requested.has(flag))]).filter(flag => !requested.has(flag));
  return {tags, excludedTags};
}

export function customFlagsFromInput(doc, value) { return flagInputData(doc, value).tags; }

export function flagsAfterEquipmentChange(doc) {
  return {tags: customFlags(doc).filter(flag => !EQUIPMENT_FLAGS.includes(flag)), excludedTags: excludedFlags(doc).filter(flag => !EQUIPMENT_FLAGS.includes(flag))};
}

export function flagsAfterAncestryChange(doc, name) {
  const flag = normalizeFlag(name);
  return {excludedTags: excludedFlags(doc).filter(excluded => excluded !== flag)};
}

export function rollCategoryFlags(item, {kind = "damage", attribute, skill} = {}) {
  const flags = [kind, attribute, normalizeFlag(skill?.name ?? skill)];
  if (kind !== "damage") flags.push("trait", skill ? "skill" : "attribute");
  if (item?.type === "power") flags.push("power");
  if (item?.type === "weapon") {
    flags.push("attack", "weapon");
    const fighting = skill ? skill?.system?.swid === "fighting" || String(skill?.name ?? skill).toLowerCase() === "fighting" : !/\d/.test(item.system.range ?? "");
    if (item.system.isMelee && (!item.system.isRanged || fighting)) flags.push("melee");
    if (item.system.isRanged && (!item.system.isMelee || !fighting)) flags.push("ranged");
  }
  return normalizeFlags(flags);
}

export function hudActionFlag(item, inCombat) {
  const kind = item?.flags?.["swade-hud"]?.actionKind ?? item?.flags?.["swade-better-setting"]?.actionKind;
  if (kind === "intimidation" && inCombat) return "test";
  return ["support", "test"].includes(kind) ? kind : undefined;
}
