import test from "node:test";
import assert from "node:assert/strict";
import {applicationMatches} from "../scripts/application-data.mjs";

test("combat abilities distinguish attempts, applied damage, and incoming triggers", () => {
  assert.equal(applicationMatches({condition: "attempt"}, {attempt: true, attack: false}), true);
  assert.equal(applicationMatches({condition: "attack"}, {attempt: true, attack: false}), false);
  assert.equal(applicationMatches({condition: "damage"}, {shaken: true, wounds: 0}), true);
  assert.equal(applicationMatches({condition: "damage"}, {shaken: false, wounds: 0}), false);
  assert.equal(applicationMatches({condition: "hit"}, {incoming: "damage-taken"}), false);
  assert.equal(applicationMatches({condition: "hit", chargedOnly: true}, {incoming: "hit", charged: false}), false);
  assert.equal(applicationMatches({condition: "hit", chargedOnly: true, enabled: false}, {incoming: "hit", charged: true}), false);
  assert.equal(applicationMatches({condition: "hit", chargedOnly: true}, {incoming: "hit", charged: true}), true);
});

test("Applications distinguish hits, newly applied Shaken, and wounds after soak", () => {
  assert.equal(applicationMatches({condition: "attack"}, {attack: true}), true);
  assert.equal(applicationMatches({condition: "attack"}, {shaken: true, wounds: 2}), false);
  assert.equal(applicationMatches({condition: "shaken"}, {shaken: true, wounds: 0}), true);
  assert.equal(applicationMatches({condition: "shaken"}, {shaken: false, wounds: 2}), false);
  const wounds = {condition: "wounds", wounds: 2};
  assert.equal(applicationMatches(wounds, {wounds: 1}), false);
  assert.equal(applicationMatches(wounds, {wounds: 2}), true);
  assert.equal(applicationMatches(wounds, {wounds: 3}), true);
  assert.equal(applicationMatches({...wounds, wounds: 0}, {wounds: 3}), false);
});
