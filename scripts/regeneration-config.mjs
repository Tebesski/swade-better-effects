import {normalizePattern} from "./rules.mjs";
import {t} from "./i18n.mjs";

export const regenerationText = key => t(`SBE.Regeneration.${key}`);
const units = {rounds: "Rounds", minutes: "Minutes", hours: "Hours"};

export function regenerationConfig(data = {}) {
  const modifier = Number(data.modifier ?? 0);
  const duration = Number(data.duration ?? 5);
  const unit = data.unit ?? "rounds";
  if (!Number.isSafeInteger(modifier) || !Number.isSafeInteger(duration) || duration < 1 || !Object.hasOwn(units, unit)) {
    throw new Error(regenerationText("Invalid"));
  }
  const flags = [...new Set(String(data.flags ?? "").split(",").map(normalizePattern).filter(Boolean))];
  return {modifier, removeShaken: data.removeShaken === true, whileIncapacitated: data.whileIncapacitated !== false,
    flags, duration, unit};
}

export function configureRegeneration(data) {
  const rule = regenerationConfig(data);
  const content = document.createElement("div");
  const number = (value, min) => Object.assign(document.createElement("input"), {type: "number", defaultValue: value, step: "1",
    ...(min == null ? {} : {min, required: true})});
  const checkbox = checked => Object.assign(document.createElement("input"), {type: "checkbox", defaultChecked: checked});
  function field(key, name, control) {
    const group = document.createElement("div");
    group.className = "form-group";
    const label = document.createElement("label");
    label.textContent = regenerationText(key);
    control.id = `sbe-regeneration-${foundry.utils.randomID()}`;
    control.name = name;
    label.htmlFor = control.id;
    const fields = document.createElement("div");
    fields.className = "form-fields";
    fields.append(control);
    group.append(label, fields);
    content.append(group);
    return {group, fields};
  }
  field("Modifier", "modifier", number(rule.modifier));
  field("RemoveShaken", "removeShaken", checkbox(rule.removeShaken));
  field("WhileIncapacitated", "whileIncapacitated", checkbox(rule.whileIncapacitated));
  const flags = Object.assign(document.createElement("input"), {type: "text", defaultValue: rule.flags.join(", "),
    placeholder: "damage-fire, silver", autocomplete: "off"});
  const {group} = field("SuppressionFlags", "flags", flags);
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = regenerationText("FlagHint");
  group.append(hint);
  const {fields} = field("SuppressionDuration", "duration", number(rule.duration, "1"));
  const unit = document.createElement("select");
  unit.name = "unit";
  unit.setAttribute("aria-label", regenerationText("SuppressionDuration"));
  for (const [value, key] of Object.entries(units)) {
    const selected = value === rule.unit;
    unit.add(new Option(regenerationText(key), value, selected, selected));
  }
  fields.append(unit);
  return foundry.applications.api.DialogV2.prompt({
    classes: ["sbe-app"], window: {title: regenerationText("Configure")}, position: {width: 500},
    content, rejectClose: false,
    ok: {label: game.i18n.localize("Save"), callback: (_event, button) => {
      const {modifier, removeShaken, whileIncapacitated, flags, duration, unit} = button.form.elements;
      return regenerationConfig({modifier: modifier.value, removeShaken: removeShaken.checked,
        whileIncapacitated: whileIncapacitated.checked, flags: flags.value, duration: duration.value, unit: unit.value});
    }}
  });
}
