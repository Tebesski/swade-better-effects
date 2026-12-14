import assert from "node:assert/strict";
import test from "node:test";
import {MODULE_ID} from "../scripts/constants.mjs";
import {effectLevel, effectLevelFlag, levelValue, maximumLevel} from "../scripts/effect-levels.mjs";
import {effectiveFlags} from "../scripts/default-flags.mjs";
import {withModifierFlags} from "../scripts/roll-flags.mjs";

test("level caps clamp the current level and blank caps remain unlimited", t => {
  const prior = globalThis.Roll;
  t.after(() => { globalThis.Roll = prior; });
  globalThis.Roll = {safeEval: formula => {
    assert.equal(formula, "-(3 * 2)");
    return -6;
  }};
  const effect = {name: "Drúnk", flags: {[MODULE_ID]: {maxLevel: 3, level: 5}}};
  assert.equal(maximumLevel(""), null);
  assert.equal(maximumLevel(0), 1);
  assert.equal(maximumLevel(), 1);
  assert.equal(effectLevel(effect), 3);
  assert.equal(effectLevelFlag(effect), "drunk-level-3");
  assert.equal(levelValue("-(@level * 2)", effect), -6);
  effect.flags[MODULE_ID].maxLevel = null;
  assert.equal(effectLevel(effect), 5);
  assert.equal(effectLevelFlag(effect), "drunk-level-5");
});

test("wounds produce a single count flag and wildcard triggers track gained and lost counts", async t => {
  const prior = globalThis.foundry;
  t.after(() => { globalThis.foundry = prior; });
  globalThis.foundry = {applications: {api: {ApplicationV2: class {}, HandlebarsApplicationMixin: Base => Base}}};
  const {changedFlagMatches} = await import("../scripts/effect-chat.mjs");
  const actor = {documentName: "Actor", system: {wounds: {value: 1}}, items: [], effects: []};
  const previous = new Set(effectiveFlags(actor));
  actor.system.wounds.value = 2;
  const current = new Set(effectiveFlags(actor));
  assert.deepEqual([...previous], ["wounded-1"]);
  assert.deepEqual([...current], ["wounded-2"]);
  assert.equal(changedFlagMatches("gain", "wounded-*", previous, current), true);
  assert.equal(changedFlagMatches("loss", "wounded-*", previous, current), true);
  assert.equal(changedFlagMatches("gain", "wounded-*", current, current), false);
  assert.deepEqual(withModifierFlags({roll: [...current]}, [{label: "SWADE.Wounds", value: -2}]).roll, ["wounded-2"]);
  actor.system.wounds.value = 0;
  assert.deepEqual(effectiveFlags(actor), []);
});
