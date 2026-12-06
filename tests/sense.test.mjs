import assert from "node:assert/strict";
import test from "node:test";
import {MODULE_ID, SENSE_KEY} from "../scripts/constants.mjs";
import {expandSenseChanges, prepareSenseDetection, senseConfiguration} from "../scripts/sense.mjs";

test("Sense stores inherited settings separately from zero values and unlimited detection", () => {
  const sense = senseConfiguration({angle: 0, range: 0, intensity: 0, detectionModes: {
    feelTremor: {enabled: true, range: 0},
    seeInvisibility: {enabled: true}
  }});
  assert.equal(sense.enabled, null);
  assert.equal(sense.angle, 0);
  assert.equal(sense.range, 0);
  assert.equal(sense.intensity, 0);
  assert.equal(sense.detectionModes.feelTremor.range, 0);
  assert.equal(sense.detectionModes.seeInvisibility.range, null);
  assert.throws(() => senseConfiguration({angle: 361}));
  assert.throws(() => senseConfiguration({range: -1}));
  assert.throws(() => senseConfiguration({detectionModes: {feelTremor: {enabled: true, range: -1}}}));
});

test("Sense projects into native overrides with the same phase and priority", t => {
  const originalConfig = globalThis.CONFIG;
  t.after(() => { globalThis.CONFIG = originalConfig; });
  globalThis.CONFIG = {Canvas: {
    visionModes: {darkvision: {}}, detectionModes: {feelTremor: {}, senseAll: {}}
  }};
  const unrelated = {key: "light", type: "override", value: {dim: 6}};
  const row = {key: SENSE_KEY.slice(6), type: "override", priority: 22, phase: "final", value: {
    visionMode: "darkvision", enabled: true, angle: 90, visor: "glitch",
    detectionModes: {feelTremor: {enabled: false}, senseAll: {enabled: true}, missingMode: {enabled: true}}
  }};
  const phases = {initial: [unrelated], final: [row]};
  expandSenseChanges(phases);
  expandSenseChanges(phases);
  assert.equal(phases.initial[0], unrelated);
  assert.deepEqual(phases.final.map(({key, value}) => [key, value]), [
    ["sight.enabled", true], ["sight.visionMode", "darkvision"], ["sight.angle", 90],
    ["sight.range", null],
    ["detectionModes.feelTremor", {enabled: false, range: null}],
    ["detectionModes.senseAll", {enabled: true, range: null}],
    [`flags.${MODULE_ID}.sense`, {visor: "glitch", intensity: 35}]
  ]);
  assert.ok(phases.final.every(change => change.type === "override" && change.phase === "final" && change.priority === 22));

  const token = {actor: {tokenActiveEffectChanges: phases}, sight: {range: null},
    _source: {detectionModes: {}}, overrides: {}, detectionModes: {basicSight: {range: 24}},
    _prepareDetectionModes: t.mock.fn()};
  prepareSenseDetection(token, "initial");
  prepareSenseDetection(token, "final");
  assert.equal(token._prepareDetectionModes.mock.callCount(), 1);
  assert.equal(token.sight.range, Infinity);
  assert.equal(token.detectionModes.basicSight, undefined);
});

test("Sense defaults to unlimited for Darkvision and See All and preserves explicit ranges", t => {
  const originalConfig = globalThis.CONFIG;
  t.after(() => { globalThis.CONFIG = originalConfig; });
  globalThis.CONFIG = {Canvas: {
    visionModes: {darkvision: {}, basic: {}}, detectionModes: {basicSight: {}, seeAll: {}}
  }};
  const changes = value => {
    const phases = {initial: [{key: SENSE_KEY.slice(6), type: "override", value}]};
    expandSenseChanges(phases);
    return phases.initial;
  };
  const range = value => changes(value).find(change => change.key === "sight.range")?.value;
  assert.equal(range({visionMode: "basic"}), undefined);
  assert.equal(range({visionMode: "darkvision"}), null);
  assert.equal(range({detectionModes: {seeAll: {enabled: true}}}), null);
  assert.equal(range({detectionModes: {seeAll: {enabled: false}}}), undefined);
  assert.equal(range({detectionModes: {basicSight: {enabled: true}}}), null);
  assert.equal(range({visionMode: "darkvision", range: 12}), 12);
  assert.equal(range({range: 0}), 0);
});

test("Sense carries VCR tint, toggles, and tuning to the token with zero values intact", t => {
  const originalConfig = globalThis.CONFIG;
  t.after(() => { globalThis.CONFIG = originalConfig; });
  globalThis.CONFIG = {Canvas: {visionModes: {}, detectionModes: {}}};
  const sense = senseConfiguration({visor: "vcr", intensity: 84,
    vcr: {tint: "blue", roll: true, snow: false, tracking: 0, snowOpacity: 0, imageBlur: 0, rollPeriod: 2200}});
  assert.equal(sense.vcr.tint, "blue");
  assert.equal(sense.vcr.tapeAge, 70);
  assert.equal(sense.vcr.snow, false);
  assert.equal(sense.vcr.snowOpacity, 0);
  assert.equal(sense.vcr.imageBlur, 0);
  assert.equal(sense.vcr.tracking, 0);
  const phases = {initial: [{key: SENSE_KEY.slice(6), type: "override", value: sense}]};
  expandSenseChanges(phases);
  assert.deepEqual(phases.initial.map(({key, value}) => [key, value]), [
    [`flags.${MODULE_ID}.sense`, {visor: "vcr", intensity: 84, vcr: sense.vcr}]
  ]);
  assert.throws(() => senseConfiguration({visor: "vcr", vcr: {rollPeriod: 0}}));
  assert.throws(() => senseConfiguration({visor: "vcr", vcr: {trackingOpacity: 2}}));
  assert.throws(() => senseConfiguration({visor: "vcr", vcr: {tint: "red"}}));
  assert.equal(senseConfiguration({visor: "nightVision"}).vcr, undefined);
});
