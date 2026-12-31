import {t as sbsI18n} from "./i18n.mjs";
export const TARGET_ROLL_PREFIX = "sbe.targetRoll.";
import {MODIFY_FLAG_KEY} from "./flag-changes.mjs";
import {ADD_ITEM_KEY, APPLICATION_KEY, CHAT_MESSAGE_KEY, DAMAGE_TYPE_KEY, DEFENSES, LIGHT_KEY, MAP_KEY, POWER_POINTS_KEY, REGENERATION_KEY, RESTRICT_KEY, ROLL_FLAGS_KEY, SENSE_KEY, SUPPRESS_KEY} from "./constants.mjs";
export const globalKind = key => key.startsWith(TARGET_ROLL_PREFIX) ? key.slice(TARGET_ROLL_PREFIX.length)
  : key.startsWith("system.stats.globalMods.") ? key.slice("system.stats.globalMods.".length) : null;

export function changeGroups(context) {
  const globals = context.globalModPresets;
  const byKinds = kinds => kinds.flatMap(kind => globals.filter(p => globalKind(p.key) === kind));
  const group = (id, label, options) => ({id, label, options});
  const global = [group("traits", sbsI18n("swade-better-effects.UI.Traits_e0ab4adb01"), byKinds(["trait", "agility", "smarts", "spirit", "strength", "vigor"])),
    group("attack", sbsI18n("swade-better-effects.UI.Attack_4cd548f3cc"), byKinds(["attack", "targetAttack", "targetAttackRanged", "targetAttackMelee"])),
    group("gang-up", sbsI18n("swade-better-effects.UI.GangUp_1ecd1742d9"), byKinds(["gangUpAttack", "gangUpDefend"])),
    group("damage", sbsI18n("swade-better-effects.UI.Damage_0c874f581a"), byKinds(["damage", "targetDamage"])),
    ...byKinds(["ap"]).map(p => group("ap", p.label, [p]))].filter(g => g.options.length);
  const other = [];
  const claimed = new Set();
  const otherPresets = [...context.otherPresets];
  if (otherPresets.some(preset => preset.key === "system.fatigue.max")
    && !otherPresets.some(preset => preset.key === "system.fatigue.ignored")) {
    otherPresets.push({key: "system.fatigue.ignored", label: sbsI18n("SBE.IgnoreFatiguePenalty")});
  }
  for (const [id, label, pattern] of [["movement", sbsI18n("swade-better-effects.UI.Movement_49ba63e89a"), /^system\.pace/], ["wounds", sbsI18n("swade-better-effects.UI.Wounds_16a5581737"), /^system\.wounds/],
    ["fatigue", sbsI18n("SWADE.Fatigue"), /^system\.fatigue\./],
    ["recovery", sbsI18n("swade-better-effects.UI.Recovery_48f6a8d568"), /(?:unShakeBonus|unStunBonus|soakBonus|bleedOut)/], ["wealth", sbsI18n("swade-better-effects.UI.Wealth_35466d70b1"), /^system\.details\.wealth/]]) {
    const options = otherPresets.filter(p => pattern.test(p.key));
    if (options.length > 1) { other.push(group(id, label, options)); for (const p of options) claimed.add(p.key); }
  }
  for (const preset of otherPresets) if (!claimed.has(preset.key)) other.push(group(preset.key, preset.label, [preset]));
  const targeting = group("targeting", sbsI18n("swade-better-effects.UI.Modifytargetingroll_b0d6bac9c2"), globals.map(p => ({...p, key: `${TARGET_ROLL_PREFIX}${globalKind(p.key)}`})));
  other.push(targeting);
  const better = [
    group("restrict", sbsI18n("swade-better-effects.UI.Restrict"), [{key: RESTRICT_KEY, label: sbsI18n("swade-better-effects.UI.Restrict")}]),
    group("power-points", sbsI18n("SBE.PowerPoints.Name"), [{key: POWER_POINTS_KEY, label: sbsI18n("SBE.PowerPoints.Name")}]),
    group("power-roll", sbsI18n("swade-better-effects.UI.NoPowerPoints_fbaa49cd57"), [
      {key: "sbe.powerRoll.power-preparation", label: sbsI18n("swade-better-effects.UI.PowerPreparation_956c4a395e")},
      {key: "sbe.powerRoll.power-maintain", label: sbsI18n("swade-better-effects.UI.PowerMaintenance_d9ef080536")}
    ]),
    group("map", sbsI18n("swade-better-effects.UI.MAPmodifier_c7c1a300b8"), [{key: MAP_KEY, label: sbsI18n("swade-better-effects.UI.MAPmodifier_c7c1a300b8")}]),
    group("flag", sbsI18n("swade-better-effects.UI.FlagRules_c7616a59e0"), [{key: MODIFY_FLAG_KEY, label: sbsI18n("swade-better-effects.UI.FlagRules_c7616a59e0")}]),
    group("roll-flags", sbsI18n("SBE.RollFlagsRule"), [{key: ROLL_FLAGS_KEY, label: sbsI18n("SBE.RollFlagsRule")}]),
    group("damage-type", sbsI18n("SBE.DamageTypes.Rule"), [{key: DAMAGE_TYPE_KEY, label: sbsI18n("SBE.DamageTypes.Rule")}]),
    group("suppress", sbsI18n("swade-better-effects.UI.Suppress_60b199879b"), [{key: SUPPRESS_KEY, label: sbsI18n("swade-better-effects.UI.Suppress_60b199879b")}]),
    ...Object.entries(DEFENSES).map(([key, {selector, label}]) => group(selector, label, [{key, label}])),
    group("light", sbsI18n("swade-better-effects.Light.Label"), [{key: LIGHT_KEY, label: sbsI18n("swade-better-effects.Light.Label")}]),
    group("sense", sbsI18n("swade-better-effects.Sense.Label"), [{key: SENSE_KEY, label: sbsI18n("swade-better-effects.Sense.Label")}]),
    group("add-item", sbsI18n("swade-better-effects.UI.AddItem_054bcbbe57"), [{key: ADD_ITEM_KEY, label: sbsI18n("swade-better-effects.UI.AddItem_054bcbbe57")}]),
    group("chat", sbsI18n("SBE.ChatBehaviour.Name"), [{key: CHAT_MESSAGE_KEY, label: sbsI18n("SBE.ChatBehaviour.Name")}]),
    group("regeneration", sbsI18n("SBE.Regeneration.Name"), [{key: REGENERATION_KEY, label: sbsI18n("SBE.Regeneration.Name")}]),
    group("application", sbsI18n("swade-better-effects.UI.Application_e7ad522ea3"), [{key: APPLICATION_KEY, label: sbsI18n("swade-better-effects.UI.Application_e7ad522ea3")}])
  ];
  return {global, other, better, all: [...global, ...other, ...better]};
}
