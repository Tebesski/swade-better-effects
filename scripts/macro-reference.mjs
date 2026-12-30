import {t} from "./i18n.mjs";

export async function resolveMacro(uuid) {
  if (typeof uuid !== "string" || !uuid.trim()) return null;
  const macro = await foundry.utils.fromUuid(uuid.trim()).catch(() => null);
  return macro?.documentName === "Macro" && macro.canExecute ? macro : null;
}

export function mountMacroReference(field) {
  const input = field.querySelector('[name="macroUuid"]');
  const link = field.querySelector("button");
  async function refresh() {
    const uuid = input.value;
    const macro = await resolveMacro(uuid);
    if (!field.isConnected || uuid !== input.value) return;
    link.hidden = !macro;
    if (!macro) return;
    link.querySelector("img").src = macro.img;
    link.querySelector("span").textContent = macro.name;
    link.onclick = () => macro.sheet.render({force: true});
  }
  field.addEventListener("dragover", event => event.preventDefault());
  field.addEventListener("drop", async event => {
    event.preventDefault();
    event.stopPropagation();
    if (input.matches(":disabled")) return;
    const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
    const macro = data.type === "Macro" ? await resolveMacro(data.uuid) : null;
    if (!macro) return ui.notifications.warn(t("swade-better-effects.UI.Dropamacroyoucanexecute_2d961bf042"));
    input.value = macro.uuid;
    await refresh();
  });
  input.addEventListener("change", refresh);
  void refresh();
}
