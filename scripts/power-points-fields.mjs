import {t} from "./i18n.mjs";
import {poolFilter} from "./power-points-data.mjs";

export function powerPoolFields(data) {
  const filter = poolFilter(data);
  const fields = document.createElement("div");
  fields.className = "sbe-power-point-fields";
  const flags = document.createElement("input");
  Object.assign(flags, {type: "text", value: filter.flags.join(", "), autocomplete: "off",
    placeholder: t("SBE.PowerPoints.AllPools"), ariaLabel: t("SBE.PowerPoints.EntryFlags")});
  flags.dataset.poolFlags = "";
  const label = document.createElement("label");
  const choice = document.createElement("input");
  Object.assign(choice, {type: "checkbox", checked: filter.choose});
  choice.dataset.choosePool = "";
  label.append(choice, t("SBE.PowerPoints.ChooseOne"));
  fields.append(flags, label);
  return fields;
}

export function readPoolFields(row) {
  return poolFilter({flags: row.querySelector("[data-pool-flags]").value, choose: row.querySelector("[data-choose-pool]").checked});
}
