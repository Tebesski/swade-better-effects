import {t as sbsI18n} from "./i18n.mjs";
export const APPLICATION_BEHAVIOURS = {get note() { return sbsI18n("swade-better-effects.UI.Note_d8da2c49df"); }, get request() { return sbsI18n("swade-better-effects.UI.RequestRoll_f3e4f31128"); }, get effect() { return sbsI18n("swade-better-effects.UI.ApplyEffect_5b84c767f1"); }, get macro() { return sbsI18n("swade-better-effects.UI.ExecuteMacro_d3d8ff34d0"); }, modifier: "Apply power modifier effects", template: "Offer template placement"};
export const APPLICATION_CONDITIONS = {attempt: "On attack", get attack() { return sbsI18n("swade-better-effects.UI.SuccessfulAttack_16787485eb"); }, damage: "On dealing damage", get shaken() { return sbsI18n("swade-better-effects.UI.Shakenapplied_afe06dfb39"); }, get wounds() { return sbsI18n("swade-better-effects.UI.Woundsapplied_fcf8e1f7f0"); }, hit: "When hit", "damage-taken": "When taking damage"};
export const APPLICATION_RECIPIENTS = {get target() { return sbsI18n("swade-better-effects.UI.Target_978354db0c"); }, get source() { return sbsI18n("swade-better-effects.UI.Source_0e570ca6fa"); }, get both() { return sbsI18n("swade-better-effects.UI.Both_b6c1d862f9"); }};

export function applicationMatches(rule, event) {
  if (rule.enabled === false || rule.chargedOnly && !event.charged) return false;
  if (rule.condition === "attempt") return event.attempt === true;
  if (rule.condition === "attack") return event.attack === true;
  if (rule.condition === "damage") return event.shaken === true || event.wounds > 0;
  if (rule.condition === "hit" || rule.condition === "damage-taken") return event.incoming === rule.condition;
  if (rule.condition === "shaken") return event.shaken === true;
  return rule.condition === "wounds" && Number.isSafeInteger(rule.wounds) && rule.wounds >= 1 && event.wounds >= rule.wounds;
}

export const damageConditions = ["damage", "shaken", "wounds"];
