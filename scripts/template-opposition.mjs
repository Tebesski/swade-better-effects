import {traitName} from "./request-data.mjs";

export function templateOppositionRequests(message) {
  const requests = message?.flags?.["swade-better-templates"]?.opposedRolls;
  return Array.isArray(requests) ? requests : [];
}

function canRead(message, user) {
  return user.id === message.author?.id ? !message.blind || user.isGM
    : !message.whisper.length || message.whisper.includes(user.id);
}

export function templateOpposition(message, targetUuid, user, resolveCast) {
  const request = templateOppositionRequests(message).find(request =>
    Array.isArray(request?.targetUuids) && request.targetUuids.includes(targetUuid));
  if (!request) return null;
  const trait = typeof request.trait === "string" ? request.trait.trim() : "";
  if (Number.isSafeInteger(request.targetNumber)) return {source: message, targetNumber: request.targetNumber, ...(trait ? {trait} : {})};
  if (!request.castMessageId || request.castMessageId === message.id) return null;
  const cast = resolveCast(request.castMessageId);
  if (!cast || !canRead(cast.source, user)) return null;
  // A response writes its TN and roll details to the card. Every reader of that
  // card must already be allowed to see the roll supplying the TN.
  if (cast.source.whisper.length) {
    if (!message.whisper.length || !message.whisper.every(id => cast.source.whisper.includes(id)
      || id === cast.source.author?.id && (!cast.source.blind || cast.source.author?.isGM))) return null;
    if (message.author && canRead(message, message.author) && !canRead(cast.source, message.author)) return null;
  }
  return trait ? {...cast, trait} : cast;
}
export function requiredOpposedTrait(actor, reference, attributes) {
  if (!reference) return null;
  const matches = value => traitName(value) === traitName(reference);
  const attribute = attributes.find(({key, name}) => matches(key) || matches(name));
  if (attribute) return {...attribute, kind: "attribute"};
  const skill = actor.items.find(item => item.type === "skill" && (matches(item.name) || matches(item.system.swid)));
  return skill ? {kind: "skill", key: skill.id, name: skill.name} : {kind: "untrained", key: null, name: reference};
}
