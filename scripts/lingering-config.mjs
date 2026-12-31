import {t as sbsI18n} from "./i18n.mjs";
import {TEMPLATE} from "./constants.mjs";
import {isDamageFormula} from "./damage-formulas.mjs";
import {buildRollRequest} from "./requests.mjs";
import {lingeringBehaviours, outcomeEffects} from "./lingering-effects.mjs";
import {configureEffectChat} from "./effect-chat.mjs";
import {mountMacroReference, resolveMacro} from "./macro-reference.mjs";
import {powerPoolFields, readPoolFields} from "./power-points-fields.mjs";
import {restoreFormula} from "./power-points-data.mjs";

const text = (key, data) => sbsI18n(`SBE.Lingering.${key}`, data);
const behaviourName = type => type === "roll" ? sbsI18n("swade-better-effects.UI.Requestroll_b4fbd7b1e0")
  : type === "restore-power-points" ? sbsI18n("SBE.PowerPoints.Restore")
  : text(type === "message" ? "Message" : "Macro");

export async function resolveOutcomeEffect(uuid) {
  if (!uuid) return null;
  const source = await foundry.utils.fromUuid(uuid).catch(() => null);
  if (!source?.visible) return null;
  const effects = source.documentName === "ActiveEffect" ? [source]
    : source.documentName === "Item" ? source.effects.contents : [];
  return effects.length ? {source, effects} : null;
}

export function mountOutcomeEffect(row, fieldset, onChange = () => {}) {
  const field = row.matches(".sbe-outcome-effect") ? row : row.querySelector(".sbe-outcome-effect");
  const input = field.querySelector('[data-field="effect"]');
  const link = field.querySelector(".sbe-outcome-effect-link");
  const clear = field.querySelector(".sbe-outcome-effect-clear");
  const hint = field.querySelector(".sbe-outcome-effect-hint");
  let revision = 0;
  const refresh = async () => {
    const version = ++revision;
    const reference = await resolveOutcomeEffect(input.value);
    if (!field.isConnected || revision !== version) return;
    link.hidden = !reference;
    clear.hidden = !input.value;
    hint.hidden = !!reference;
    const list = field.closest(".sbe-outcome-effects");
    if (list) {
      const populated = [...list.querySelectorAll('[data-field="effect"]')].some(entry => entry.value);
      for (const heading of list.querySelectorAll("strong")) heading.hidden = populated;
    } else field.querySelector("strong").hidden = !!input.value;
    const removal = field.querySelector(".sbe-remove-with-parent");
    if (removal) removal.hidden = !input.value;
    hint.textContent = input.value ? sbsI18n("swade-better-effects.UI.Effectunavailable_74ddafacf0") : sbsI18n("swade-better-effects.UI.Dropaneffectoranitem_a0378c9b24");
    if (!reference) return;
    const {source} = reference;
    link.querySelector("img").src = source.img;
    link.querySelector("span").textContent = source.name;
    link.onclick = () => source.sheet?.render({force: true});
  };
  field.addEventListener("dragover", event => { if (!fieldset.disabled) event.preventDefault(); });
  field.addEventListener("drop", async event => {
    event.preventDefault();
    event.stopPropagation();
    if (fieldset.disabled) return;
    const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
    const reference = ["ActiveEffect", "Item"].includes(data.type) ? await resolveOutcomeEffect(data.uuid) : null;
    if (!reference) return ui.notifications.warn(sbsI18n("swade-better-effects.UI.DropanaccessibleActiveEffector_1271ff1384"));
    input.value = reference.source.uuid;
    onChange(field);
    await refresh();
  });
  clear.addEventListener("click", () => { input.value = ""; onChange(field); void refresh(); });
  void refresh();
}

function mountOutcomeEffects(row, fieldset) {
  const list = row.querySelector(".sbe-outcome-effects");
  const empty = list.lastElementChild.cloneNode(true);
  const changed = field => {
    if (!field.querySelector('[data-field="effect"]').value) {
      if (list.children.length > 1) field.remove();
      return;
    }
    // Keep an empty drop area available after the selected effects.
    if ([...list.children].every(entry => entry.querySelector('[data-field="effect"]').value)) {
      const next = empty.cloneNode(true);
      list.append(next);
      mountOutcomeEffect(next, fieldset, changed);
    }
  };
  for (const field of list.children) mountOutcomeEffect(field, fieldset, changed);
}

export function lingeringConfig(data = {}) {
  return {
    enabled: !!data.enabled, timing: data.timing === "start" ? "start" : "end",
    trait: data.trait ?? "vigor", tn: data.tn ?? 4, required: data.required ?? 1, followingTurns: data.followingTurns !== false,
    modifier: data.modifier ?? 0, tnMode: data.tnMode === "opposed" ? "opposed" : "value",
    opposedTraits: data.opposedTraits ?? "",
    outcomes: {
      fail: data.outcomes?.fail ?? {progress: 0, damage: "", message: ""},
      success: data.outcomes?.success ?? {progress: 1, damage: "", message: ""},
      ...(data.outcomes?.critical ? {critical: data.outcomes.critical} : {})
    },
    raises: data.raises ?? []
  };
}

export function lingeringOutcome(config, result) {
  if (result.outcome === "Critical failure") return config.outcomes.critical ?? config.outcomes.fail;
  if (result.outcome === "Failure") return config.outcomes.fail;
  const matched = config.raises.findLast(row => row.threshold <= result.raises);
  return matched ?? config.outcomes.success;
}

function wholeNumber(value, minimum, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < minimum) throw new Error(sbsI18n("swade-better-effects.UI.mustbeawholenumberof_06d27866ae", {p0: (label), p1: (minimum)}));
  return number;
}

function readRollConfig(panel, enabled) {
  const input = name => panel.querySelector(`[name="${name}"]`);
  const read = (row, minimum) => {
    const field = name => row.querySelector(`[data-field="${name}"]`).value.trim();
    const damage = field("damage");
    if (enabled && damage && !isDamageFormula(damage)) throw new Error(sbsI18n("swade-better-effects.UI.Enteravaliddamageformulasuch_fab5161a95"));
    const progress = enabled ? wholeNumber(field("progress"), 0, "Progress") : Number(field("progress"));
    const effects = [...row.querySelectorAll(".sbe-outcome-effect")].map(entry => ({
      uuid: entry.querySelector('[data-field="effect"]').value,
      removeWithParent: entry.querySelector('[data-field="removeWithParent"]').checked
    }));
    return {progress, damage, message: field("message"), effects: outcomeEffects({effects}),
      ...(minimum ? {threshold: enabled ? wholeNumber(field("threshold"), minimum, "Raises") : Number(field("threshold"))} : {})};
  };
  const outcomes = {};
  const raises = [];
  for (const row of panel.querySelectorAll("[data-outcome]")) {
    const kind = row.dataset.outcome;
    const outcome = read(row, kind === "raise" ? 1 : 0);
    if (kind === "raise") raises.push(outcome);
    else outcomes[kind] = outcome;
  }
  raises.sort((a, b) => a.threshold - b.threshold);
  if (enabled && new Set(raises.map(row => row.threshold)).size !== raises.length) throw new Error(sbsI18n("swade-better-effects.UI.Setadifferentthresholdforeach_ab446cebfc"));
  const trait = input("trait").value.trim();
  const tn = input("tn").value;
  const modifier = Number(input("modifier").value);
  const tnMode = input("tnMode").value;
  const opposedTraits = input("opposedTraits").value.trim();
  if (enabled) {
    buildRollRequest({trait, tn: tnMode === "value" ? tn : 4, modifier, allowFormula: true});
    if (tnMode === "opposed" && !opposedTraits.split(",").some(entry => entry.trim())) throw new Error(sbsI18n("swade-better-effects.UI.Chooseatleastoneopposingsource_8309941d31"));
  }
  return {timing: input("timing").value, followingTurns: input("followingTurns").checked, trait, tn: tn === "" ? 4 : Number(tn),
    modifier, tnMode, opposedTraits,
    required: enabled ? wholeNumber(input("required").value, 1, sbsI18n("swade-better-effects.UI.Successesneeded_8eb23cdb59")) : Number(input("required").value), outcomes, raises};
}

export async function configureLingering(data, actor) {
  const render = (name, data) => foundry.applications.handlebars.renderTemplate(`${TEMPLATE}/lingering-${name}.hbs`, data);
  const outcome = (key, label, value) => render("outcome", {key, label, ...value, effects: outcomeEffects(value),
    raise: key === "raise", optional: ["critical", "raise"].includes(key)});
  const critical = sbsI18n("swade-better-effects.UI.CriticalFailure_e551e13767");
  let traits, criticalTemplate, raiseTemplate;

  async function renderBehaviour(behaviour, open) {
    let roll;
    if (behaviour.type === "roll") {
      traits ??= [...Object.entries(CONFIG.SWADE.attributes).map(([key, attribute]) => ({value: key, label: game.i18n.localize(attribute.long)})),
        ...(actor?.items?.filter(item => item.type === "skill").map(item => ({value: item.name, label: item.name})) ?? [])];
      const config = lingeringConfig(behaviour);
      const outcomes = [outcome("fail", "Failure", config.outcomes.fail), outcome("success", "Success", config.outcomes.success)];
      if (config.outcomes.critical) outcomes.unshift(outcome("critical", critical, config.outcomes.critical));
      outcomes.push(...config.raises.map(value => outcome("raise", "Raise", value)));
      roll = await render("roll", {config, traits, traitList: `sbe-traits-${behaviour.id}`,
        opposed: config.tnMode === "opposed", start: config.timing === "start", rows: await Promise.all(outcomes)});
    }
    return render("behaviour", {id: behaviour.id, type: behaviour.type, label: behaviourName(behaviour.type), open, roll,
      repeat: behaviour.round === null, round: behaviour.round ?? 1, end: behaviour.timing === "end",
      message: behaviour.type === "message", macro: behaviour.type === "macro", macroUuid: behaviour.macroUuid,
      restore: behaviour.type === "restore-power-points", formula: behaviour.formula ?? ""});
  }

  const saved = lingeringBehaviours(data);
  const restorations = new Map(saved.filter(row => row.type === "restore-power-points").map(row => [row.id, row]));
  const messages = new Map(saved.filter(row => row.type === "message").map(row => [row.id, row.message]));
  const rows = await Promise.all(saved.map(row => renderBehaviour(row, saved.length === 1)));
  const content = await render("config", {config: {enabled: !!data?.enabled}, rows});

  function readConfig(form) {
    const enabled = form.elements.enabled.checked;
    const behaviours = [...form.querySelectorAll("[data-lingering-id]")].map(panel => {
      const {lingeringId: id, lingeringType: type} = panel.dataset;
      const repeated = type === "roll" && panel.querySelector("[data-lingering-frequency]").value === "turn";
      const rawRound = panel.querySelector("[data-lingering-round]").value;
      const round = repeated ? null : enabled ? wholeNumber(rawRound, 1, text("Round")) : Math.max(1, Number(rawRound) || 1);
      const timing = panel.querySelector("[data-lingering-timing]").value;
      const row = {id, type, round, timing};
      if (type === "message") {
        row.message = messages.get(id);
        if (enabled && !row.message) throw new Error(text("ConfigureMessage"));
      } else if (type === "macro") {
        row.macroUuid = panel.querySelector('[name="macroUuid"]').value.trim();
        if (enabled && !row.macroUuid) throw new Error(text("MacroUnavailable"));
      } else if (type === "restore-power-points") {
        row.formula = panel.querySelector("[data-restore-formula]").value.trim();
        if (enabled && (!row.formula || !isDamageFormula(restoreFormula(row.formula)))) throw new Error(sbsI18n("SBE.PowerPoints.InvalidFormula"));
        Object.assign(row, readPoolFields(panel));
      } else {
        const request = readRollConfig(panel, enabled);
        Object.assign(row, request, {timing: repeated ? request.timing : timing, followingTurns: repeated && request.followingTurns});
      }
      return row;
    });
    if (enabled && !behaviours.length) throw new Error(text("NoBehaviours"));
    return {enabled, behaviours};
  }

  function mountBehaviour(panel, fieldset) {
    const id = panel.dataset.lingeringId;
    const label = behaviourName(panel.dataset.lingeringType);
    const frequency = panel.querySelector("[data-lingering-frequency]");
    const round = panel.querySelector("[data-lingering-round]");
    const timing = panel.querySelector("[data-lingering-timing]");
    const refresh = () => {
      const repeated = frequency?.value === "turn";
      for (const field of panel.querySelectorAll("[data-lingering-fixed]")) field.hidden = repeated;
      const turn = panel.querySelector("[data-lingering-repeated]");
      if (turn) turn.hidden = !repeated;
      const when = repeated ? text("EveryTurn") : Number(round.value) === 1 && timing.value === "start" ? text("Immediate")
        : text("RoundSummary", {round: round.value, timing: text(timing.value === "start" ? "RoundStart" : "RoundEnd")});
      panel.querySelector("summary").textContent = `${label} · ${when}`;
    };
    frequency?.addEventListener("change", refresh);
    round.addEventListener("input", refresh);
    timing.addEventListener("change", refresh);
    refresh();

    panel.querySelector("[data-remove-lingering]").addEventListener("click", () => { messages.delete(id); panel.remove(); });
    panel.querySelector("[data-lingering-message]")?.addEventListener("click", async () => {
      const message = await configureEffectChat(messages.get(id), {scheduled: true});
      if (message && panel.isConnected) messages.set(id, message);
    });
    const macro = panel.querySelector("[data-lingering-macro]");
    if (macro) mountMacroReference(macro);
    panel.querySelector("[data-restore-pools]")?.append(powerPoolFields(restorations.get(id)));
    if (!frequency) return;

    const tnMode = panel.querySelector('[name="tnMode"]');
    const updateTN = () => {
      const opposed = tnMode.value === "opposed";
      panel.querySelector("[data-tn-value]").hidden = opposed;
      panel.querySelector("[data-tn-opposed]").hidden = !opposed;
    };
    tnMode.addEventListener("change", updateTN);
    updateTN();
    for (const button of panel.querySelectorAll("[data-pick-lingering]")) {
      button.addEventListener("click", () => {
        const api = game.modules.get("swade-better-setting")?.api;
        if (!api?.openTraitPicker) return ui.notifications.warn(sbsI18n("swade-better-effects.UI.BetterSettingstraitpickeris_8e7ee21eec"));
        api.openTraitPicker((value, entry) => {
          if (!panel.isConnected) return;
          const name = entry.kind === "attribute" ? game.i18n.localize(CONFIG.SWADE.attributes[value].long) : value;
          const input = panel.querySelector(`[name="${button.dataset.pickLingering}"]`);
          input.value = button.dataset.pickLingering === "trait" ? name
            : [...new Set([...input.value.split(",").map(value => value.trim()).filter(Boolean), name])].join(", ");
        }, {classes: ["sbe-app"]});
      });
    }
    const outcomes = panel.querySelector(".sbe-lingering-outcomes");
    const criticalButton = panel.querySelector('[data-add-outcome="critical"]');
    const refreshCritical = () => { criticalButton.hidden = !!outcomes.querySelector('[data-outcome="critical"]'); };
    const labelRaise = input => { input.closest("details").querySelector("summary").textContent =
      sbsI18n("swade-better-effects.UI.Raiseatleast_360c4924a8", {p0: input.value}); };
    for (const row of outcomes.querySelectorAll("[data-outcome]")) mountOutcomeEffects(row, fieldset);
    outcomes.addEventListener("input", event => { if (event.target.dataset.field === "threshold") labelRaise(event.target); });
    panel.addEventListener("click", async event => {
      const kind = event.target.closest("[data-add-outcome]")?.dataset.addOutcome;
      if (kind) {
        const template = kind === "raise"
          ? (raiseTemplate ??= outcome("raise", "Raise", {threshold: 1, ...lingeringConfig().outcomes.success}))
          : (criticalTemplate ??= outcome("critical", critical, lingeringConfig().outcomes.fail));
        const html = await template;
        if (!panel.isConnected || fieldset.disabled || (kind === "critical" && criticalButton.hidden)) return;
        const row = foundry.utils.parseHTML(html);
        row.open = true;
        outcomes.append(row);
        if (kind === "raise") {
          const input = row.querySelector('[data-field="threshold"]');
          const used = [...outcomes.querySelectorAll('[data-field="threshold"]')].filter(field => field !== input);
          input.value = Math.max(0, ...used.map(field => Number(field.value))) + 1;
          labelRaise(input);
        }
        mountOutcomeEffects(row, fieldset);
      }
      event.target.closest("[data-remove-outcome]")?.closest("[data-outcome]").remove();
      refreshCritical();
    });
    refreshCritical();
  }

  return foundry.applications.api.DialogV2.prompt({
    window: {title: sbsI18n("swade-better-effects.UI.LingeringEffect_366f9570e8")}, classes: ["sbe-app", "sbe-lingering-dialog"],
    position: {width: 570}, content, rejectClose: false,
    render: (_event, app) => {
      const form = app.element.querySelector("form");
      const fieldset = form.querySelector(".sbe-lingering-options");
      const list = fieldset.querySelector(".sbe-lingering-behaviours");
      const toggle = () => {
        const disabled = !form.elements.enabled.checked;
        fieldset.disabled = fieldset.inert = disabled;
        fieldset.setAttribute("aria-disabled", String(disabled));
      };
      form.elements.enabled.addEventListener("change", toggle);
      for (const panel of list.children) mountBehaviour(panel, fieldset);
      fieldset.querySelector("[data-add-lingering]").addEventListener("click", async () => {
        const type = form.elements.behaviourType.value;
        const panel = foundry.utils.parseHTML(await renderBehaviour({id: `b${foundry.utils.randomID()}`, type, round: 1, timing: "start"}, true));
        if (!list.isConnected || fieldset.disabled) return;
        list.append(panel);
        mountBehaviour(panel, fieldset);
        panel.scrollIntoView({block: "nearest"});
      });
      const validate = event => {
        try { readConfig(form); }
        catch (error) {
          event.preventDefault();
          event.stopImmediatePropagation();
          ui.notifications.warn(error.message);
        }
      };
      form.addEventListener("submit", validate, {capture: true});
      form.querySelector("button[type='submit']").addEventListener("click", validate, {capture: true});
      toggle();
    },
    ok: {label: sbsI18n("swade-better-effects.UI.Save_1509f561f2"), callback: async (_event, button) => {
      const config = readConfig(button.form);
      if (config.enabled) for (const row of config.behaviours) {
        if (row.type === "macro" && !await resolveMacro(row.macroUuid)) throw new Error(text("MacroUnavailable"));
      }
      return config;
    }}
  });
}
