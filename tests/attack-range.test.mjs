import assert from "node:assert/strict";
import test from "node:test";
import {attackRangeBand, attackRanges, parseAttackRange, rollFlagsAtTarget} from "../scripts/attack-range.mjs";

test("range limits are inclusive and only a valid numeric triple provides bands", () => {
  const bands = parseAttackRange(' 12″ / 24″ / 48″ ');
  assert.deepEqual(bands, [12, 24, 48]);
  assert.deepEqual([12, 12.01, 24, 24.01, 48, 48.01].map(distance => attackRangeBand(distance, bands)),
    ["short-range", "medium-range", "medium-range", "long-range", "long-range", "extreme-range"]);
  for (const invalid of ["Touch", "12", "12/24", "12/24/48/96", "12/24/6", "0/0/0", "Smarts/12/24"]) {
    assert.equal(parseAttackRange(invalid), undefined);
  }
});

test("target range flags use action and ammunition ranges and preserve distinct bands", t => {
  const previousGame = globalThis.game;
  t.after(() => { globalThis.game = previousGame; });
  const scene = {grid: {measurePath: ([a, b]) => ({distance: Math.abs(a - b)})}};
  const actor = {token: {parent: scene, getCenterPoint: () => 0}};
  const target = (uuid, distance, parent = scene) => ({uuid, parent, getCenterPoint: () => distance});
  const targets = [target("near", 9), target("far", 30), target("other-scene", 10, {})];
  globalThis.game = {user: {targets: targets.map(document => ({document}))}, modules: new Map()};
  const item = {type: "weapon", system: {isRanged: true, range: "6/12/24", actions: {additional: {shot: {range: "10/20/40"}}}}};
  const options = {kind: "trait", action: "shot"};
  assert.deepEqual(attackRanges(actor, item, options), [{uuid: "near", flag: "short-range"}, {uuid: "far", flag: "long-range"}]);
  const firingToken = target("controlled", 25);
  assert.deepEqual(attackRanges(actor, item, {...options, token: firingToken}),
    [{uuid: "near", flag: "medium-range"}, {uuid: "far", flag: "short-range"}]);
  const vehicle = {...item, actor: {type: "vehicle", token: actor.token}};
  assert.deepEqual(attackRanges(actor, vehicle, {...options, token: firingToken}),
    [{uuid: "near", flag: "short-range"}, {uuid: "far", flag: "long-range"}]);
  game.modules.set("swade-better-combat", {api: {weaponRangeInput: () => "4/8/16"}});
  const ranges = attackRanges(actor, item, options);
  assert.deepEqual(ranges, [{uuid: "near", flag: "long-range"}, {uuid: "far", flag: "extreme-range"}]);
  const context = {roll: ["attack", "long-range"], attackRanges: ranges};
  assert.deepEqual(rollFlagsAtTarget(context, "far"), ["attack", "extreme-range"]);
  assert.deepEqual(rollFlagsAtTarget(context, "other-scene"), ["attack"]);
  assert.deepEqual(context.roll, ["attack", "long-range"]);
  assert.equal(attackRanges(actor, item, {...options, rangeTargets: []}), undefined);
  assert.equal(attackRanges(actor, item, {...options, rangeAttack: false}), undefined);
  item.system.isMelee = true;
  assert.equal(attackRanges(actor, item, {...options, skill: {system: {swid: "fighting"}}}), undefined);
});
