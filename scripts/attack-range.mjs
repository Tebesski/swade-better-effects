export const ATTACK_RANGE_FLAGS = ["short-range", "medium-range", "long-range", "extreme-range"];

export function parseAttackRange(range) {
  if (typeof range !== "string") return;
  const text = range.replace(/["″]/g, "").replace(/\s*(?:inches|inch|in\.?)\s*$/i, "");
  if (!/^\s*(?:\d+(?:\.\d+)?|\.\d+)(?:\s*\/\s*(?:\d+(?:\.\d+)?|\.\d+)){2}\s*$/.test(text)) return;
  const [short, medium, long] = text.split("/").map(Number);
  if (short > 0 && short < medium && medium < long && Number.isFinite(long)) return [short, medium, long];
}

export function attackRangeBand(distance, [short, medium, long]) {
  if (!Number.isFinite(distance) || distance < 0) return;
  return ATTACK_RANGE_FLAGS[distance <= short ? 0 : distance <= medium ? 1 : distance <= long ? 2 : 3];
}

export function attackRanges(actor, item, options) {
  if (options.kind !== "trait" || options.rangeAttack === false || !item) return;
  const action = item.system.actions?.additional?.[options.action];
  if (["damage", "resist", "macro"].includes(action?.type)) return;
  if (item.type === "weapon" || item.type === "shield" && item.system?.isMelee) {
    const fighting = options.skill?.system?.swid === "fighting" || options.skill?.name?.toLowerCase() === "fighting";
    if (item.system.isRanged === false || item.system.isMelee && fighting) return;
  } else if (item.type !== "power" || !item.system.damage || Object.values(item.system.templates ?? {}).some(Boolean)) return;

  const targets = options.rangeTargets ?? [...(game.user.targets ?? [])].map(target => target.document);
  if (!targets.length) return;
  const range = game.modules.get("swade-better-combat")?.api?.weaponRangeInput?.(item, options.action)
    ?? (action?.range?.trim() || item.system.range);
  const bands = parseAttackRange(range);
  if (!bands) return;
  const sourceActor = item.actor?.type === "vehicle" ? item.actor : actor;
  const source = (sourceActor === actor ? options.token : undefined)
    ?? sourceActor?.token ?? sourceActor?.getActiveTokens?.(false, true)?.[0];
  const grid = source?.parent?.grid;
  if (!grid) return;

  const origin = source.getCenterPoint();
  const entries = [];
  for (const target of targets) {
    if (!target?.uuid || target.parent !== source.parent) continue;
    const flag = attackRangeBand(grid.measurePath([origin, target.getCenterPoint()]).distance, bands);
    if (flag) entries.push({uuid: target.uuid, flag});
  }
  if (entries.length) return entries;
}

export function rollFlagsAtTarget(context, uuid) {
  if (!context.attackRanges || !uuid) return context.roll;
  const range = context.attackRanges.find(target => target.uuid === uuid)?.flag;
  if (range && context.roll.includes(range) && !context.roll.some(flag => flag !== range && ATTACK_RANGE_FLAGS.includes(flag))) return context.roll;
  const flags = context.roll.filter(flag => !ATTACK_RANGE_FLAGS.includes(flag));
  if (range) flags.push(range);
  return flags;
}
