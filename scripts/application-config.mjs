import {t as sbsI18n} from "./i18n.mjs";
import {TEMPLATE} from "./constants.mjs";
import {APPLICATION_BEHAVIOURS, APPLICATION_CONDITIONS, APPLICATION_RECIPIENTS} from "./application-data.mjs";
import {catalogFlags} from "./flags.mjs";
import {bindFlagSuggestions} from "../../swade-better-setting/scripts/flag-suggestions.mjs";
import {mountOutcomeEffect, resolveOutcomeEffect} from "./lingering-config.mjs";
import {buildRollRequest} from "./requests.mjs";
import {normalizeFlag, normalizeFlags} from "./rules.mjs";

const powers = () => game.modules.get("swade-better-powers")?.api;
const templates = () => game.modules.get("swade-better-templates")?.api;
export async function resolveApplicationItem(uuid, user = game.user) {
  if (typeof uuid !== "string" || !uuid.trim()) return null;
  const item = await foundry.utils.fromUuid(uuid.trim()).catch(() => null);
  return item?.documentName === "Item" && item.testUserPermission(user, "LIMITED") ? item : null;
}

function mountItemField(form, name, accepts, onItem) {
  const input = form.elements[name];
  const group = input.closest(".form-group");
  const refresh = async () => {
    const value = input.value;
    onItem?.(null);
    const doc = await resolveApplicationItem(value);
    if (value === input.value && doc && accepts(doc)) onItem?.(doc);
  };
  group.addEventListener("dragover", event => event.preventDefault());
  group.addEventListener("drop", async event => {
    event.preventDefault();
    event.stopPropagation();
    const {uuid} = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
    const item = await resolveApplicationItem(uuid);
    if (!item || !accepts(item)) return ui.notifications.warn("Drop an item configured for this behavior.");
    input.value = item.uuid;
    await refresh();
  });
  input.addEventListener("change", refresh);
  void refresh();
}

export async function resolveApplicationMacro(uuid) {
  if (typeof uuid !== "string" || !uuid.trim()) return null;
  const macro = await foundry.utils.fromUuid(uuid.trim()).catch(() => null);
  return macro?.documentName === "Macro" && macro.canExecute ? macro : null;
}

function mountMacroField(form) {
  const drop = form.querySelector('[data-behaviour="macro"]');
  const input = form.elements.macroUuid;
  const link = drop.querySelector("button");
  const refresh = async () => {
    const uuid = input.value;
    const macro = await resolveApplicationMacro(uuid);
    if (!drop.isConnected || uuid !== input.value) return;
    link.hidden = !macro;
    if (!macro) return;
    link.querySelector("img").src = macro.img;
    link.querySelector("span").textContent = macro.name;
    link.onclick = () => macro.sheet.render({force: true});
  };
  drop.addEventListener("dragover", event => event.preventDefault());
  drop.addEventListener("drop", async event => {
    event.preventDefault(); event.stopPropagation();
    const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
    const macro = data.type === "Macro" ? await resolveApplicationMacro(data.uuid) : null;
    if (!macro) return ui.notifications.warn(sbsI18n("swade-better-effects.UI.Dropamacroyoucanexecute_2d961bf042"));
    input.value = macro.uuid;
    await refresh();
  });
  input.addEventListener("change", refresh);
  void refresh();
}

export async function configureApplication(data, actor, {combat = false, defensive = false, supply = false, charge = false, powered = false} = {}) {
  const rule = {behaviour: "note", recipient: defensive ? "source" : "target", condition: defensive ? "hit" : "attack", wounds: 1,
    trait: "vigor", tn: 4, chargedOnly: charge || powered, ...data};
  const behaviours = {...APPLICATION_BEHAVIOURS};
  if (!powers()?.combatModifierOptions && rule.behaviour !== "modifier") delete behaviours.modifier;
  if (!templates()?.placeTemplate && rule.behaviour !== "template") delete behaviours.template;
  if (defensive || supply) delete behaviours.macro;
  const conditions = Object.fromEntries(Object.entries(APPLICATION_CONDITIONS)
    .filter(([key]) => charge || ["hit", "damage-taken"].includes(key) === defensive));
  const traits = [...Object.values(CONFIG.SWADE.attributes).map(attribute => game.i18n.localize(attribute.long)),
    ...(actor?.items?.filter(item => item.type === "skill").map(item => item.name) ?? [])];
  const content = await foundry.applications.handlebars.renderTemplate(`${TEMPLATE}/application-rule.hbs`, {
    rule, traits, flags: normalizeFlags(rule.flags).join(", "), effectUuid: rule.effectUuid,
    behaviours, recipients: APPLICATION_RECIPIENTS, conditions, combat, defensive, supply
  });
  return foundry.applications.api.DialogV2.prompt({
    window: {title: sbsI18n("swade-better-effects.UI.Application_e7ad522ea3")}, classes: ["sbe-app"], position: {width: 480}, content, rejectClose: false,
    render: (_event, app) => {
      const form = app.element.querySelector("form");
      const fields = form.elements;
      const refresh = () => {
        for (const group of form.querySelectorAll("[data-behaviour]")) group.hidden = group.dataset.behaviour !== fields.behaviour.value;
        const recipients = ["request", "effect", "modifier"].includes(fields.behaviour.value);
        form.querySelector("[data-recipient]").hidden = !recipients;
        form.querySelector("[data-wounds]").hidden = fields.condition.value !== "wounds";
        fields.wounds.disabled = fields.condition.value !== "wounds";
        fields.wounds.required = fields.condition.value === "wounds";
        fields.note.required = fields.behaviour.value === "note";
        fields.trait.required = fields.behaviour.value === "request";
        fields.tn.disabled = fields.behaviour.value !== "request";
        fields.macroUuid.required = fields.behaviour.value === "macro";
        fields.modifierUuid.required = fields.modifierKey.required = fields.behaviour.value === "modifier";
        fields.templateUuid.required = fields.behaviour.value === "template";
      };
      fields.behaviour.addEventListener("change", refresh);
      fields.condition.addEventListener("change", refresh);
      bindFlagSuggestions(fields.flags, catalogFlags, {multiple: true, normalize: normalizeFlag});
      mountOutcomeEffect(form, form);
      mountMacroField(form);
      let selected = rule.modifierKey;
      mountItemField(form, "modifierUuid", item => item.type === "power", item => {
        const choices = powers()?.combatModifierOptions?.(item) ?? [];
        fields.modifierKey.replaceChildren(new Option("Choose a modifier option", ""), ...choices.map(({key, label}) => new Option(label, key)));
        fields.modifierKey.value = choices.some(({key}) => key === selected) ? selected : "";
        if (item) selected = fields.modifierKey.value;
      });
      fields.modifierKey.addEventListener("change", () => { selected = fields.modifierKey.value; });
      mountItemField(form, "templateUuid", item => !!templates()?.readCastAutomation(item).shapes.length);
      refresh();
    },
    ok: {label: sbsI18n("swade-better-effects.UI.SaveApplication_168097d17a"), callback: (_event, button) => {
      const form = button.form;
      const {behaviour, recipient, condition, wounds, note, trait, tn, flags, removeOnUse, macroUuid,
        name, enabled, chargedOnly, modifierUuid, modifierKey, templateUuid} = form.elements;
      const result = {behaviour: behaviour.value, recipient: recipient.value, condition: condition.value,
        flags: normalizeFlags(flags.value), removeOnUse: !!removeOnUse?.checked};
      if (combat) Object.assign(result, {name: name.value.trim(), enabled: enabled.checked, chargedOnly: chargedOnly.checked});
      if (condition.value === "wounds") result.wounds = Number(wounds.value);
      if (behaviour.value === "note") result.note = note.value.trim();
      else if (behaviour.value === "request") {
        buildRollRequest({trait: trait.value, tn: tn.value});
        result.trait = trait.value.trim();
        result.tn = tn.value === "" ? 4 : Number(tn.value);
      } else if (behaviour.value === "effect") result.effectUuid = form.querySelector('[data-field="effect"]').value;
      else if (behaviour.value === "modifier") Object.assign(result, {modifierUuid: modifierUuid.value.trim(), modifierKey: modifierKey.value});
      else if (behaviour.value === "template") result.templateUuid = templateUuid.value.trim();
      else result.macroUuid = macroUuid.value.trim();
      return result;
    }}
  });
}

export async function validateApplication(rule) {
  if (!Object.hasOwn(APPLICATION_BEHAVIOURS, rule?.behaviour) || !Object.hasOwn(APPLICATION_CONDITIONS, rule?.condition)
    || !Object.hasOwn(APPLICATION_RECIPIENTS, rule?.recipient)) throw new Error(sbsI18n("swade-better-effects.UI.ConfigureeachApplicationrulebeforesaving_ad2ee88ddd"));
  if (rule.condition === "wounds" && (!Number.isSafeInteger(rule.wounds) || rule.wounds < 1)) throw new Error(sbsI18n("swade-better-effects.UI.Enterapositivewholenumberof_3588200df1"));
  if (rule.behaviour === "note" && !rule.note?.trim()) throw new Error(sbsI18n("swade-better-effects.UI.EnteranApplicationnote_96626ef6ed"));
  if (rule.behaviour === "request") buildRollRequest(rule);
  if (rule.behaviour === "effect" && !await resolveOutcomeEffect(rule.effectUuid)) throw new Error(sbsI18n("swade-better-effects.UI.Linkanaccessibleeffecttothe_55226f9ce7"));
  if (rule.behaviour === "macro" && !await resolveApplicationMacro(rule.macroUuid)) throw new Error(sbsI18n("swade-better-effects.UI.Linkamacroyoucanexecute_106300c507"));
  if (rule.behaviour === "modifier") {
    const power = await resolveApplicationItem(rule.modifierUuid);
    if (!powers()?.combatModifierOptions?.(power).some(({key}) => key === rule.modifierKey))
      throw new Error("Choose a Better Powers modifier option that applies an effect.");
  }
  if (rule.behaviour === "template") {
    const item = await resolveApplicationItem(rule.templateUuid);
    if (!item || !templates()?.readCastAutomation(item).shapes.length) throw new Error("Link an item with a Better Templates shape.");
  }
}
