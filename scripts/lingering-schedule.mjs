import {MODULE_ID} from "./constants.mjs";
import {t} from "./i18n.mjs";
import {postEffectChat} from "./effect-chat.mjs";
import {wrapMethod} from "./effects.mjs";
import {resolveMacro} from "./macro-reference.mjs";
import {restorePowerPoints} from "./power-points.mjs";
import {LINGERING_APPLIED_TURN, LINGERING_SCHEDULE, hasLingeringSchedule, lingeringBehaviours, lingeringCombatRound, scheduledLingeringRows} from "./lingering-effects.mjs";

const macroQuery = `${MODULE_ID}.lingeringMacro`;
const none = {fired: {}};
const text = (key, data) => t(`SBE.Lingering.${key}`, data);
const resolve = uuid => uuid ? foundry.utils.fromUuidSync(uuid) : null;
const configFor = effect => effect.getFlag(MODULE_ID, "lingering");
const scheduleFor = effect => {
  const stored = effect.getFlag(MODULE_ID, LINGERING_SCHEDULE);
  return stored?.effectUuid === effect.uuid ? stored : none;
};

export function lingeringCombatant(actor) {
  const tokenUuid = actor.token?.uuid;
  const match = combat => combat?.active && combat.combatants.find(entry => tokenUuid
    ? entry.token?.uuid === tokenUuid
    : entry.actorId === actor.id && (!entry.token || entry.token.actorLink));
  const current = game.combat;
  const entry = match(current);
  if (entry) return entry;
  for (const combat of game.combats) {
    if (combat === current) continue;
    const other = match(combat);
    if (other) return other;
  }
}

async function executeMacro({effectUuid, tokenUuid, combatId, behaviourId, activation}, {user}) {
  const effect = resolve(effectUuid);
  const actor = effect?.actor;
  if (!actor || !effect.modifiesActor || !actor.testUserPermission(game.user, "OWNER")) return false;
  if (!user.isSelf && user.id !== game.users.activeGM?.id) return false;
  const schedule = effect.getFlag(MODULE_ID, LINGERING_SCHEDULE);
  const config = configFor(effect);
  if (!config?.enabled || schedule?.effectUuid !== effectUuid || schedule.activation !== activation
    || !schedule.fired?.[behaviourId]) return false;
  const row = lingeringBehaviours(config).find(row => row.id === behaviourId && row.type === "macro");
  if (!row) return false;
  const tokenDocument = resolve(tokenUuid);
  if (tokenDocument && tokenDocument.actor?.uuid !== actor.uuid) return false;
  const macro = await resolveMacro(row.macroUuid);
  if (!macro) throw new Error(text("MacroUnavailable"));
  await macro.execute({actor, effect, item: effect.parent.documentName === "Item" ? effect.parent : null,
    token: tokenDocument?.object ?? null, tokenDocument, speaker: ChatMessage.getSpeaker({actor, token: tokenDocument}),
    combat: combatId ? game.combats.get(combatId) : null, lingering: {round: row.round, timing: row.timing, behaviourId}});
  return true;
}

async function dispatchMacro(effect, token, combat, row, activation, userId) {
  const actor = effect.actor;
  // A player-owned effect can reference a macro, but cannot make it run with GM permissions.
  const players = game.users.filter(user => !user.isGM && actor.testUserPermission(user, "OWNER"));
  const executor = players.find(user => user.active && user.id === userId)
    ?? players.find(user => user.active && user.character?.uuid === actor.uuid)
    ?? players.find(user => user.active) ?? (!players.length ? game.user : null);
  if (!executor) throw new Error(text("MacroOwnerOffline", {name: actor.name}));
  const data = {effectUuid: effect.uuid, tokenUuid: token?.uuid, combatId: combat?.id, behaviourId: row.id, activation};
  const ran = executor.isSelf ? await executeMacro(data, {user: game.user}) : await executor.query(macroQuery, data);
  if (!ran) throw new Error(text("MacroUnavailable"));
}

export function registerLingeringSchedule(enqueue, requestFor) {
  CONFIG.queries[macroQuery] = executeMacro;

  function run(candidate, {combat, token, round, timing, immediate = false, userId}) {
    return enqueue(candidate.uuid, async () => {
      const effect = resolve(candidate.uuid);
      if (!effect?.modifiesActor) return;
      if (!immediate && timing === "start" && effect.isTemporary && effect.duration.units === "rounds"
        && (!effect.duration.expiry || effect.duration.expiry === "roundStart")
        && effect._prepareDuration({...effect.duration}, {round}).remaining <= 0) return;
      const previous = scheduleFor(effect);
      const applied = effect.getFlag(MODULE_ID, LINGERING_APPLIED_TURN);
      const relative = immediate ? 1 : lingeringCombatRound(applied, previous, combat.id, round);
      if (relative === null || relative < 1) return;
      const activation = previous.activation ?? foundry.utils.randomID();
      const schedule = {...previous, effectUuid: effect.uuid, activation, fired: {...previous.fired}};
      if (combat && !schedule.combatId) {
        schedule.combatId = combat.id;
        schedule.firstRound = round - relative + 1;
      }
      const originalConfig = configFor(effect);
      const due = scheduledLingeringRows(originalConfig, schedule.fired, relative, timing, immediate);
      if (!due.length) {
        // An effect received outside combat needs an anchor even when nothing is due in round one.
        if (schedule.combatId && !previous.combatId) await effect.setFlag(MODULE_ID, LINGERING_SCHEDULE, schedule);
        return;
      }
      for (const candidateRow of due) {
        const current = resolve(candidate.uuid);
        const config = current && configFor(current);
        if (!current?.modifiesActor || !config?.enabled) break;
        const row = config === originalConfig ? candidateRow
          : scheduledLingeringRows(config, schedule.fired, relative, timing, immediate).find(entry => entry.id === candidateRow.id);
        if (!row) continue;
        if (row.type === "roll" && !game.user.isActiveGM) continue;
        schedule.fired[row.id] = true;
        await current.setFlag(MODULE_ID, LINGERING_SCHEDULE, schedule);
        try {
          if (row.type === "message") await postEffectChat(current.actor, token, {rule: row.message, effect: current}, userId);
          else if (row.type === "macro") await dispatchMacro(current, token, combat, row, activation, userId);
          else if (row.type === "restore-power-points") {
            const restoration = restorePowerPoints(current, row, userId);
            if (row.choose) void restoration.catch(error => console.error(`${MODULE_ID} | Restore Power Points`, error));
            else await restoration;
          }
          else await requestFor(current, row, token, `round:${activation}:${relative}:${timing}`);
        } catch (error) {
          console.error(`${MODULE_ID} | Lingering behaviour`, error);
          ui.notifications.warn(error.message);
        }
      }
    });
  }

  function applied(effect, options, userId) {
    const actor = effect.actor;
    if (options.revertingDamage || !actor || !hasLingeringSchedule(configFor(effect))) return;
    const authority = game.users.activeGM ?? game.users.find(user => user.active && actor.testUserPermission(user, "OWNER"));
    if (!authority?.isSelf || !effect.modifiesActor) return;
    const entry = lingeringCombatant(actor);
    const combat = entry?.parent?.started ? entry.parent : null;
    const token = entry?.token ?? actor.token ?? actor.getActiveTokens(false, true)[0];
    void run(effect, {combat, token, round: combat?.round, timing: "start", immediate: true, userId});
  }
  Hooks.on("createActiveEffect", applied);
  Hooks.on("createItem", (item, options, userId) => { if (item.actor) for (const effect of item.effects) applied(effect, options, userId); });
  Hooks.on("updateActiveEffect", (effect, changes, options, userId) => {
    if (changes.disabled === false || options.sbeActivateLingering) applied(effect, options, userId);
  });

  for (const [method, timing] of [["_onStartRound", "start"], ["_onEndRound", "end"]]) {
    wrapMethod(CONFIG.Combat.documentClass.prototype, method, async function (original, context) {
      await original(context);
      if (!game.user.isActiveGM || !this.active || context.skipped || !context.round) return;
      const visited = new Set();
      for (const entry of this.combatants) {
        const actor = entry.actor;
        if (!actor || visited.has(actor.uuid)) continue;
        visited.add(actor.uuid);
        // Snapshot candidates before running actions which may add or remove effects.
        const effects = [...actor.allApplicableEffects()].filter(effect => hasLingeringSchedule(configFor(effect)));
        for (const effect of effects) {
          const schedule = scheduleFor(effect);
          const relative = lingeringCombatRound(effect.getFlag(MODULE_ID, LINGERING_APPLIED_TURN), schedule, this.id, context.round);
          if (relative === null || relative < 1) continue;
          if (schedule.combatId && !scheduledLingeringRows(configFor(effect), schedule.fired, relative, timing).length) continue;
          if (!effect.modifiesActor) continue;
          await run(effect, {combat: this, token: entry.token, round: context.round, timing})
            .catch(error => console.error(`${MODULE_ID} | Lingering round`, error));
        }
      }
    }, "lingering-round");
  }
}
