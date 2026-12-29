import test from "node:test";
import assert from "node:assert/strict";
import {regenerationConfig} from "../scripts/regeneration-config.mjs";

globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base, ApplicationV2: class {}}}};
const {matchingSuppression, regenerationOutcome, regenerationRule} = await import("../scripts/regeneration.mjs");

test("Regeneration defaults to five rounds and allows incapacitated recovery", () => {
  assert.deepEqual(regenerationConfig(), {modifier: 0, removeShaken: false, whileIncapacitated: true,
    flags: [], duration: 5, unit: "rounds"});
  assert.throws(() => regenerationConfig({duration: 0}), /duration/);
  assert.throws(() => regenerationConfig({modifier: 0.5}), /modifier/);
});

test("only landed damage with a matching flag selects a suppression duration", () => {
  const fire = regenerationConfig({flags: "Damage Fire, Silver-*"});
  const longer = regenerationConfig({flags: "silver-*", duration: 2, unit: "minutes"});
  const rolled = {flags: ["silver-bolt"], wounds: {taken: 0}, shakenAfterDamage: false};
  assert.equal(matchingSuppression([fire, longer], rolled), undefined);
  assert.equal(matchingSuppression([fire, longer], {...rolled, shakenAfterDamage: true}), longer);
  assert.equal(matchingSuppression([fire, longer], {...rolled, flags: ["damage-fire"], wounds: {taken: 1}}), fire);
  assert.equal(matchingSuppression([fire, longer], {...rolled, flags: ["damage-cold"], wounds: {taken: 1}}), undefined);
});

test("only eligible rules compete to provide the round's healing roll", () => {
  const strong = regenerationConfig({modifier: 3, whileIncapacitated: false});
  const recovery = regenerationConfig({removeShaken: true});
  const rules = [strong, recovery];
  assert.equal(regenerationRule(rules, {wounds: 0}), undefined);
  assert.equal(regenerationRule(rules, {wounds: 0, shaken: true}), recovery);
  assert.equal(regenerationRule(rules, {wounds: 1, incapacitated: true}), recovery);
  assert.equal(regenerationRule(rules, {wounds: 1}), strong);
});

test("a natural healing raise caps recovery at two Wounds and a critical failure adds one", () => {
  assert.deepEqual(regenerationOutcome({successes: 0}), {healed: 0, added: 0});
  assert.deepEqual(regenerationOutcome({successes: 1}), {healed: 1, added: 0});
  assert.deepEqual(regenerationOutcome({successes: 4}), {healed: 2, added: 0});
  assert.deepEqual(regenerationOutcome({successes: 1, isCritfail: true}), {healed: 0, added: 1});
});
