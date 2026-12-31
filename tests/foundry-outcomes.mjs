// Actual SWADE and generic Tools rolls, TNs, rerolls, and edited GM adjustments.
// Disposable effects-qa world only.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const browser = await chromium.launch({headless: true, executablePath: process.env.PLAYWRIGHT_EXECUTABLE, args: ["--enable-unsafe-swiftshader"]});
const page = await browser.newPage({viewport: {width: 1440, height: 1050}}); page.setDefaultTimeout(20000);
await page.addInitScript(() => localStorage.setItem("core.noCanvas", "true"));
const id = "swade-better-effects", errors = [], shots = process.env.FOUNDRY_QA_SCREENSHOTS;
page.on("pageerror", error => errors.push(error.stack ?? error.message));
async function ready() { await page.waitForFunction(() => globalThis.game?.ready, null, {timeout: 60000}); assert.equal(await page.evaluate(() => game.world.id), "effects-qa"); await page.addStyleTag({content: "#notifications {display:none!important}"}); await page.evaluate(() => { ui.sidebar.changeTab("chat", "primary"); ui.sidebar.expand(); }); }
const card = key => page.locator(`#chat .chat-message[data-message-id="${key}"]`);
const outcomes = flags => flags.filter(flag => /^(?:success|fail|critical-failure|raise-\d+)$/.test(flag));
async function roll({total = 6, tn = 4, critical = false, tools = false, adjustment = 0, old} = {}) {
  return page.evaluate(async ({total, tn, critical, tools, adjustment, old, id}) => {
    const {makeContext, setRollContext} = await import("/modules/swade-better-effects/scripts/roll-context.mjs");
    const actor = game.actors.getName("Outcome QA");
    const Class = tools ? CONFIG.Dice.SwadeRoll : CONFIG.Dice.rolls.find(cls => cls.name === "TraitRoll");
    const formula = critical ? "{1d8min1max1,1d6min1max1[Wild Die]}kh+10" : `{1d8min${total}max${total}}kh`;
    const dice = new Class(formula, {}, {rollType: "trait", targetNumber: tn});
    let context = old ? structuredClone(game.messages.get(old).getFlag(id, "context")) : makeContext(actor, null, ["fire"], {kind: "trait", skill: actor.items.getName("Athletics"), attribute: "agility"});
    context.request = {targetNumber: tn}; setRollContext(dice, context); await dice.evaluate();
    const flags = tools ? {"swade-tools": {rolltype: "skill", useactor: actor.id, skill: "Athletics", userof: 1, gmmod: adjustment}} : {};
    const message = await dice.toMessage({speaker: ChatMessage.getSpeaker({actor}), flags}); return message.id;
  }, {total, tn, critical, tools, adjustment, old, id});
}
async function check(key, expected) {
  await card(key).locator(".sbe-chat-roll-flags").waitFor();
  await page.waitForFunction(({key, expected}) => {
    const flags = [...document.querySelectorAll(`#chat [data-message-id="${key}"] .sbe-chat-roll-flags .sbe-flag`)].map(el => el.textContent).filter(flag => /^(?:success|fail|critical-failure|raise-\d+)$/.test(flag)).sort();
    return JSON.stringify(flags) === JSON.stringify([...expected].sort());
  }, {key, expected}, {timeout: 8000}).catch(async error => {
    const got = await card(key).locator(".sbe-chat-roll-flags .sbe-flag").allTextContents();
    const attack = await card(key).locator(".sbs-attack-outcomes").allTextContents();
    throw new Error(`Expected ${expected.join(", ")}. Found ${got.join(", ")}. Card outcome: ${attack.join(", ")}.`, {cause: error});
  });
  const context = await page.evaluate(({key, id}) => game.modules.get(id).api.getRollContext(game.messages.get(key)), {key, id});
  assert.deepEqual(outcomes(context.roll), [...expected].sort()); assert.ok(context.roll.includes("fire"));
  assert.deepEqual(outcomes(await card(key).locator(".sbe-chat-roll-flags .sbe-flag").allTextContents()), [...expected].sort());
}
async function attack(total, {combat = false, mixed = false, support = false} = {}) {
  return page.evaluate(async ({total, combat, mixed, support, id}) => {
    const {makeContext, setRollContext} = await import("/modules/swade-better-effects/scripts/roll-context.mjs");
    const actor = game.actors.getName("Outcome QA");
    const item = actor.items.getName("Outcome QA Sword");
    const tokens = [...game.scenes.getName("Outcome QA").tokens].slice(0, mixed ? 2 : 1);
    const dice = new (CONFIG.Dice.rolls.find(cls => cls.name === "TraitRoll"))(`{1d20min${total}max${total}}kh`, {}, {rollType: "trait"});
    const context = makeContext(actor, item, ["fire", support ? "support" : "attack", "melee", "success"], {kind: "trait", rangeAttack: false});
    context.attackerRules.push({selector: "roll-flags", type: "add", value: "success"});
    context.targetUuids = tokens.map(token => token.uuid);
    setRollContext(dice, context);
    await dice.evaluate();
    const targets = tokens.map(token => ({uuid: token.uuid, name: token.name, tn: token.actor.system.stats.parry.value}));
    const flags = {swade: {targets}};
    if (combat) flags["swade-better-combat"] = {attack: {kind: "melee", rof: 1, itemUuid: item.uuid, targets}};
    const source = await dice.toMessage({speaker: ChatMessage.getSpeaker({actor}), flags}, {create: false});
    source.flags.swade.targets = targets;
    return (await ChatMessage.create(source)).id;
  }, {total, combat, mixed, support, id});
}
try {
  await page.goto(process.env.FOUNDRY_QA_URL ?? "http://localhost:30001"); await page.locator('select[name="userId"]').selectOption({label: "Gamemaster"}); await page.getByRole("button", {name: "Join Game Session", exact: true}).click(); await ready();
  await page.evaluate(async id => { await game.settings.set("core", "moduleConfiguration", {[id]: true, "swade-better-setting": true}); }, id); await page.reload(); await ready();
  await page.evaluate(async () => {
    const actor = game.actors.getName("Outcome QA") ?? await Actor.create({name: "Outcome QA", type: "npc", items: [
      {name: "Athletics", type: "skill", system: {attribute: "agility", die: {sides: 8}}}
    ]});
    if (!actor.items.getName("Outcome QA Sword")) {
      await actor.createEmbeddedDocuments("Item", [{name: "Outcome QA Sword", type: "weapon", system: {damage: "d6"}}]);
    }
    if (!game.scenes.getName("Outcome QA")) {
      const scene = await Scene.create({name: "Outcome QA", width: 1000, height: 1000});
      for (const name of ["Outcome QA Guard", "Outcome QA Scout"]) {
        const target = await Actor.create({name, type: "npc"});
        await scene.createEmbeddedDocuments("Token", [{name, actorId: target.id, actorLink: true}]);
      }
    }
    for (const [name, parry] of [["Outcome QA Guard", 8], ["Outcome QA Scout", 5]]) {
      const target = game.actors.getName(name);
      await target.update({"system.details.autoCalcParry": false, "system.stats.parry.value": parry});
      if (target.system.stats.parry.value !== parry) throw Error(`Fixture has unexpected Parry for ${name}`);
    }
  });
  await check(await roll({total: 3}), ["fail"]); await check(await roll({total: 4}), ["success"]);
  await check(await roll({total: 8}), ["raise-1"]); const raised = await roll({total: 12}); await check(raised, ["raise-2"]);
  await check(await roll({total: 11, tn: 8}), ["success"]); await check(await roll({total: 12, tn: 8}), ["raise-1"]);
  const critical = await roll({critical: true}); await check(critical, ["critical-failure", "fail"]);
  assert.equal(await page.evaluate(key => game.messages.get(key).getFlag("swade-better-effects", "context").roll.includes("critical-failure"), critical), true);
  console.log("PASS native trait cards and persisted contexts expose failure, success, exact raises, critical failure and the actual TN");
  await check(await roll({total: 3, old: raised}), ["fail"]); await check(raised, ["raise-2"]);
  const previous = await page.evaluate(() => game.messages.contents.at(-1).id);
  await card(raised).locator("button.free-reroll").click(); await page.waitForFunction(key => game.messages.contents.at(-1).id !== key, previous);
  await check(await page.evaluate(() => game.messages.contents.at(-1).id), ["raise-2"]);
  const damage = await page.evaluate(async id => { const roll = new (CONFIG.Dice.rolls.find(cls => cls.name === "DamageRoll"))("12"); game.modules.get(id).api.tagRoll(roll, ["fire"], {actor: game.actors.getName("Outcome QA")}); await roll.evaluate(); return (await roll.toMessage()).id; }, id);
  assert.deepEqual(outcomes(await page.evaluate(({id, key}) => game.modules.get(id).api.getRollContext(game.messages.get(key)).roll, {id, key: damage})), []);
  console.log("PASS rerolls replace stale outcomes without mutating the original; damage totals are not classified against TN 4");
  for (const [total, expected, cardState] of [[4, "fail", "failure"], [8, "success", "success"], [16, "raise-2", "raise"]]) {
    const message = await attack(total);
    await check(message, [expected]);
    assert.equal(await card(message).locator(".sbs-attack-outcome").getAttribute("data-outcome"), cardState);
  }
  const mixed = await attack(6, {mixed: true});
  await check(mixed, ["success"]);
  const evaluations = await page.evaluate(async key => {
    const {renderDamageMessage} = await import("/modules/swade-better-effects/scripts/damage.mjs");
    let count = 0;
    const hook = Hooks.on("swadeBetterEffectsTraitAdjustment", () => count++);
    try { renderDamageMessage(game.messages.get(key), document.createElement("article")); }
    finally { Hooks.off("swadeBetterEffectsTraitAdjustment", hook); }
    return count;
  }, mixed);
  assert.equal(evaluations, 2, "Each of the two defenders should be evaluated once per render");
  const support = await attack(4, {support: true});
  await check(support, ["success"]);
  assert.equal(await card(support).locator(".sbs-attack-outcome").count(), 0);
  console.log("PASS melee flags match displayed outcomes against Parry and use the best outcome across targets");
  await page.evaluate(async () => {
    const actor = game.actors.getName("Outcome QA");
    await actor.update({"system.fatigue.value": 2});
    window.fatigueQa = await actor.createEmbeddedDocuments("ActiveEffect", [{name: "Fatigue QA"}]).then(([effect]) => effect);
    const {openAegis} = await import("/modules/swade-better-effects/scripts/editors.mjs");
    openAegis(actor, window.fatigueQa);
  });
  const wizard = page.locator(".sbe-aegis");
  await wizard.locator("summary").filter({hasText: /^Other Stats$/}).click();
  await wizard.getByRole("button", {name: "Fatigue", exact: true}).click();
  await wizard.locator("select").filter({has: page.locator('option[value="system.fatigue.ignored"]')}).selectOption("system.fatigue.ignored");
  await wizard.locator('.sbe-change [data-field="value"]').fill("1");
  await wizard.locator('button[type="submit"]').click();
  await wizard.waitFor({state: "hidden"});
  assert.deepEqual(await page.evaluate(() => {
    const actor = window.fatigueQa.parent;
    return [actor.system.fatigue.value, actor.system.fatigue.ignored, actor.calcFatiguePenalties()];
  }), [2, 1, -1]);
  assert.equal(await page.evaluate(async () => {
    await window.fatigueQa.update({disabled: true});
    return window.fatigueQa.parent.calcFatiguePenalties();
  }), -2);
  console.log("PASS AEGIS Fatigue preset reduces the penalty and restores it when disabled");
  await page.evaluate(async id => { await game.settings.set("core", "moduleConfiguration", {[id]: true, "swade-better-setting": true, "swade-tools": true, "swade-better-combat": true}); }, id); await page.reload(); await ready();
  const combat = await attack(16, {combat: true});
  await check(combat, ["raise-2"]);
  await page.evaluate(key => game.messages.get(key).update({"flags.swade-better-combat.adjustment": -12}), combat);
  await check(combat, ["fail"]);
  assert.equal(await page.evaluate(async key => {
    const {opposedTN} = await import("/modules/swade-better-effects/scripts/opposed.mjs");
    return opposedTN(game.messages.get(key));
  }, combat), 4);
  console.log("PASS Better Combat exact raises and GM adjustments");
  const tools = await roll({tools: true, total: 6, adjustment: 3}); await check(tools, ["raise-1"]);
  await page.evaluate(key => game.messages.get(key).update({"flags.swade-tools.gmmod": -3}), tools); await check(tools, ["fail"]);
  await page.evaluate(key => game.messages.get(key).update({"flags.swade-tools.gmmod": 30}), tools); await check(tools, ["raise-8"]);
  await page.waitForFunction(() => game.settings.get("swade-better-effects", "flagLibrary").includes("raise-8"));
  await check(await roll({tools: true, critical: true, adjustment: 10}), ["critical-failure", "fail"]);
  if (shots) await card(tools).screenshot({path: `${shots}/roll-outcome-flags.png`, animations: "disabled"});
  assert.deepEqual(errors, []); console.log("PASS generic Tools pools recognize critical failures; GM adjustments update flags and register new raise counts; no browser errors");
} catch (error) { console.error("Browser errors:", errors); if (shots) await page.screenshot({path: `${shots}/outcomes-failure.png`}).catch(() => {}); throw error; }
finally { await browser.close(); }
