import {emptyPredicate, hasCondition, normalizePattern} from "./rules.mjs";

export const defensePatterns = value => [...new Set(String(value ?? "").split(",").map(normalizePattern).filter(Boolean))];

const isRollFlag = node => node.op === "flag" && node.source === "roll";
const isFlagList = node => isRollFlag(node) || (node.op === "any" && node.children.length && node.children.every(isRollFlag))
  || (node.op === "all" && node.children.length === 1 && isRollFlag(node.children[0]));

export function splitDefensePredicate(predicate) {
  const simple = isFlagList(predicate) ? predicate : predicate.op === "all" ? predicate.children.find(isFlagList) : undefined;
  const flags = simple ? (simple.children ?? [simple]).map(node => node.flag).join(", ") : "";
  const remaining = simple && simple !== predicate ? predicate.children.filter(node => node !== simple) : [];
  const advanced = !simple ? predicate : remaining.length === 1 ? remaining[0] : {op: "all", children: remaining};
  return {defenseFlags: flags, predicate: advanced, unfilteredDefense: !hasCondition(predicate)};
}

export function defensePredicate(value, advanced = emptyPredicate()) {
  const children = defensePatterns(value).map(flag => ({op: "flag", source: "roll", flag}));
  if (!children.length) return advanced;
  const flags = {op: "any", children};
  return hasCondition(advanced) ? {op: "all", children: [flags, advanced]} : flags;
}
