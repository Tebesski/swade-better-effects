import test from "node:test";
import assert from "node:assert/strict";
import {registerEffectDurations} from "../scripts/effect-duration.mjs";

test("deleting an onset marker early cancels it; automatic expiration releases it", async t => {
  const globals = ["Hooks", "game", "foundry", "CONFIG", "document"];
  const previous = globals.map(key => [key, globalThis[key]]);
  t.after(() => { for (const [key, value] of previous) globalThis[key] = value; });
  const hooks = new Map();
  globalThis.Hooks = {on: (name, fn) => hooks.set(name, fn), once() {}};
  globalThis.game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}};
  globalThis.foundry = {documents: {ActiveEffect: class {}}, utils: {deepClone: structuredClone},
    applications: {api: {ApplicationV2: class {}, HandlebarsApplicationMixin: Base => Base}}};
  globalThis.CONFIG = {TextEditor: {enrichers: []}, ActiveEffect: {documentClass: class {
    static getEffectStart() { return {time: 60}; }
  }}};
  globalThis.document = {addEventListener() {}};
  const {registerOnsets} = await import("../scripts/onset.mjs");
  registerOnsets();
  const pending = {name: "Poison", effects: [{_id: "original", duration: {units: "minutes", value: 1}}]};
  const releases = [];
  let remaining = 1;
  const marker = {
    flags: {"swade-better-effects": {pendingOnset: pending}},
    parent: {persisted: true, isOwner: true, async createEmbeddedDocuments(...args) { releases.push(args); }},
    getFlag: () => pending,
    updateDuration: () => ({remaining})
  };
  hooks.get("deleteActiveEffect")(marker, {}, "gm");
  assert.deepEqual(releases, []);
  remaining = 0;
  hooks.get("deleteActiveEffect")({...marker, disabled: true}, {}, "gm");
  assert.deepEqual(releases, []);
  hooks.get("deleteActiveEffect")(marker, {}, "gm");
  assert.deepEqual(releases, [["ActiveEffect", [{start: {time: 60},
    duration: {units: "minutes", value: 1, expired: false}}], {sbeReleaseOnset: true}]]);
});

test("duration conversion skips unchanged documents and lazy tokens and preserves nested legacy effects", async () => {
  const previous = {Hooks: globalThis.Hooks, game: globalThis.game};
  const hooks = new Map();
  globalThis.Hooks = {on: (name, fn) => hooks.set(name, fn), once: (name, fn) => hooks.set(name, fn)};
  try {
    let completed = [];
    const settings = {register() {}, get: () => completed, async set(_scope, _key, value) { completed = value; }};
    globalThis.game = {settings};
    registerEffectDurations();
    const unchanged = {_source: {items: [{effects: [{duration: {units: "rounds"}}]}]},
      toObject() { assert.fail("Unchanged actor was serialized"); }};
    hooks.get("preCreateActor")(unchanged);
    const source = {effects: [], items: [{effects: [{duration: {value: 5, units: "seconds"}}]}]};
    let converted;
    hooks.get("preCreateActor")({_source: source, toObject: () => structuredClone(source),
      updateSource: data => { converted = data; }});
    assert.deepEqual(converted.items[0].effects[0].duration, {value: 5, units: "rounds"});
    assert.equal(source.items[0].effects[0].duration.units, "seconds");

    const legacy = {uuid: "Actor.Legacy", _source: {effects: source.items[0].effects},
      effects: [{id: "Effect", _source: source.items[0].effects[0]}],
      async updateEmbeddedDocuments(type, updates) {
        assert.equal(type, "ActiveEffect");
        assert.deepEqual(updates, [{_id: "Effect", "duration.units": "rounds"}]);
        converted = updates;
      }};
    converted = undefined;
    let reads = 0;
    const pack = {collection: "world.legacy", documentName: "Item", async getIndex() { return new Map([["one", {}]]); },
      async getDocuments(query) { reads++; assert.deepEqual(query, {_id__in: ["one"]}); return []; }};
    globalThis.game = {settings, user: {isActiveGM: true}, actors: [], items: [], packs: [pack], scenes: [{tokens: [
      {actorLink: false, _source: {delta: {effects: []}}, get actor() { assert.fail("Lazy actor was materialized"); }},
      {actorLink: false, _source: {delta: legacy._source}, actor: legacy}
    ]}]};
    await hooks.get("ready")();
    assert.ok(converted);
    await hooks.get("ready")();
    assert.deepEqual(completed, ["world.legacy"]);
    assert.equal(reads, 1);
  } finally {
    Object.assign(globalThis, previous);
  }
});
