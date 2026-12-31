// Run against the disposable effects-qa Foundry world.
import assert from "node:assert/strict";
import {createRequire} from "node:module";

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_EXECUTABLE});
const url = process.env.FOUNDRY_QA_URL ?? "http://localhost:30181";
const errors = [];
async function join(name) {
  const page = await browser.newPage();
  await page.addInitScript(() => localStorage.setItem("core.noCanvas", "true"));
  page.setDefaultTimeout(18000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error" && message.text().includes("swade-better-effects |")) errors.push(message.text());
  });
  await page.goto(url);
  await page.locator('select[name="userId"]').selectOption({label: name});
  await page.getByRole("button", {name: "Join Game Session", exact: true}).click();
  await page.waitForFunction(() => globalThis.game?.ready);
  assert.equal(await page.evaluate(() => game.world.id), "effects-qa");
  return page;
}

try {
  const gm = await join("Gamemaster");
  await gm.evaluate(() => game.settings.set("core", "moduleConfiguration", {
    "swade-better-effects": true, "swade-better-powers": true, "swade-better-setting": true
  }));
  await gm.reload();
  await gm.waitForFunction(() => globalThis.game?.ready && game.modules.get("swade-better-powers")?.api?.spellcastingEntries);
  const uuid = await gm.evaluate(async () => {
    const user = game.users.getName("Power Points QA Player") ?? await User.create({name: "Power Points QA Player", role: CONST.USER_ROLES.PLAYER});
    const actor = await Actor.create({name: "Power Points QA " + foundry.utils.randomID(), type: "character",
      ownership: {[user.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER},
      flags: {"swade-better-powers": {generalSpellcastingRemoved: true, spellcastingEntries: {
        applied: {id: "applied", name: "Applied Wizardry", arcane: "Applied Wizardry", noPowerPoints: false},
        other: {id: "other", name: "Faith Training", arcane: "Miracles", noPowerPoints: false}
      }}}, system: {powerPoints: {general: {value: 0, max: 0}, "Applied Wizardry": {value: 14, max: 15}, Miracles: {value: 2, max: 8}}}});
    await user.update({character: actor.id});
    return actor.uuid;
  });
  const player = await join("Power Points QA Player");
  await gm.waitForFunction(() => game.users.getName("Power Points QA Player").active);
  const maximums = () => gm.evaluate(uuid => {
    const actor = foundry.utils.fromUuidSync(uuid);
    const states = source => ["Applied Wizardry", "Miracles", "general"].map(key => source.system.powerPoints[key].max);
    return [states(actor), states(actor._source)];
  }, uuid);
  const newEffect = (name, {flags = [], choose = false, amount = "4", type = "add", restore = []} = {}) =>
    gm.evaluate(async ({uuid, name, flags, choose, amount, type, restore}) => {
      const actor = foundry.utils.fromUuidSync(uuid);
      const row = {key: "sbe.powerPoints", type, value: {amount, flags, choose}};
      const [effect] = await actor.createEmbeddedDocuments("ActiveEffect", [{name,
        ...(restore.length ? {flags: {"swade-better-effects": {lingering: {enabled: true, behaviours: restore.map(entry => ({
          id: "b" + foundry.utils.randomID(), type: "restore-power-points", timing: "start", round: 1, ...entry
        }))}}}} : {system: {changes: [row]}})}]);
      return effect.uuid;
    }, {uuid, name, flags, choose, amount, type, restore});
  const edit = (uuid, data) => gm.evaluate(({uuid, data}) => foundry.utils.fromUuidSync(uuid).update(data), {uuid, data});
  const remove = uuid => gm.evaluate(uuid => foundry.utils.fromUuidSync(uuid).delete(), uuid);

  const one = await newEffect("Applied only", {flags: ["applied-wizardry"]});
  assert.deepEqual(await maximums(), [[19, 8, 0], [15, 8, 0]]);
  const all = await newEffect("All entries", {amount: "2"});
  assert.deepEqual(await maximums(), [[21, 10, 0], [15, 8, 0]]);
  const native = await gm.evaluate(async uuid => {
    const actor = foundry.utils.fromUuidSync(uuid);
    const [effect] = await actor.createEmbeddedDocuments("ActiveEffect", [{name: "Native final PP maximum", system: {changes: [
      {key: "system.powerPoints.Applied Wizardry.max", type: "override", value: "20", phase: "final"}
    ]}}]);
    return effect.uuid;
  }, uuid);
  assert.deepEqual(await maximums(), [[26, 10, 0], [15, 8, 0]]);
  await remove(native);
  await edit(one, {disabled: true});
  assert.deepEqual(await maximums(), [[17, 10, 0], [15, 8, 0]]);
  await remove(one); await remove(all);
  assert.deepEqual(await maximums(), [[15, 8, 0], [15, 8, 0]]);
  console.log("PASS maximum PP matches the entry flag, stacks across effects, and reverts on disable/delete");

  const pick = async (title, choice) => {
    const dialog = player.getByRole("dialog").filter({has: player.getByRole("heading", {name: title, exact: true})});
    await dialog.locator('select[name="pool"]').selectOption(choice);
    await dialog.locator('button[type="submit"]').click();
  };
  const choice = await newEffect("Pick max pool", {choose: true});
  assert.deepEqual(await maximums(), [[15, 8, 0], [15, 8, 0]]);
  await pick("Maximum Power Points", "other");
  await gm.waitForFunction(uuid => foundry.utils.fromUuidSync(uuid).system.powerPoints.Miracles.max === 12, uuid);
  assert.deepEqual(await maximums(), [[15, 12, 0], [15, 8, 0]]);
  console.log("PASS player client chooses one pool for a GM-applied effect");

  const restore = async (name, options, expected) => {
    const effect = await newEffect(name, {restore: [options]});
    if (options.choose && !options.flags?.length) await pick("Restore Power Points", "other");
    await gm.waitForFunction(({uuid, expected}) => {
      const pools = foundry.utils.fromUuidSync(uuid).system.powerPoints;
      return pools["Applied Wizardry"].value === expected[0] && pools.Miracles.value === expected[1];
    }, {uuid, expected});
    return effect;
  };
  await restore("Restore one by flag", {formula: "1d1 + 1", flags: ["applied-wizardry"], choose: true}, [15, 2]);
  await restore("Restore every pool", {formula: "1d1 + 1"}, [15, 4]);
  await restore("Restore chosen pool", {formula: "1d1 - 1 + 4", choose: true}, [15, 8]);
  const later = await newEffect("Round two PP", {restore: [{formula: "3", flags: ["miracles"], round: 2}]});
  await gm.evaluate(async ({uuid, later}) => {
    const actor = foundry.utils.fromUuidSync(uuid);
    const combat = await Combat.create({active: true, combatants: [{actorId: actor.id, name: actor.name, initiative: 10}]});
    const effect = foundry.utils.fromUuidSync(later);
    await combat._onStartRound({round: 1});
    if (actor.system.powerPoints.Miracles.value !== 8) throw Error("Round-one restoration fired early");
    await combat._onStartRound({round: 2});
    await combat._onStartRound({round: 2});
    if (actor.system.powerPoints.Miracles.value !== 11) throw Error("Timed restoration did not run exactly once");
    await effect.delete();
    await combat.delete();
  }, {uuid, later});
  await remove(choice);
  assert.deepEqual(await maximums(), [[15, 8, 0], [15, 8, 0]]);
  assert.equal(await gm.evaluate(uuid => foundry.utils.fromUuidSync(uuid).system.powerPoints.Miracles.value, uuid), 8);
  console.log("PASS Lingering restores chosen, flagged, and all pools at the scheduled round and caps available points");

  await gm.evaluate(async uuid => {
    const {openAegis} = await import("/modules/swade-better-effects/scripts/editors.mjs");
    openAegis(foundry.utils.fromUuidSync(uuid));
  }, uuid);
  const wizard = gm.locator(".sbe-aegis");
  await wizard.locator('[data-category="better"] > summary').click();
  await wizard.getByRole("button", {name: "Power Points", exact: true}).click();
  await wizard.getByRole("textbox", {name: "Maximum Power Points", exact: true}).fill("3");
  await wizard.getByRole("textbox", {name: "Spellcasting entry flags"}).fill("applied-wizardry");
  await wizard.getByRole("checkbox", {name: "Choose one pool"}).check();
  await wizard.locator('button[type="submit"]').click();
  await wizard.waitFor({state: "hidden"});
  assert.deepEqual(await maximums(), [[18, 8, 0], [15, 8, 0]]);
  console.log("PASS AEGIS Power Points controls save and apply the configured rule");

  await gm.evaluate(async uuid => {
    const {openAegis} = await import("/modules/swade-better-effects/scripts/editors.mjs");
    const actor = foundry.utils.fromUuidSync(uuid);
    await actor.update({"system.powerPoints.Applied Wizardry.value": 3});
    openAegis(actor);
  }, uuid);
  await wizard.getByRole("button", {name: "Lingering", exact: true}).click();
  const lingering = gm.locator(".sbe-lingering-dialog");
  await lingering.getByRole("checkbox", {name: "Lingering", exact: true}).check();
  await lingering.locator('select[name="behaviourType"]').selectOption("restore-power-points");
  await lingering.locator("[data-add-lingering]").click();
  await lingering.locator("[data-restore-formula]").fill("1d1 + 1");
  await lingering.getByRole("textbox", {name: "Spellcasting entry flags"}).fill("applied-wizardry");
  await lingering.getByRole("checkbox", {name: "Choose one pool"}).check();
  await lingering.locator('button[type="submit"]').click();
  await lingering.waitFor({state: "hidden"});
  await wizard.locator('button[type="submit"]').click();
  await wizard.waitFor({state: "hidden"});
  await gm.waitForFunction(uuid => foundry.utils.fromUuidSync(uuid).system.powerPoints["Applied Wizardry"].value === 5, uuid);
  console.log("PASS the Lingering editor saves a formula and restores the matching pool immediately");

  const timed = await gm.evaluate(async uuid => {
    const actor = foundry.utils.fromUuidSync(uuid);
    const combat = await Combat.create({active: true, combatants: [{actorId: actor.id, name: actor.name, initiative: 10}]});
    await combat.update({round: 1, turn: 0});
    const [effect] = await actor.createEmbeddedDocuments("ActiveEffect", [{
      name: "Restore on expiry", duration: {value: 5, units: "rounds", expiry: "roundEnd"},
      flags: {"swade-better-effects": {lingering: {enabled: true, behaviours: [{
        id: "b" + foundry.utils.randomID(), type: "restore-power-points",
        formula: "4", flags: ["applied-wizardry"], round: 5, timing: "end"
      }]}}}
    }]);
    return {combatId: combat.id, effectId: effect.id};
  }, uuid);
  for (let round = 2; round <= 6; round++) {
    await gm.evaluate(({id, round}) => game.combats.get(id).update({round, turn: 0}), {id: timed.combatId, round});
    if (round < 6) {
      assert.equal(await gm.evaluate(uuid => foundry.utils.fromUuidSync(uuid).system.powerPoints["Applied Wizardry"].value, uuid), 5);
    }
  }
  await gm.waitForFunction(uuid => foundry.utils.fromUuidSync(uuid).system.powerPoints["Applied Wizardry"].value === 9, uuid);
  await gm.evaluate(id => game.combats.get(id).delete(), timed.combatId);
  console.log("PASS round-five restoration fires on the real combat transition before round-end expiry");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
