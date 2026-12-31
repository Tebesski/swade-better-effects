import {MODULE_ID, POWER_POINTS_KEY, POWER_POINT_CHOICES} from "./constants.mjs";
import {isDamageFormula} from "./damage-formulas.mjs";
import {effectConditions, wrapMethod} from "./effects.mjs";
import {withSuppressionScope} from "./flag-changes.mjs";
import {documentFlags} from "./flags.mjs";
import {a, t} from "./i18n.mjs";
import {hasCondition, needsContext, testPredicate} from "./rules.mjs";
import {adjustedPoolMaximum, matchingPools, maximumAdjustment, poolFilter, powerPointPools, restoreFormula, restoredPoolValue} from "./power-points-data.mjs";

const powersId = "swade-better-powers";
const choiceQuery = `${MODULE_ID}.choosePowerPointPool`;
const label = (key, data) => t(`SBE.PowerPoints.${key}`, data);
const authority = actor => game.users.activeGM ?? game.users.find(user => user.active && actor.testUserPermission(user, "OWNER"));
const resolve = uuid => foundry.utils.fromUuidSync(uuid);

function poolsFor(actor) {
  const pools = actor.system.powerPoints;
  if (!pools) return [];
  const powers = game.modules.get(powersId);
  const readFlag = key => powers?.active ? powers.api?.readPowerFlag?.(actor, key) ?? actor.flags[powersId]?.[key] : undefined;
  const entries = powers?.active ? powers.api?.spellcastingEntries?.(actor) ?? Object.values(readFlag("spellcastingEntries") ?? {}) : [];
  return powerPointPools(pools, entries, {generalRemoved: readFlag("generalSpellcastingRemoved") === true,
    generalName: game.i18n.localize("SWADE.General"), worldNoPP: game.settings.get("swade", "noPowerPoints")});
}

function* maximumRules(actor) {
  let flags;
  for (const effect of actor.allApplicableEffects()) {
    const changes = effect._source.system.changes;
    if (!changes.some(change => change.key === POWER_POINTS_KEY) || !effect.modifiesActor) continue;
    const conditions = effectConditions(effect);
    for (const [index, change] of changes.entries()) {
      if (change.key !== POWER_POINTS_KEY || conditions[index] === null) continue;
      const entry = conditions[index], predicate = entry?.predicate;
      if (hasCondition(predicate) && (needsContext(predicate) || !testPredicate(predicate, {actor: flags ??= documentFlags(actor)}))) continue;
      const amount = maximumAdjustment(change.value?.amount, effect);
      if (amount === null) continue;
      const id = entry?.id ?? String(index);
      if (!/^[a-z\d_-]{1,64}$/i.test(id)) continue;
      yield {effect, id, change, amount, filter: poolFilter(change.value)};
    }
  }
}

function selectedPool(actor, {effect, id}, pools) {
  const choice = effect.getFlag(MODULE_ID, `${POWER_POINT_CHOICES}.${id}`);
  return choice?.actorUuid === actor.uuid && choice.effectUuid === effect.uuid && pools.find(pool => pool.id === choice.poolId);
}

async function choosePool({actorUuid, flags, restoring}, {user}) {
  const actor = resolve(actorUuid);
  if (!actor?.testUserPermission(game.user, "OWNER") || !user.isSelf && user.id !== game.users.activeGM?.id) return null;
  const pools = matchingPools(poolsFor(actor), poolFilter({flags}).flags);
  if (pools.length <= 1) return pools[0]?.id ?? null;
  const title = restoring ? "Restore" : "Maximum";
  const options = pools.map(pool => {
    const current = actor.system.powerPoints[pool.key];
    return `<option value="${foundry.utils.escapeHTML(pool.id)}">${foundry.utils.escapeHTML(pool.name)} (${current.value}/${current.max})</option>`;
  }).join("");
  return foundry.applications.api.DialogV2.prompt({window: {title: label(title)}, classes: ["sbe-app"], rejectClose: false,
    content: `<label class="form-group"><span>${a("SBE.PowerPoints.ChoosePool")}</span><select name="pool">${options}</select></label>`,
    ok: {callback: (_event, button) => button.form.elements.pool.value}});
}

function enqueue(queue, uuid, run) {
  const task = (queue.get(uuid) ?? Promise.resolve()).catch(() => {}).then(run);
  queue.set(uuid, task);
  return task.finally(() => { if (queue.get(uuid) === task) queue.delete(uuid); });
}

const promptQueue = new Map();
function askPool(actor, flags, restoring, hidden, userId) {
  const owners = game.users.filter(user => user.active && !user.isGM && actor.testUserPermission(user, "OWNER"));
  const player = owners.find(user => user.id === userId) ?? owners.find(user => user.character?.uuid === actor.uuid) ?? owners[0];
  const recipient = !hidden && game.user.isGM && player ? player : game.user;
  const data = {actorUuid: actor.uuid, flags, restoring};
  return enqueue(promptQueue, actor.uuid,
    () => recipient.isSelf ? choosePool(data, {user: game.user}) : recipient.query(choiceQuery, data, {timeout: 120000}));
}

const pendingChoices = new Set();
const dismissedChoices = new Map();
function requestSelection(actor, rule, pools) {
  const {effect, id, filter} = rule;
  if (!game.ready || actor.inCompendium || !effect.id || !pools.length || authority(actor)?.id !== game.user.id) return;
  const key = `${effect.uuid}:${id}`;
  const signature = JSON.stringify(pools.map(pool => pool.id));
  if (pendingChoices.has(key) || dismissedChoices.get(key) === signature) return;
  pendingChoices.add(key);
  void Promise.resolve().then(async () => {
    const poolId = pools.length === 1 ? pools[0].id : await askPool(actor, filter.flags, false, effect.getFlag(MODULE_ID, "hideFromPlayers"));
    if (!poolId) {
      dismissedChoices.set(key, signature);
      if (dismissedChoices.size > 256) dismissedChoices.delete(dismissedChoices.keys().next().value);
      return;
    }
    const current = resolve(actor.uuid);
    const fresh = current && [...maximumRules(current)].find(row => row.effect.uuid === effect.uuid && row.id === id && row.filter.choose);
    if (!fresh) return;
    const eligible = matchingPools(poolsFor(current), fresh.filter.flags);
    if (!selectedPool(current, fresh, eligible) && eligible.some(pool => pool.id === poolId)) {
      await fresh.effect.setFlag(MODULE_ID, `${POWER_POINT_CHOICES}.${id}`, {actorUuid: current.uuid, effectUuid: fresh.effect.uuid, poolId});
    }
  }).catch(error => console.error(`${MODULE_ID} | Power Points selection`, error)).finally(() => pendingChoices.delete(key));
}

function applyMaximums(actor) {
  const pools = actor.system.powerPoints;
  if (!pools) return;
  const rules = [...maximumRules(actor)].sort((left, right) =>
    Number(left.change.phase === "final") - Number(right.change.phase === "final") || (left.change.priority ?? 0) - (right.change.priority ?? 0));
  if (rules.length) {
    const available = poolsFor(actor);
    const adjusted = new Map();
    for (const rule of rules) {
      let eligible = matchingPools(available, rule.filter.flags);
      if (rule.filter.choose) {
        const selected = selectedPool(actor, rule, eligible);
        if (!selected) requestSelection(actor, rule, eligible);
        eligible = selected ? [selected] : eligible.length === 1 ? eligible : [];
      }
      for (const {key} of eligible) {
        adjusted.set(key, adjustedPoolMaximum(adjusted.get(key) ?? pools[key].max, rule.change.type, rule.amount));
      }
    }
    for (const [key, max] of adjusted) pools[key].max = Math.max(0, Math.round(max));
  }
  // Clamp usable points to the prepared maximum while preserving the stored pool.
  for (const pool of Object.values(pools)) if (pool.value > pool.max) pool.value = pool.max;
}

const restorationQueue = new Map();
export async function restorePowerPoints(effect, behaviour, userId) {
  const actor = effect.actor;
  const formula = restoreFormula(behaviour.formula, effect);
  if (!isDamageFormula(formula)) throw new Error(label("InvalidFormula"));
  const filter = poolFilter(behaviour);
  const eligible = matchingPools(poolsFor(actor), filter.flags);
  if (!eligible.length) return;
  let selected;
  if (filter.choose) {
    selected = eligible.length === 1 ? eligible[0].id
      : await askPool(actor, filter.flags, true, effect.getFlag(MODULE_ID, "hideFromPlayers"), userId);
    if (!selected) return;
  }
  return enqueue(restorationQueue, actor.uuid, async () => {
    let current = resolve(actor.uuid);
    if (!current?.isOwner) return;
    const eligiblePools = document => matchingPools(poolsFor(document), filter.flags).filter(pool => !filter.choose || pool.id === selected);
    if (!eligiblePools(current).some(({key}) => {
      const pool = current.system.powerPoints[key];
      return pool.value < pool.max;
    })) return;
    const rolled = (await new Roll(formula).evaluate({allowInteractive: false})).total;
    current = resolve(actor.uuid);
    if (!current?.isOwner) return;
    const changes = Object.create(null);
    for (const {key} of eligiblePools(current)) {
      const pool = current.system.powerPoints[key];
      if (!pool) continue;
      const value = restoredPoolValue(pool, current._source.system.powerPoints?.[key], rolled);
      if (value !== null) changes[key] = {value};
    }
    if (Object.keys(changes).length) await current.update({system: {powerPoints: changes}});
  });
}

export function registerPowerPoints() {
  CONFIG.queries[choiceQuery] = choosePool;
  wrapMethod(CONFIG.Actor.documentClass.prototype, "applyActiveEffects", function (original, phase, ...args) {
    if (phase !== "final" || !this.system.powerPoints) return original(phase, ...args);
    return withSuppressionScope(this, () => {
      const applied = original(phase, ...args);
      applyMaximums(this);
      return applied;
    });
  }, "power-points");
  Hooks.on("updateActiveEffect", (effect, changes) => {
    if (changes.disabled !== true) return;
    for (const key of dismissedChoices.keys()) if (key.startsWith(`${effect.uuid}:`)) dismissedChoices.delete(key);
  });
  Hooks.once("ready", () => {
    const actors = new Set([...game.actors, ...(canvas.scene?.tokens.contents ?? []).filter(token => !token.actorLink).map(token => token.actor)]);
    for (const actor of actors) if (actor?.system.powerPoints && authority(actor)?.id === game.user.id) {
      const rules = [...maximumRules(actor)].filter(rule => rule.filter.choose);
      if (!rules.length) continue;
      const pools = poolsFor(actor);
      for (const rule of rules) {
        const eligible = matchingPools(pools, rule.filter.flags);
        if (!selectedPool(actor, rule, eligible)) requestSelection(actor, rule, eligible);
      }
    }
  });
}
