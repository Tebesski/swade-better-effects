import {MODULE_ID} from "./constants.mjs";
import {t} from "./i18n.mjs";

const packName = "sbe-damage-history";
const storeKey = "damageHistory";
const packForHistory = () => game.packs?.get(`world.${packName}`);
const documentFor = message => packForHistory()?.get(message.id);
const keyFor = result => encodeURIComponent(result).replaceAll(".", "%2E");
let opening;
const pending = new Map();
const reads = new Map();

async function createPack() {
  const pack = await foundry.documents.collections.CompendiumCollection.createCompendium({
    name: packName, label: t("SBE.PrivateDamageHistory"), type: "JournalEntry", package: "world"
  });
  await pack.configure({locked: false, ownership: {PLAYER: "NONE", TRUSTED: "NONE", ASSISTANT: "OWNER"}});
  return pack;
}

async function openPack() {
  if (!opening && !packForHistory()) opening = createPack().finally(() => { opening = undefined; });
  const pack = opening ? await opening : packForHistory();
  if (pack.documentName !== "JournalEntry" || pack.locked || pack.ownership.PLAYER !== "NONE" || pack.ownership.TRUSTED !== "NONE") {
    throw new Error(t("SBE.DamageHistoryUnavailable"));
  }
  return pack;
}

function loadDocument(pack, id) {
  if (!pack?.index.has(id)) return;
  const document = pack.get(id);
  if (document) return document;
  const pending = reads.get(id);
  if (pending) return pending;
  const task = pack.getDocument(id).finally(() => reads.delete(id));
  reads.set(id, task);
  return task;
}

export async function loadDamageHistory(message) {
  if (game.user.isGM) await loadDocument(packForHistory(), message.id);
}

export function readDamageHistory(message, token, result) {
  if (!game.user.isGM) return;
  const target = documentFor(message)?.flags[MODULE_ID]?.[storeKey]?.[token.id];
  return result ? target?.results?.[keyFor(result)] : target?.results?.[target.latest];
}

export function recordedDamageTargets(message) {
  if (!game.user.isGM) return [];
  const targets = documentFor(message)?.flags[MODULE_ID]?.[storeKey] ?? {};
  return Object.values(targets).map(target => target.results?.[target.latest]).filter(record => record?.target?.uuid);
}

export async function recordDamageHistory(message, token, result, flags, undo) {
  // Copy only the removed documents to private storage. Keep the public undo
  // summary compatible with existing damage cards and Better Combat.
  const sources = Object.fromEntries(undo?.effects.filter(change => change.removedSource)
    .map(({id, removedSource}) => [id, removedSource]) ?? []);
  if (undo) for (const change of undo.effects) delete change.removedSource;
  if (!game.messages.has(message.id)) return;
  const key = keyFor(result);
  const task = (pending.get(message.id) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const pack = await openPack();
    if (!game.messages.has(message.id)) return;
    const document = await loadDocument(pack, message.id);
    const record = {flags, sources, target: {id: token.id, uuid: token.uuid, name: token.name}};
    const path = `flags.${MODULE_ID}.${storeKey}.${token.id}`;
    if (document) {
      await document.update({[`${path}.latest`]: key, [`${path}.results.${key}`]: record});
    } else {
      const data = {_id: message.id, name: t("SBE.PrivateDamageHistory"),
        ownership: {default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE},
        flags: {[MODULE_ID]: {[storeKey]: {[token.id]: {latest: key, results: {[key]: record}}}}}};
      try { await CONFIG.JournalEntry.documentClass.create(data, {pack: pack.collection, keepId: true}); }
      catch (error) {
        const concurrent = await loadDocument(pack, message.id);
        if (!concurrent) throw error;
        await concurrent.update({[`${path}.latest`]: key, [`${path}.results.${key}`]: record});
      }
    }
  }).finally(() => { if (pending.get(message.id) === task) pending.delete(message.id); });
  pending.set(message.id, task);
  await task;
}

export function registerDamageHistory() {
  Hooks.on("deleteChatMessage", async message => {
    if (!game.user.isActiveGM) return;
    try {
      await loadDamageHistory(message);
      await documentFor(message)?.delete();
    } catch (error) {
      console.error(`${MODULE_ID} | Damage history`, error);
    }
  });
}
