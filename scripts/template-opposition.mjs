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
  if (Number.isSafeInteger(request.targetNumber)) return {source: message, targetNumber: request.targetNumber};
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
  return cast;
}
