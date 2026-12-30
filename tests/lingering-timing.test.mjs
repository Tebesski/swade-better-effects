import test from "node:test";
import assert from "node:assert/strict";
import {isApplicationTurn, lingeringBehaviours, lingeringCombatRound, lingeringRollState, scheduledLingeringRows} from "../scripts/lingering-effects.mjs";

test("Following turns skips the last actor's application turn across the round transition", () => {
  // The Combat document already points at round 2 while the end-turn event
  // still describes the last actor's turn in round 1.
  const combat = {id: "combat", round: 2, turn: 0};
  const actor = {id: "last"};
  const applied = {combat: "combat", combatant: "last", round: 1, turn: 3};
  assert.equal(isApplicationTurn(applied, combat, actor, {round: 1, turn: 3}), true);
  assert.equal(isApplicationTurn(applied, combat, actor, {round: 2, turn: 1}), false);
  assert.equal(isApplicationTurn(applied, combat, {id: "other"}, {round: 1, turn: 4}), false);
  assert.equal(isApplicationTurn({...applied, combat: null}, combat, actor, {round: 1, turn: 3}), false);
});

test("round schedules are relative to application, including an end event during the next combat round", () => {
  const applied = {combat: "combat", round: 6};
  assert.equal(lingeringCombatRound(applied, {}, "combat", 6), 1);
  assert.equal(lingeringCombatRound(applied, {}, "combat", 7), 2);
  assert.equal(lingeringCombatRound(applied, {}, "another", 8), null);
  assert.equal(lingeringCombatRound(null, {}, "combat", 6), 1);
  assert.equal(lingeringCombatRound(null, {combatId: "combat", firstRound: 6}, "combat", 7), 2);
});

test("only application fires round-one start rows and each row can fire once", () => {
  const id = n => `b${String(n).padStart(16, "0")}`;
  const rows = [{id: id(1), type: "message", round: 1, timing: "start"},
    {id: id(2), type: "macro", round: 1, timing: "end"}, {id: id(3), type: "message", round: 2, timing: "start"},
    {id: id(4), type: "roll", round: null, timing: "end"}, {id: id(5), type: "message", round: 2, timing: "start"}];
  const config = {enabled: true, behaviours: rows};
  assert.deepEqual(scheduledLingeringRows(config, {}, 1, "start"), []);
  assert.deepEqual(scheduledLingeringRows(config, {}, 1, "start", true), [rows[0]]);
  assert.deepEqual(scheduledLingeringRows(config, {}, 1, "end"), [rows[1]]);
  assert.deepEqual(scheduledLingeringRows(config, {}, 2, "start"), [rows[2], rows[4]]);
  assert.deepEqual(scheduledLingeringRows(config, {[id(3)]: true}, 2, "start"), [rows[4]]);
  assert.deepEqual(scheduledLingeringRows({...config, enabled: false}, {}, 2, "start"), []);
});

test("legacy roll state stays readable and independently scheduled requests use separate state", () => {
  let lingering = {enabled: true, trait: "vigor", followingTurns: false};
  const id = "b0123456789abcdef";
  const states = {lingeringState: {requestId: "old"}, [`lingeringRequests.${id}`]: {requestId: "new"}};
  const effect = {getFlag: (_scope, key) => key === "lingering" ? lingering : states[key]};
  const [legacy] = lingeringBehaviours(lingering);
  assert.deepEqual(legacy, {...lingering, id: "legacy", type: "roll", round: null});
  assert.deepEqual(lingeringRollState(effect, {}), states.lingeringState);
  lingering = {enabled: true, behaviours: [legacy, {id, type: "roll", round: 2, timing: "start"}]};
  assert.deepEqual(lingeringRollState(effect, {}), states.lingeringState);
  assert.deepEqual(lingeringRollState(effect, {behaviourId: id}), states[`lingeringRequests.${id}`]);
  lingering.behaviours.pop();
  assert.equal(lingeringRollState(effect, {behaviourId: id}), undefined);
});
