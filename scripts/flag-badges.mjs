import {normalizeFlag, normalizeFlags} from "./rules.mjs";

const separator = /[,;:\r\n]+/;

export function mountFlagBadges(value) {
  const localize = key => game.i18n.localize(`SBE.FlagBadges.${key}`);
  const field = document.createElement("div");
  field.className = "sbe-flag-badge-field";
  const list = document.createElement("div");
  list.className = "sbe-flag-badges";
  list.setAttribute("role", "list");
  const entry = document.createElement("input");
  entry.type = "text";
  entry.autocomplete = "off";
  entry.id = value.id;
  entry.disabled = value.disabled;
  entry.placeholder = localize("Add");
  const label = value.getAttribute("aria-label");
  if (label) entry.setAttribute("aria-label", label);
  value.id += "-value";
  value.type = "hidden";
  value.replaceWith(field);
  field.append(list, entry, value);
  entry.hidden = entry.disabled;

  const badges = new Map();
  const format = (key, flag) => game.i18n.format(`SBE.FlagBadges.${key}`, {flag});
  const setFlags = flags => {
    const next = normalizeFlags(flags).join(", ");
    if (next === value.value) return;
    value.value = next;
    for (const type of ["input", "change"]) value.dispatchEvent(new Event(type, {bubbles: true}));
  };
  const commit = () => {
    if (entry.disabled) return;
    const additions = normalizeFlags(entry.value.split(separator));
    entry.value = "";
    if (additions.length) setFlags([...normalizeFlags(value.value), ...additions]);
  };
  const makeBadge = flag => {
    const badge = document.createElement("span");
    badge.className = "sbe-flag-badge";
    badge.setAttribute("role", "listitem");
    if (entry.disabled) {
      badge.textContent = flag;
      return badge;
    }
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "sbe-flag-badge-edit";
    edit.textContent = flag;
    edit.title = edit.ariaLabel = format("Edit", flag);
    let cancelEdit;
    edit.addEventListener("click", () => {
      const editor = document.createElement("input");
      editor.type = "text";
      editor.className = "sbe-flag-badge-editor";
      editor.autocomplete = "off";
      editor.ariaLabel = edit.ariaLabel;
      editor.value = flag;
      const finish = (save, refocus) => {
        if (!cancelEdit) return;
        cancelEdit = undefined;
        if (!editor.isConnected) return;
        const replacement = (save && normalizeFlag(editor.value)) || flag;
        editor.replaceWith(edit);
        badge.classList.remove("editing");
        if (replacement !== flag) {
          setFlags([...normalizeFlags(value.value).filter(current => current !== flag), replacement]);
        }
        if (refocus) (badges.get(replacement)?.querySelector(".sbe-flag-badge-edit") ?? entry).focus();
      };
      cancelEdit = () => finish(false, false);
      editor.addEventListener("change", event => event.stopImmediatePropagation());
      editor.addEventListener("blur", () => finish(true, false));
      editor.addEventListener("keydown", event => {
        if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        finish(event.key === "Enter", true);
      });
      edit.replaceWith(editor);
      badge.classList.add("editing");
      editor.focus();
      editor.select();
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "sbe-flag-badge-remove";
    remove.title = remove.ariaLabel = format("Remove", flag);
    remove.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
    remove.addEventListener("pointerdown", event => {
      if (badge.classList.contains("editing")) event.preventDefault();
    });
    remove.addEventListener("click", () => {
      cancelEdit?.();
      setFlags(normalizeFlags(value.value).filter(current => current !== flag));
      entry.focus();
    });
    badge.append(edit, remove);
    return badge;
  };
  const sync = () => {
    const flags = normalizeFlags(value.value);
    const active = new Set(flags);
    for (const [flag, badge] of badges) if (!active.has(flag)) {
      badge.remove();
      badges.delete(flag);
    }
    flags.forEach((flag, index) => {
      if (!badges.has(flag)) badges.set(flag, makeBadge(flag));
      const badge = badges.get(flag);
      if (badge !== list.children[index]) list.insertBefore(badge, list.children[index] ?? null);
    });
  };
  entry.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      commit();
    } else if (event.key === "Escape" && entry.value) {
      event.preventDefault();
      event.stopPropagation();
      entry.value = "";
    }
  });
  const commitDelimited = () => { if (separator.test(entry.value)) commit(); };
  entry.addEventListener("input", event => { if (!event.isComposing) commitDelimited(); });
  entry.addEventListener("compositionend", commitDelimited);
  entry.addEventListener("paste", event => {
    const text = event.clipboardData?.getData("text/plain");
    if (!text || !separator.test(text)) return;
    event.preventDefault();
    const start = entry.selectionStart;
    const end = entry.selectionEnd;
    entry.value = entry.value.slice(0, start) + text.split(separator).join(",") + entry.value.slice(end);
    commit();
  });
  entry.addEventListener("change", event => {
    event.stopImmediatePropagation();
    commit();
  });
  value.addEventListener("input", sync);
  sync();
}
