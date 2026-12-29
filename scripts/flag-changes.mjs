import {bindConditions, flagMatcher, hasCondition, normalizeFlag, normalizeFlags, normalizePattern} from "./rules.mjs";
import {SUPPRESS_KEY} from "./constants.mjs";
import {effectLevelFlag} from "./effect-levels.mjs";
import {effectCounter} from "./counter-data.mjs";

export const MODIFY_FLAG_KEY = "sbe.modifyFlag";

const scope = "swade-better-effects";
const suppressionScopes = new WeakMap();
const noChanges = Object.freeze([]);
let nativeSuppressed = effect => !!effect.isSuppressed;
export function setNativeSuppressionGetter(getter) { nativeSuppressed = getter; }

// Share the graph only within a synchronous read or effect preparation phase.
// This keeps live changes to flags, equipment and duration visible on the next pass.
export function withSuppressionScope(actor, run) {
  if (!actor || suppressionScopes.has(actor)) return run();
  suppressionScopes.set(actor, {});
  try { return run(); }
  finally { suppressionScopes.delete(actor); }
}

export function scopedSuppression(actor, compute) {
  const state = suppressionScopes.get(actor);
  return state ? state.suppressed ??= compute() : compute();
}

export function scopedModifierSuppression(actor, compute) {
  const state = suppressionScopes.get(actor);
  if (!state) return compute();
  if (!Object.hasOwn(state, "modifierMatcher")) state.modifierMatcher = compute();
  return state.modifierMatcher;
}

export function effectFlags(effect) {
  const data = effect.flags?.[scope] ?? {};
  const excluded = new Set(normalizeFlags(data.excludedTags));
  const name = effectCounter(effect) === "wounds" ? "" : normalizeFlag(effect.name);
  return normalizeFlags([name, effectLevelFlag(effect), ...normalizeFlags(data.tags)]).filter(flag => !excluded.has(flag));
}

function available(effect) {
  return !(Object.hasOwn(effect, "active") && effect.active === false) && !effect.disabled && !effect.duration?.expired && !nativeSuppressed(effect);
}

function flagChanges(effect) {
  const changes = effect._source?.system?.changes ?? effect.system?.changes ?? [];
  if (!changes.some(change => change.key === MODIFY_FLAG_KEY || change.key === SUPPRESS_KEY)) return noChanges;
  const conditions = bindConditions(changes, effect.flags?.[scope]?.conditions);
  return changes.filter((change, index) => [MODIFY_FLAG_KEY, SUPPRESS_KEY].includes(change.key) &&
    conditions[index] !== null && !hasCondition(conditions[index]?.predicate))
    .flatMap(change => change.key === SUPPRESS_KEY
      ? suppressionFlags(change.value).map(flag => ({type: "subtract", flag, modifiersOnly: true}))
      : normalizeFlags(change.value).map(flag => ({type: change.type, flag})));
}

export function hasSuppressionRule(effect) {
  if (effect.disabled) return false;
  const changes = effect._source?.system?.changes ?? effect.system?.changes ?? [];
  return changes.some(change => change.key === SUPPRESS_KEY || change.key === MODIFY_FLAG_KEY && change.type === "subtract");
}

export function suppressionFlags(value) {
  return [...new Set((Array.isArray(value) ? value : String(value ?? "").split(","))
    .flatMap(entry => String(entry).split(",")).map(normalizePattern).filter(Boolean))].sort();
}

// The residual graph has no roots. Find its source strongly connected
// components with iterative DFS so long chains and cycles fit on the heap.
function sourceCycles(pending, outgoing, incoming) {
  const visited = new Set(), finished = [];
  for (const start of pending) {
    if (visited.has(start)) continue;
    const stack = [{node: start, edges: outgoing.get(start).values()}];
    visited.add(start);
    while (stack.length) {
      const {node, edges} = stack.at(-1);
      const {value: target, done} = edges.next();
      if (done) {
        stack.pop();
        finished.push(node);
      } else if (pending.has(target) && !visited.has(target)) {
        visited.add(target);
        stack.push({node: target, edges: outgoing.get(target).values()});
      }
    }
  }
  const ids = new Map(), components = [];
  while (finished.length) {
    const start = finished.pop();
    if (ids.has(start)) continue;
    const id = components.length;
    const members = [start];
    ids.set(start, id);
    for (const node of members) for (const source of incoming.get(node)) {
      if (ids.has(source)) continue;
      ids.set(source, id);
      members.push(source);
    }
    components.push(members);
  }
  return components.flatMap((members, id) => members.every(node => {
    for (const source of incoming.get(node)) if (ids.get(source) !== id) return false;
    return true;
  }) ? members : []);
}

function effectState(effects, grantsFlags = () => true) {
  const candidates = [...new Set(effects)].filter(available);
  const active = new Set(), suppressed = new Set();
  const changes = new Map();
  const suppressors = [];
  for (const effect of candidates) {
    if (!grantsFlags(effect)) continue;
    const rows = flagChanges(effect);
    if (!rows.length) continue;
    changes.set(effect, rows);
    if (rows.some(row => row.type === "subtract")) suppressors.push(effect);
  }
  if (!suppressors.length) return {active: new Set(candidates), suppressed, changes};
  const incoming = new Map(candidates.map(effect => [effect, new Set()]));
  const outgoing = new Map(candidates.map(effect => [effect, new Set()]));
  const effectsByFlag = new Map();
  for (const effect of candidates) for (const flag of effectFlags(effect)) {
    if (!effectsByFlag.has(flag)) effectsByFlag.set(flag, []);
    effectsByFlag.get(flag).push(effect);
  }
  const wildcardTargets = new Map();
  const targetsFor = flag => {
    if (!flag.includes("*")) return effectsByFlag.get(flag) ?? [];
    if (!wildcardTargets.has(flag)) {
      const match = flagMatcher(flag);
      const targets = new Set();
      for (const [tag, effects] of effectsByFlag) if (match(tag)) for (const effect of effects) targets.add(effect);
      wildcardTargets.set(flag, targets);
    }
    return wildcardTargets.get(flag);
  };
  for (const source of suppressors) for (const change of changes.get(source)) {
    if (change.type !== "subtract") continue;
    for (const target of targetsFor(change.flag)) {
      if (source === target) continue;
      outgoing.get(source).add(target); incoming.get(target).add(source);
    }
  }
  const pending = new Set(candidates);
  let roots = candidates.filter(node => !incoming.get(node).size);
  while (pending.size) {
    const removed = roots.length ? [...roots] : sourceCycles(pending, outgoing, incoming);
    if (roots.length) {
      for (const root of roots) { active.add(root); pending.delete(root); }
      for (const root of roots) for (const target of outgoing.get(root)) {
        if (!pending.delete(target)) continue;
        suppressed.add(target);
        removed.push(target);
      }
    } else {
      for (const node of removed) { suppressed.add(node); pending.delete(node); }
    }
    roots = [];
    for (const node of removed) for (const target of outgoing.get(node)) {
      if (pending.has(target) && incoming.get(target).delete(node) && !incoming.get(target).size) roots.push(target);
    }
  }
  return {active, suppressed, changes};
}

export function resolveEffectState(effects = [], {grantsFlags} = {}) {
  const {active, suppressed} = effectState(effects, grantsFlags);
  return {active, suppressed};
}

// Derive inherited flags without writing temporary additions or suppression to
// the actor. Suppressed effects supply neither their own flags nor their rules.
export function applyFlagChanges(flags, effects = []) {
  if (effects.length === 0) return normalizeFlags(flags);
  const add = [], remove = [];
  const {active, changes} = effectState(effects);
  for (const effect of active) {
    add.push(...effectFlags(effect));
    for (const change of changes.get(effect) ?? noChanges) {
      if (change.type === "add") add.push(change.flag);
      else if (change.type === "subtract" && !change.modifiersOnly) remove.push(change.flag);
    }
  }
  const removed = new Set(remove);
  return normalizeFlags([...flags, ...add]).filter(flag => !removed.has(flag));
}

export function suppressionMatcher(effects) {
  const candidates = Array.isArray(effects) ? effects : [...effects];
  if (!candidates.some(hasSuppressionRule)) return null;
  const {active, changes} = effectState(candidates);
  const patterns = new Set();
  for (const [effect, rows] of changes) {
    if (active.has(effect)) for (const change of rows) if (change.type === "subtract") patterns.add(change.flag);
  }
  if (!patterns.size) return null;
  const wildcards = [...patterns].filter(flag => flag.includes("*")).map(flagMatcher);
  return flag => patterns.has(flag) || wildcards.some(match => match(flag));
}

export function suppressesFlag(effects, flag) {
  return suppressionMatcher(effects)?.(normalizeFlag(flag)) ?? false;
}
