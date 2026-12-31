import {t as sbsI18n} from "./i18n.mjs";
import {rollTarget} from "./flags.mjs";
import {normalizeFlags} from "./rules.mjs";
import {loadDamageHistory, readDamageHistory, recordedDamageTargets} from "./damage-history.mjs";

export function flagList(flags) {
  const list = document.createElement("div");
  list.className = "sbe-roll-flags";
  for (const flag of normalizeFlags(flags)) {
    const badge = document.createElement("span");
    badge.className = "sbe-flag";
    badge.textContent = flag;
    list.append(badge);
  }
  if (!list.children.length) {
    const empty = document.createElement("span");
    empty.className = "hint";
    empty.textContent = sbsI18n("swade-better-effects.UI.Noflags_50aa828f5b");
    list.append(empty);
  }
  return list;
}

function accordion(label, className) {
  const details = document.createElement("details");
  details.className = `sbe-chat-flags ${className}`;
  const summary = document.createElement("summary");
  summary.textContent = label;
  details.append(summary);
  return details;
}

export function messageCalledShot(message) {
  if (message.flags?.["swade-better-mounts"]?.redirectedShot) return null;
  return message.flags?.["swade-better-called-shots"]?.shot
    ?? message.significantRoll?.options?.["swade-better-called-shots"];
}

export function messageTargets(message, context) {
  const shot = messageCalledShot(message);
  if (shot?.tokenUuid) {
    const target = foundry.utils.fromUuidSync(shot.tokenUuid);
    return target ? [target] : [];
  }
  const scene = game.scenes.get(message.speaker?.scene) ?? canvas.scene;
  const toolsTargets = message.flags?.["swade-tools"]?.usetarget;
  const saved = message.getFlag("swade", "targets");
  const legacy = toolsTargets ? String(toolsTargets).split(",").map(id => scene?.tokens.get(id)?.uuid) : null;
  const uuids = message.flags?.["swade-better-combat"]?.attack || message.flags?.["swade-better-combat"]?.damage
    ? saved?.map(target => target.uuid) ?? context.targetUuids ?? []
    : legacy ?? saved?.map(target => target.uuid) ?? context.targetUuids ?? [];
  return [...new Set(uuids.filter(Boolean))].map(uuid => foundry.utils.fromUuidSync(uuid)).filter(Boolean);
}

export function refreshMountedChatMessage(message) {
  if (!message || message.visible === false || message.isContentVisible === false) return;
  const selector = `.message[data-message-id="${CSS.escape(message.id)}"]`;
  for (const chat of [ui.chat, ui.chat?.popout]) {
    if (chat?.rendered && chat.element.querySelector(selector)) {
      return chat.updateMessage(message, {notify: false});
    }
  }
}

export function renderChatFlags(message, html, context, targets) {
  const content = html.querySelector(".message-content") ?? html;
  const roll = accordion(sbsI18n("swade-better-effects.UI.BetterEffectsflags_3bb5f82be2"), "sbe-chat-roll-flags");
  roll.append(flagList(context.roll));
  content.append(roll);
  if (context.opposed?.length) {
    const opposed = accordion(sbsI18n("SBE.OpposingRollFlags"), "sbe-chat-opposed-flags");
    opposed.append(flagList(context.opposed));
    content.append(opposed);
  }

  // isGM includes Assistant GMs. Never put defender flags into shared message data
  // or even into the DOM of a player client.
  if (!game.user.isGM) return;
  void loadDamageHistory(message).catch(error => console.error("swade-better-effects | Damage history", error))
    .then(() => renderTargetFlags(message, html, context, content, targets));
}

function renderTargetFlags(message, html, context, content, resolved) {
  const targets = resolved ? [...resolved] : messageTargets(message, context);
  const known = new Set(targets.map(token => token.uuid));
  for (const record of recordedDamageTargets(message)) if (!known.has(record.target.uuid)) {
    targets.push(record.target);
    known.add(record.target.uuid);
  }
  if (!targets.length) return;
  const rows = new Map();
  for (const row of html.querySelectorAll(".sbe-target-row")) {
    if (!rows.has(row.dataset.tokenUuid)) rows.set(row.dataset.tokenUuid, row);
  }
  let targetFlags;
  for (const token of targets) {
    const flags = document.createElement("section");
    const recorded = readDamageHistory(message, token);
    const label = document.createElement("span");
    label.className = "hint";
    label.textContent = sbsI18n(recorded ? "SBE.TargetFlagsAtResolution" : "SBE.CurrentTargetFlags");
    flags.append(label, flagList(recorded?.flags ?? rollTarget(context, token).flags));
    const row = rows.get(token.uuid);
    if (row) {
      row.querySelector(".sbe-target-flags")?.append(flags);
      continue;
    }
    if (!targetFlags) {
      targetFlags = accordion(sbsI18n("swade-better-effects.Chat.TargetFlags"), "sbe-chat-target-flags");
      content.append(targetFlags);
    }
    const section = document.createElement("section"), name = document.createElement("strong");
    name.textContent = token.name;
    section.append(name, flags);
    targetFlags.append(section);
  }
}
