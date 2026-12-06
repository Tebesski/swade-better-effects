import {APPLICATION_KEY, MODULE_ID} from "./constants.mjs";
import {APPLICATION_CONDITIONS} from "./application-data.mjs";
import {configureApplication, validateApplication} from "./application-config.mjs";

const marker = "combatAbility";
const escape = value => foundry.utils.escapeHTML(value);
const supplyTypes = ["swade-better-combat.ammunition", "gear", "consumable"];

export async function openCombatAbilities(item) {
  if (!item?.isOwner) return;
  const defensive = ["armor", "shield"].includes(item.type);
  const supply = supplyTypes.includes(item.type);
  const charge = supply && item.system.subtype === "charge";
  const powered = !!item.getFlag("swade-better-combat", "equipment")?.powered;
  const title = item.name + " · Combat abilities";
  while (item.isOwner) {
    const entries = item.effects.filter(effect => effect.getFlag(MODULE_ID, marker));
    const content = entries.length
      ? '<label class="form-group"><span>Ability</span><select name="ability">' + entries.map(effect => {
        const rule = effect._source.system.changes[0]?.value;
        const status = rule?.enabled === false || effect.disabled ? " · Off" : "";
        const trigger = APPLICATION_CONDITIONS[rule?.condition] ?? "";
        return '<option value="' + escape(effect.id) + '">' + escape([effect.name, trigger].filter(Boolean).join(" · ") + status) + '</option>';
      }).join("") + '</select></label>'
      : '<p class="hint">Add an ability to choose when it triggers and what it does.</p>';
    const action = (key, label) => ({action: key, label, callback: (_event, button) => ({key, id: button.form.elements.ability?.value})});
    const selected = await foundry.applications.api.DialogV2.wait({window: {title},
      classes: ["sbe-app", "standard-form"], position: {width: 460}, content, rejectClose: false,
      buttons: [action("add", "Add ability"), ...(entries.length ? [action("edit", "Edit"), action("remove", "Remove")] : []),
        {action: "done", label: "Done", callback: () => false}]});
    if (!selected) return;
    const effect = entries.find(entry => entry.id === selected.id);
    if (selected.key === "remove") {
      await effect?.delete();
      continue;
    }
    const previous = selected.key === "edit" && effect?._source.system.changes[0]?.value;
    const rule = await configureApplication(previous ? {...previous, name: effect.name} : null, item.actor,
      {combat: true, defensive, supply, charge, powered});
    if (!rule) continue;
    try {
      if (!rule.name) throw new Error("Enter an ability name.");
      await validateApplication(rule);
      const existing = selected.key === "edit" ? effect : null;
      const changes = [{key: APPLICATION_KEY, type: "add", value: rule}, ...(existing?._source.system.changes.slice(1) ?? [])];
      if (existing) await existing.update({name: rule.name, "system.changes": changes});
      else await item.createEmbeddedDocuments("ActiveEffect", [{name: rule.name, img: item.img, type: "base", transfer: false,
        system: {changes}, flags: {[MODULE_ID]: {[marker]: true}}}]);
    } catch (error) {
      ui.notifications.error(error.message, {console: true});
    }
  }
}
