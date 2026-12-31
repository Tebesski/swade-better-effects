import test from "node:test";
import assert from "node:assert/strict";
import {matchingPools, powerPointPools} from "../scripts/power-points-data.mjs";

test("an enabled General entry can receive a maximum bonus at zero Power Points", () => {
  const pools = {general: {value: 0, max: 0}, "Applied Wizardry": {value: 2, max: 15}};
  const entries = [{id: "general", name: "General", arcane: "general"},
    {id: "applied", name: "Applied Wizardry", arcane: "Applied Wizardry"}];
  assert.deepEqual(powerPointPools(pools, entries).map(pool => pool.id), ["general", "applied"]);
  assert.deepEqual(powerPointPools(pools, entries, {generalRemoved: true}).map(pool => pool.id), ["applied"]);
  assert.deepEqual(powerPointPools(pools, entries.slice(1)).map(pool => pool.id), ["applied"]);
  assert.equal(matchingPools(powerPointPools(pools, entries), ["applied-*"])[0].id, "applied");
});
