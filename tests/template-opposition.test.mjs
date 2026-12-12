import assert from "node:assert/strict";
import {test} from "node:test";
import {templateOpposition} from "../scripts/template-opposition.mjs";

const caster = {id: "caster"};
const defender = {id: "defender"};
const makeDamage = (request, whisper = []) => ({id: "damage", author: defender, whisper,
  flags: {"swade-better-templates": {opposedRolls: [{targetUuids: ["target"], ...request}]}}});

test("template opposition resolves the original cast each time and supports a fixed TN", () => {
  const damage = makeDamage({castMessageId: "cast"});
  const cast = {source: {id: "cast", author: caster, whisper: []}, targetNumber: 8};
  const resolve = id => id === "cast" ? cast : null;
  assert.deepEqual(templateOpposition(damage, "target", defender, resolve), cast);
  cast.targetNumber = 12;
  assert.equal(templateOpposition(damage, "target", defender, resolve).targetNumber, 12);
  assert.equal(templateOpposition(damage, "unaffected", defender, resolve), null);
  assert.equal(templateOpposition(damage, "target", defender, () => null), null);
  const fixed = makeDamage({targetNumber: 0});
  assert.deepEqual(templateOpposition(fixed, "target", defender, resolve), {source: fixed, targetNumber: 0});
});

test("a response cannot copy a private or blind casting TN to a wider audience", () => {
  const cast = {source: {id: "cast", author: caster, whisper: [defender.id]}, targetNumber: 8};
  const resolve = () => cast;
  const publicDamage = makeDamage({castMessageId: "cast"});
  assert.equal(templateOpposition(publicDamage, "target", defender, resolve), null);
  const privateDamage = makeDamage({castMessageId: "cast"}, [defender.id, caster.id]);
  assert.equal(templateOpposition(privateDamage, "target", defender, resolve), cast);
  cast.source.blind = true;
  assert.equal(templateOpposition(privateDamage, "target", defender, resolve), null);
  privateDamage.whisper = [defender.id];
  assert.equal(templateOpposition(privateDamage, "target", defender, resolve), cast);
  assert.equal(templateOpposition(privateDamage, "target", caster, resolve), null);
});
