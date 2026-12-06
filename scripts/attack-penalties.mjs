import {ATTACK_RANGE_FLAGS} from "./attack-range.mjs";

export function firingAction(item, {action, sbsTargetingAction, flavour} = {}) {
  if (item?.type !== "weapon") return;
  const actions = item.system.actions?.additional;
  const key = sbsTargetingAction ?? action;
  const entry = actions?.[key] ?? (flavour && Object.values(actions ?? {}).find(candidate => candidate.name === flavour));
  if (entry?.type === "trait" && Number(entry.resourcesUsed ?? entry.shotsUsed) > 0) return entry;
}

export function isActionRecoil(action, modifier) {
  return !!action && modifier.label === action.name && Number(modifier.value) < 0
    && Number(modifier.value) === Number(action.modifier);
}

export function attackPenaltyFlags(modifier) {
  if (!(Number(modifier.value) < 0)) return [];
  const label = String(modifier.label ?? "");
  const local = key => globalThis.game?.i18n?.localize(key);
  const matches = key => label === key || label === local(key);
  const band = ATTACK_RANGE_FLAGS.find(flag => {
    const name = flag.split("-")[0];
    const key = globalThis.CONFIG?.SWADE?.rollModifiers?.range?.modifiers?.[name]?.label
      ?? `SWADE.Range.${name[0].toUpperCase()}${name.slice(1)}`;
    return matches(key) || label.toLowerCase() === `${name} range`;
  });
  if (band) return [band, "range-penalty"];
  if (["SWADE.Recoil", "SWADETOOLS.Recoil", "swade-better-combat.Recoil"].some(matches)
    || label.toLowerCase() === "recoil") return ["recoil"];
  return [];
}
