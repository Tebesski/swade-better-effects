import assert from "node:assert/strict";
import test from "node:test";
import {consumeCounterReceipts, counterState, effectCounter, nextCounter} from "../scripts/counter-data.mjs";
import {effectLevel, effectLevelFlag, effectLevelLimit, stackableEffect} from "../scripts/effect-levels.mjs";
import {effectFlags} from "../scripts/flag-changes.mjs";
import {MODULE_ID} from "../scripts/constants.mjs";

test("counter effects follow each actor's prepared maximum and current count", () => {
  const actor = {system: {wounds: {value: 2, max: 4}, fatigue: {value: 1, max: 2}}};
  const wound = {actor, name: "Wounded", flags: {[MODULE_ID]: {counter: "wounds", maxLevel: 1, level: 1}}};
  const fatigue = {actor, name: "Fatigued", flags: {[MODULE_ID]: {counter: "fatigue", maxLevel: 1, level: 1}}};
  assert.equal(effectCounter(wound), "wounds");
  assert.equal(effectLevelLimit(wound), 4);
  assert.equal(effectLevelLimit(fatigue), 2);
  assert.equal(effectLevel(wound), 2);
  assert.equal(stackableEffect(wound), true);
  assert.deepEqual(effectFlags(wound), ["wounded-2"]);
  actor.system.wounds.value = 0;
  assert.equal(effectLevelFlag(wound), "");
  actor.system.wounds.max = 1;
  assert.equal(stackableEffect(wound), false);
  assert.equal(counterState({system: {}}, "fatigue"), undefined);
});

test("adjustment respects capacity while allowing existing overflow to heal", () => {
  assert.equal(nextCounter({max: 3, value: 2}, {delta: 1}), 3);
  assert.equal(nextCounter({max: 3, value: 3}, {delta: 1}), 3);
  assert.equal(nextCounter({max: 3, value: 4}, {delta: -1}), 3);
  assert.equal(nextCounter({max: 3, value: 1}, {delta: -1}), 0);
  assert.equal(nextCounter({max: 2, value: 2}, {value: 0}), 0);
});

test("healing consumes a lingering contribution once without changing other counters", () => {
  const receipts = [{id: "first", wounds: 1, fatigue: 1}, {id: "second", wounds: 2}];
  consumeCounterReceipts(receipts, "wounds", 2);
  assert.deepEqual(receipts, [{id: "first", wounds: 1, fatigue: 1}, {id: "second", wounds: 0}]);
});
