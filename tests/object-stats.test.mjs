import test from "node:test";
import assert from "node:assert/strict";
import {MODULE_ID} from "../scripts/constants.mjs";
import {changeSignature} from "../scripts/rules.mjs";

globalThis.foundry = {applications: {api: {ApplicationV2: class {}, HandlebarsApplicationMixin: Base => Base}}};
const {resolveObjectStats} = await import("../scripts/object-stats.mjs");

const integrity = (value, type = "add") => ({key: "sbe.integrity", type, value});
const hardness = (value, type = "add") => ({key: "sbe.hardness", type, value});
const limits = {max: 3, hardness: 8};

function effect(changes, {active = true, predicate, flags = {}} = {}) {
  return {active, flags: {[MODULE_ID]: {...flags, conditions: predicate && changes.map(change => ({
    signature: changeSignature(change), predicate
  }))}}, _source: {system: {changes}}};
}

test("active effects on the item adjust its limits in priority order", () => {
  const item = {effects: [
    effect([integrity("2"), hardness("1")]),
    effect([hardness("2", "multiply"), {key: "system.stats.toughness.armor", type: "add", value: "4"}]),
    effect([integrity("30"), hardness("40")], {active: false})
  ]};
  assert.deepEqual(resolveObjectStats(item, limits), {max: 5, hardness: 17});
  assert.deepEqual(limits, {max: 3, hardness: 8});
  item.effects.push(effect([integrity("0", "override"), hardness("-2", "override")]));
  assert.deepEqual(resolveObjectStats(item, limits), {max: 1, hardness: 0});
});

test("object stat conditions use the item's owner and can scale with effect level", t => {
  const previous = globalThis.Roll;
  t.after(() => { globalThis.Roll = previous; });
  globalThis.Roll = {safeEval: formula => { assert.equal(formula, "2 * 2"); return 4; }};
  const actor = {documentName: "Actor", system: {}, flags: {[MODULE_ID]: {tags: ["reinforced"]}}};
  const item = {actor, effects: [
    effect([integrity("@level * 2")], {predicate: {op: "flag", source: "actor", flag: "reinforced"},
      flags: {level: 2, maxLevel: 3}}),
    effect([hardness("50")], {predicate: {op: "not", child: {op: "flag", source: "roll", flag: "acid"}}})
  ]};
  assert.deepEqual(resolveObjectStats(item, limits), {max: 7, hardness: 8});
  delete actor.flags[MODULE_ID].tags;
  assert.equal(resolveObjectStats(item, limits), limits);
});
