import assert from "node:assert/strict";
import test from "node:test";
import {appendArcaneProtectionDamage, appendArcaneResistanceDamage, applyArcaneProtectionToTrait,
  applyArcaneResistanceToTrait, deferArcaneResistance, snapshotArcaneProtection} from "../scripts/arcane-resistance.mjs";
import {damageRuleKey, resolveDamage} from "../scripts/rules.mjs";

const basic = {name: "Arcane Resistance", system: {swid: "arcane-resistance"}};
const improved = {name: "Improved Arcane Resistance", system: {swid: "improved-arcane-resistance"}};
const actor = (...edge) => ({itemTypes: {edge}});

test("Improved Arcane Resistance reduces only the enchanted portion of an ordinary weapon", () => {
  for (const [item, expected] of [[["weapon"], -2], [["weapon", "magic"], -4]]) {
    const rules = [];
    appendArcaneResistanceDamage({item, magicalDamageBonus: 2}, actor(improved), rules);
    assert.deepEqual(rules.map(rule => rule.value), [expected]);
  }
});

test("friendly and hostile recipients with the same Edge need different adjustments", () => {
  const ally = {uuid: "Token.ally", disposition: 1, actor: actor(improved)};
  const enemy = {uuid: "Token.enemy", disposition: -1, actor: actor(improved)};
  const context = {rollType: "trait", roll: ["power"], sourceDisposition: 1};
  snapshotArcaneProtection(context, [ally, enemy]);
  assert.ok(deferArcaneResistance([ally, enemy], context));
  enemy.actor.itemTypes.edge = [];
  for (const [token, expected] of [[ally, 0], [enemy, -4]]) {
    const result = {value: 0, applied: []};
    applyArcaneResistanceToTrait(context, token.actor, result, token);
    assert.equal(result.value, expected);
  }
  const friendly = {rollType: "trait", roll: ["power"], item: ["friendly-power"]};
  const result = {value: 0, applied: []};
  applyArcaneResistanceToTrait(friendly, actor(basic), result);
  assert.equal(result.value, 0);
});

test("Arcane Resistance defers mixed casting targets to their individual results in either order", () => {
  const resistant = {actor: actor(basic)}, unprotected = {actor: actor()}, stronger = {actor: actor(improved)};
  assert.equal(deferArcaneResistance([resistant]), false);
  assert.equal(deferArcaneResistance([resistant, {actor: actor(basic)}]), false);
  assert.equal(deferArcaneResistance([resistant, unprotected]), true);
  assert.equal(deferArcaneResistance([unprotected, resistant]), true);
  assert.equal(deferArcaneResistance([resistant, stronger]), true);
});

test("Arcane Resistance affects targeted casts once, excluding the target's resistance roll", () => {
  const result = {value: 0, applied: []};
  const cast = {rollType: "trait", roll: ["power"]};
  applyArcaneResistanceToTrait(cast, actor(basic, improved), result);
  applyArcaneResistanceToTrait(cast, actor(basic, improved), result);
  assert.deepEqual(result, {value: -4, applied: [{label: improved.name, value: -4}]});

  for (const context of [{...cast, resistance: true}, {...cast, roll: ["weapon"]}, {...cast, request: {}}, {...cast, opposition: {}}]) {
    const unchanged = {value: 0, applied: []};
    applyArcaneResistanceToTrait(context, actor(basic), unchanged);
    assert.equal(unchanged.value, 0);
  }
});

test("Arcane Resistance reduces magical damage while preserving mundane damage and other defenses", () => {
  const defenderRules = [];
  appendArcaneResistanceDamage({roll: ["power", "mundane"]}, actor(basic), defenderRules);
  appendArcaneResistanceDamage({roll: ["attack", "weapon"]}, actor(basic), defenderRules);
  appendArcaneResistanceDamage({roll: ["attack", "weapon", "magic"], attacker: ["magic"]}, actor(basic), defenderRules);
  assert.deepEqual(defenderRules, []);
  appendArcaneResistanceDamage({roll: ["attack", "magical"]}, actor(basic, improved), defenderRules);
  appendArcaneResistanceDamage({roll: ["power"]}, actor(basic, improved), defenderRules);
  const options = {damage: 9, toughness: 6, armor: 2, ap: 1, context: {roll: ["power"]}, defenderRules};
  assert.equal(resolveDamage(options).damage, 5);
  const key = damageRuleKey(defenderRules[0], "defender");
  assert.equal(resolveDamage({...options, damage: 5, context: {...options.context, damageRulesInRoll: [key]}}).damage, 5);
});

test("Arcane Protection stacks with Resistance against hostile powers and uses the strongest active cast", () => {
  const effect = (value, active) => ({active, name: "Arcane Protection", flags: {"swade-better-powers": {arcaneProtection: value}}});
  const defender = {...actor(basic), uuid: "Actor.recipient", effects: [effect(2, true), effect(4, true), effect(4, false)]};
  const token = {actor: defender, disposition: 1};
  const hostile = {actorUuid: "Actor.enemy", sourceDisposition: -1, rollType: "trait", roll: ["power"]};
  const result = {value: 0, applied: []};
  applyArcaneResistanceToTrait(hostile, defender, result);
  applyArcaneProtectionToTrait(hostile, token, defender, result);
  applyArcaneProtectionToTrait(hostile, token, defender, result);
  assert.equal(result.value, -6);
  assert.deepEqual(result.applied.map(mod => mod.value), [-2, -4]);
  const rules = [];
  appendArcaneResistanceDamage(hostile, defender, rules);
  appendArcaneProtectionDamage(hostile, token, defender, rules);
  assert.equal(resolveDamage({context: hostile, damage: 11, toughness: 5, armor: 0, ap: 0, defenderRules: rules}).damage, 5);
  const friendly = {...hostile, sourceDisposition: 1};
  const unchanged = {value: 0, applied: []};
  applyArcaneProtectionToTrait(friendly, token, defender, unchanged);
  assert.equal(unchanged.value, 0);
  applyArcaneProtectionToTrait({...friendly, item: ["hostile-power"]}, token, defender, unchanged);
  assert.equal(unchanged.value, -4);
  for (const context of [{...hostile, item: ["friendly-power"]}, {...hostile, actorUuid: defender.uuid},
    {...hostile, roll: ["weapon", "magical"]}, {...hostile, item: ["mundane"]}]) {
    const rules = [];
    appendArcaneProtectionDamage(context, token, defender, rules);
    assert.deepEqual(rules, []);
  }
});

test("checks a cast against the protection in place when its targets were rolled", () => {
  const active = {active: true, name: "Arcane Protection", flags: {"swade-better-powers": {arcaneProtection: 4}}};
  const protectedToken = {uuid: "Scene.test.Token.a", disposition: 1, actor: {effects: [active]}};
  const otherToken = {uuid: "Scene.test.Token.b", disposition: 1, actor: {effects: []}};
  const context = {rollType: "trait", roll: ["power"], sourceDisposition: -1};
  snapshotArcaneProtection(context, [{document: protectedToken}, otherToken]);
  protectedToken.actor.effects = [];
  otherToken.actor.effects = [active];
  for (const [token, value] of [[protectedToken, -4], [otherToken, 0]]) {
    const result = {value: 0, applied: []};
    applyArcaneProtectionToTrait(context, token, token.actor, result);
    assert.equal(result.value, value);
  }
});
