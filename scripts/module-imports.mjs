// Only the local test runner has sibling directories. Forge versions each module separately.
export async function moduleScriptBase(id) {
  const api = globalThis.game?.modules?.get("swade-better-setting")?.api;
  if (api?.moduleScriptBase) return api.moduleScriptBase(id);
  if (import.meta.url.startsWith("file:")) {
    const local = await import("../../swade-better-setting/scripts/module-imports.mjs");
    return local.moduleScriptBase(id);
  }
  return new URL(`${foundry.utils.getRoute(`modules/${id}`)}/`, window.location.href);
}
