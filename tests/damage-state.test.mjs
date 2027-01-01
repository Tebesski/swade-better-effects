import test from "node:test";
import assert from "node:assert/strict";
import {applyDamageWounds, damageChange, damageState, restoreDamageState} from "../scripts/damage-state.mjs";

test("applying wounds falls back to SWADE when Better Combat lacks its wound API", async t => {
  const previous = globalThis.game;
  t.after(() => { globalThis.game = previous; });
  const api = {};
  globalThis.game = {modules: new Map([["swade-better-combat", {api}]])};
  const updates = [];
  const actor = {system: {wounds: {value: 0, max: 3}}, async update(changes) { updates.push(changes); }};
  const token = {uuid: "Scene.Test.Token.Test"};
  await applyDamageWounds(actor, token, 2);
  assert.deepEqual(updates, [{"system.wounds.value": 2}]);
  let delegated;
  api.applyWounds = (...args) => { delegated = args; };
  const options = {test: true};
  await applyDamageWounds(actor, token, 1, options);
  assert.deepEqual(delegated, [actor, token, 1, options]);
  assert.equal(updates.length, 1);
});

test("reverting a hit removes its later Incapacitation effects and standing cost", async t => {
  const previous = globalThis.game;
  t.after(() => { globalThis.game = previous; });
  const scope = "swade-better-combat";
  const effects = new Map();
  const add = (id, flags) => effects.set(id, {id, flags: {[scope]: flags}});
  add("older-injury", {injury: {damageApplicationId: "other"}});
  add("older-standing", {positionalEffect: "stood"});
  globalThis.game = {modules: new Map([[scope, {api: {async waitForDamageRecovery() {
    add("injury", {injury: {damageApplicationId: "hit"}});
    add("bleeding", {damageApplicationId: "hit"});
    add("stood", {positionalEffect: "stood", damageApplicationId: "hit"});
  }}}]])};
  const actor = {
    uuid: "Actor.test", system: {wounds: {value: 3}},
    effects: {get: id => effects.get(id), [Symbol.iterator]: () => effects.values()},
    async update(changes, options) {
      assert.equal(options.revertingDamage, true);
      this.system.wounds.value = changes["system.wounds.value"];
    },
    async deleteEmbeddedDocuments(_type, ids, options) {
      assert.equal(options.revertingDamage, true);
      ids.forEach(id => effects.delete(id));
    }
  };
  await restoreDamageState(actor, {actorUuid: actor.uuid, applicationId: "hit",
    wounds: {before: 0, after: 3}, effects: [], combatants: []});
  assert.equal(actor.system.wounds.value, 0);
  assert.deepEqual([...effects.keys()], ["older-injury", "older-standing"]);
});

test("reverting a hit restores its wounds and removes its Shaken effect without removing an unrelated effect", async t => {
  const previous = {CONFIG: globalThis.CONFIG, game: globalThis.game};
  t.after(() => Object.assign(globalThis, previous));
  globalThis.CONFIG = {specialStatusEffects: {DEFEATED: "dead"}};
  globalThis.game = {combats: []};
  const effects = new Map();
  const actor = {
    uuid: "Actor.test", system: {wounds: {value: 1}},
    effects: {get: id => effects.get(id), [Symbol.iterator]: () => effects.values()},
    async update(changes) { this.system.wounds.value = changes["system.wounds.value"]; },
    async deleteEmbeddedDocuments(_type, ids) { ids.forEach(id => effects.delete(id)); }
  };
  const baseline = damageState(actor);
  assert.equal(damageChange(actor, baseline), undefined);
  actor.system.wounds.value = 3;
  effects.set("hit", {id: "hit", statuses: new Set(["shaken"]), _source: {disabled: false}});
  const hit = damageChange(actor, baseline);
  effects.set("other", {id: "other", statuses: new Set(["distracted"]), _source: {disabled: false}});
  actor.system.wounds.value = 2;
  await assert.rejects(restoreDamageState(actor, hit), /damage state changed/);
  assert.ok(effects.has("hit"));
  actor.system.wounds.value = 3;
  await restoreDamageState(actor, hit);
  assert.equal(actor.system.wounds.value, 1);
  assert.deepEqual([...effects.keys()], ["other"]);
});

test("damage undo recreates a deleted status under its original ID", async t => {
  const previous = {CONFIG: globalThis.CONFIG, game: globalThis.game};
  t.after(() => Object.assign(globalThis, previous));
  globalThis.CONFIG = {specialStatusEffects: {DEFEATED: "dead"}};
  globalThis.game = {combats: []};
  const source = {_id: "stun", name: "Temporary incapacitation", statuses: ["incapacitated"], disabled: false};
  const effects = new Map();
  const add = data => effects.set(data._id, {id: data._id, statuses: new Set(data.statuses), _source: data});
  const actor = {
    uuid: "Actor.test", system: {wounds: {value: 0}},
    effects: {get: id => effects.get(id), [Symbol.iterator]: () => effects.values()},
    async createEmbeddedDocuments(_type, sources, options) {
      assert.equal(options.keepId, true);
      for (const data of sources) add(data);
    }
  };
  add(source);
  const before = damageState(actor);
  effects.delete(source._id);
  const undo = damageChange(actor, before);
  assert.equal(undo.effects[0].after, null);
  await restoreDamageState(actor, undo);
  assert.deepEqual(effects.get(source._id)._source, source);
});

test("damage undo resumes after Wounds were restored and Defeated was cleared independently", async t => {
  const previous = {CONFIG: globalThis.CONFIG, game: globalThis.game, foundry: globalThis.foundry};
  t.after(() => Object.assign(globalThis, previous));
  globalThis.CONFIG = {specialStatusEffects: {DEFEATED: "dead"}};
  globalThis.game = {combats: []};
  const effects = new Map();
  const actor = {
    uuid: "Actor.test", system: {wounds: {value: 1}},
    effects: {get: id => effects.get(id), [Symbol.iterator]: () => effects.values()},
    async update() { assert.fail("Wounds were already restored"); },
    async deleteEmbeddedDocuments(_type, ids) {
      for (const id of ids) assert.ok(effects.delete(id), `Already deleted: ${id}`);
    }
  };
  const combatant = {uuid: "Combat.test.Combatant.test", actor, defeated: false,
    flags: {"swade-better-combat": {}}};
  globalThis.game.combats = [{combatants: [combatant]}];
  globalThis.foundry = {utils: {fromUuidSync: id => id === combatant.uuid ? combatant : undefined}};
  const before = damageState(actor);
  for (const [id, status] of [["dead000000000000", "dead"], ["incap", "incapacitated"], ["shaken", "shaken"]]) {
    effects.set(id, {id, statuses: new Set([status]), _source: {disabled: false}});
  }
  actor.system.wounds.value = 3;
  combatant.defeated = true;
  combatant.flags["swade-better-combat"].incapacityDefeat = true;
  const hit = damageChange(actor, before);
  actor.system.wounds.value = 1;
  effects.delete("dead000000000000");
  combatant.defeated = false;
  combatant.flags["swade-better-combat"].incapacityDefeat = false;
  await restoreDamageState(actor, hit);
  assert.equal(effects.size, 0);
});

test("damage undo retries the remaining deletions after Defeated disappears mid-write", async t => {
  const previous = {CONFIG: globalThis.CONFIG, game: globalThis.game};
  t.after(() => Object.assign(globalThis, previous));
  globalThis.CONFIG = {specialStatusEffects: {DEFEATED: "dead"}};
  globalThis.game = {combats: []};
  const effects = new Map(), attempts = [];
  const actor = {
    uuid: "Actor.test", system: {wounds: {value: 0}},
    effects: {get: id => effects.get(id), [Symbol.iterator]: () => effects.values()},
    async deleteEmbeddedDocuments(_type, ids) {
      attempts.push(ids);
      if (effects.delete("dead000000000000")) throw new Error('ActiveEffect "dead000000000000" does not exist!');
      ids.forEach(id => effects.delete(id));
    }
  };
  const before = damageState(actor);
  effects.set("dead000000000000", {id: "dead000000000000", statuses: new Set(["dead"]), _source: {disabled: false}});
  effects.set("incap", {id: "incap", statuses: new Set(["incapacitated"]), _source: {disabled: false}});
  await restoreDamageState(actor, damageChange(actor, before));
  assert.deepEqual(attempts, [["dead000000000000", "incap"], ["incap"]]);
  assert.equal(effects.size, 0);
});

test("damage snapshots avoid resolving unrelated token actors and serializing the after-state", t => {
  const previous = {CONFIG: globalThis.CONFIG, game: globalThis.game};
  t.after(() => Object.assign(globalThis, previous));
  globalThis.CONFIG = {specialStatusEffects: {DEFEATED: "dead"}};
  let serializations = 0;
  const source = {_id: "shaken", disabled: false};
  const actor = {id: "actor", uuid: "Actor.actor", system: {wounds: {value: 0}},
    effects: [{id: source._id, statuses: new Set(["shaken"]), _source: source,
      toObject() { serializations++; return source; }}]};
  const unrelated = {actorId: "other", get actor() { throw Error("Unrelated synthetic actor was resolved"); }};
  const related = {actorId: actor.id, actor, uuid: "Combat.test.Combatant.actor", defeated: false};
  globalThis.game = {combats: [{combatants: [unrelated, related]}]};
  const before = damageState(actor);
  actor.system.wounds.value++;
  const change = damageChange(actor, before);
  assert.equal(serializations, 1);
  assert.equal(before.combatants.size, 1);
  assert.deepEqual(change.wounds, {before: 0, after: 1});
});
