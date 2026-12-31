import {t as sbsI18n} from "./i18n.mjs";
import {resolveObjectStats} from "./object-stats.mjs";
import {filterSuppressedModifiers} from "./default-flags.mjs";
import {inferredDamageFlags, pickDamageType, registerDamageTypes} from "./damage-types.mjs";
import {EFFECT_TYPE, ICON, MODULE_ID, TEMPLATE} from "./constants.mjs";
import {changeSignature, normalizeFlag, normalizeFlags, normalizePattern, testPredicate, resolveDamage, resolveTrait} from "./rules.mjs";
import {DocumentFlagsEditor, FlagLibrary, catalogFlags, documentFlags, injectFlagField, registerFlagHooks} from "./flags.mjs";
import {EffectItemSheet, editEffectSource, initialTemplateEffect, initializeWizard, injectEditorButtons, openAegis} from "./editors.mjs";
import {applyEffectTemplate, applyToSelected, collectRules, effectApplicationData, installConditionGate, installSheetDrops, registerCanvasDrops, wrapMethod} from "./effects.mjs";
import {damageAP, makeContext, messageContext, refreshPowerTrappings, registerRollHooks, setRollContext, tagRoll, traitAdjustment} from "./roll-context.mjs";
import {cleanRollNote} from "./roll-notes.mjs";
import {criticalFailure} from "./roll-outcomes.mjs";
import {applyAutomaticDamage, openDamageRequest, prepareDamage, renderDamageMessage, resolveMessageDamage} from "./damage.mjs";
import {initializeSwadeTools} from "./swade-tools.mjs";
import {installMapDialog} from "./map.mjs";
import {installEffectSuppression} from "./suppression.mjs";
import {castingTraitOpposition, installOpposedRolls, managesAttackRows, openOpposedRoll} from "./opposed.mjs";
import {automaticDamageCardUpdates, inlineDamageMessage, recordDamageResolution, rollInlineDamage, saveTemplateDamage} from "./inline-damage.mjs";
import {applyDamageFormula, damageRulesForTarget, sharedDamageRules, snapshotDamageFormulas} from "./damage-formulas.mjs";
import {buildRollRequest, configureRollRequest, generateRollRequest, installRollRequests, openBoundRollRequest, openRollRequest, postApplicationRequest, renderRollRequest, rollRequestedTrait} from "./requests.mjs";
import {migrateRollRequestLibrary, openRollRequestLibrary} from "./request-library.mjs";
import {powerRollModifier, setPowerPreparation} from "./power-rolls.mjs";
import {effectCatalog, pickEffect, registerEffectPicker} from "./effect-picker.mjs";
import {installInitiativeChat} from "./initiative-chat.mjs";
import {registerItemGrants} from "./item-effects.mjs";
import {registerImmunityNotices} from "./immunity-notices.mjs";
import {registerLingeringEffects} from "./lingering.mjs";
import {registerEffectDurations} from "./effect-duration.mjs";
import {installEffectText} from "./effect-text.mjs";
import {registerApplications, runDefensiveApplications, snapshotItemApplications} from "./applications.mjs";
import {openCombatAbilities} from "./combat-abilities.mjs";
import {installEffectImports} from "./effect-import.mjs";
import {installRestrictions} from "./restrictions.mjs";
import {initializeTemplateCopy} from "./effect-template.mjs";
import {registerTileLights} from "./light.mjs";
import {activeVisorTint, registerSenseVision} from "./sense-vision.mjs";
import {installEffectVisibility} from "./visibility.mjs";
import {registerOnsets} from "./onset.mjs";
import {damageFlagsFromAttack, registerFreeAttackPreset, withGrantedRollFlags} from "./roll-flags.mjs";
import {renderChatFlags} from "./chat-flags.mjs";
import {decorateEffectIcon, installEffectPanels, onEffectIconClick, removeLinkedDocument} from "./effect-panels.mjs";
import {registerEffectChat} from "./effect-chat.mjs";
import {registerCounterEffects} from "./counter-effects.mjs";
import {registerDamageHistory} from "./damage-history.mjs";
import {regenerationRules, regenerationStatus, registerRegeneration} from "./regeneration.mjs";
import {configureRegeneration} from "./regeneration-config.mjs";
import {defensePredicate} from "./defense-flags.mjs";
import {registerPowerPoints} from "./power-points.mjs";

class EffectTemplateData extends foundry.abstract.TypeDataModel {
  static defineSchema() { return {description: new foundry.data.fields.HTMLField()}; }
}

Hooks.once("init", () => {
  CONFIG.Item.dataModels[EFFECT_TYPE] = EffectTemplateData;
  CONFIG.Item.typeLabels[EFFECT_TYPE] = "TYPES.Item.swade-better-effects.effect";
  CONFIG.Item.typeIcons ??= {}; CONFIG.Item.typeIcons[EFFECT_TYPE] = "fa-solid fa-person-rays";
  foundry.applications.apps.DocumentSheetConfig.registerSheet(CONFIG.Item.documentClass, MODULE_ID, EffectItemSheet,
    {types: [EFFECT_TYPE], makeDefault: true, label: sbsI18n("swade-better-effects.UI.BetterEffects_1fa2054421")});
  // Some item sheet modules register a default for every item type, including
  // Effect templates. These templates use their own sheet and data model.
  wrapMethod(CONFIG.Item.documentClass.prototype, "_getSheetClass", function (original, ...args) {
    return this.type === EFFECT_TYPE ? EffectItemSheet : original(...args);
  });
  game.settings.register(MODULE_ID, "flagLibrary", {scope: "world", config: false, type: Array, default: []});
  registerEffectPicker();
  game.settings.registerMenu(MODULE_ID, "flags", {name: sbsI18n("swade-better-effects.UI.Flaglibrary_944c5ba1fc"), label: sbsI18n("swade-better-effects.UI.Manageeffectflags_b307b6b6a0"), hint: sbsI18n("swade-better-effects.UI.Createandmanagethesharedflags_1383db8478"),
    icon: "fa-solid fa-tags", type: FlagLibrary, restricted: true});
  CONFIG.queries[`${MODULE_ID}.resolveDamage`] = openDamageRequest;
  registerDamageTypes(); registerFlagHooks(); registerRollHooks();
  installRestrictions();
  registerItemGrants();
  registerImmunityNotices();
  installConditionGate();
  installEffectText();
  installEffectSuppression();
  installRollRequests();
  registerLingeringEffects();
  registerEffectDurations();
  installEffectVisibility();
  installEffectPanels();
  registerEffectChat();
  registerOnsets();
  registerCounterEffects();
  registerDamageHistory();
  registerRegeneration();
  registerPowerPoints();
  registerTileLights();
  registerSenseVision();
  registerApplications();
  Hooks.on("preCreateItem", item => {
    if (item.type !== EFFECT_TYPE) return;
    const img = item.img === CONFIG.Item.documentClass.DEFAULT_ICON ? ICON : item.img;
    if (item.effects.size) {
      initializeTemplateCopy(item);
      if (img !== item.img) item.updateSource({img});
      return;
    }
    const effect = initialTemplateEffect(item, img);
    item.updateSource({img, effects: [{_id: foundry.utils.randomID(), ...effect}]});
  });
});

Hooks.once("setup", async () => {
  registerFreeAttackPreset();
  const NativeWizard = game.swade.apps.ActiveEffectWizard;
  initializeWizard(); installSheetDrops(); registerCanvasDrops(); installMapDialog(); installOpposedRolls();
  installEffectImports();
  installInitiativeChat();
  Hooks.on("renderActiveEffectWizard", app => {
    if (app.constructor === NativeWizard && app.document?.isOwner) { app.close(); openAegis(app.document); }
  });
  game.modules.get(MODULE_ID).api = Object.freeze({supportsWeaponDamageRules: true, normalizeFlag, normalizeFlags, normalizePattern,
    damageAP, setRollContext, cleanRollNote, criticalFailure, effectApplicationData, applyDamageFormula, damageRulesForTarget, sharedDamageRules,
    testPredicate, resolveDamage, collectRules, prepareDamage, resolveObjectStats, regenerationRules, regenerationStatus, configureRegeneration, defensePredicate, changeSignature,
    openAegis, editEffectSource, applyEffectTemplate, applyToSelected, resolveMessageDamage, tagRoll, getFlags: documentFlags, catalogFlags, pickDamageType, inferredDamageFlags, getRollContext: messageContext, resolveTrait, traitAdjustment,
    openFlagLibrary: () => new FlagLibrary().render({force: true}), openOpposedRoll, castingTraitOpposition, managesAttackRows, openRollRequest, openBoundRollRequest, openRollRequestLibrary, rollRequestedTrait,
    buildRollRequest, configureRollRequest, generateRollRequest, postApplicationRequest, makeRollContext: makeContext, refreshPowerTrappings, powerRollModifier, setPowerPreparation, effectCatalog, pickEffect,
    saveTemplateDamage, inlineDamageMessage, rollInlineDamage, openCombatAbilities, snapshotItemApplications, runDefensiveApplications, activeVisorTint,
    filterSuppressedModifiers, applyAutomaticDamage, automaticDamageCardUpdates, damageFlagsFromAttack, withGrantedRollFlags,
    recordDamageResolution, snapshotDamageFormulas, renderChatFlags,
    decorateEffectIcon, onEffectIconClick, removeLinkedDocument});
  await foundry.applications.handlebars.loadTemplates([`${TEMPLATE}/damage-summary.hbs`, `${TEMPLATE}/effect-reference.hbs`]);
});

Hooks.once("ready", () => {
  if (!game.modules.get("swade-better-combat")?.active) return initializeSwadeTools();
});
Hooks.once("ready", () => { if (game.user.isGM && (!game.users.activeGM || game.users.activeGM.id === game.user.id)) migrateRollRequestLibrary().catch(error => ui.notifications.error(error.message, {console: true})); });
Hooks.on("renderApplicationV2", (app, html) => { injectFlagField(app, html); injectEditorButtons(app, html); });
Hooks.on("getHeaderControlsApplicationV2", (app, controls) => {
  if (app.document && !(app.document.documentName === "Actor" && app.document.type === "group")
    && ["Actor", "Item", "Token", "ActiveEffect", "Scene", "JournalEntry"].includes(app.document.documentName) && app.document.isOwner) {
    controls.push({action: "sbeFlags", icon: "fa-solid fa-tags", label: sbsI18n("swade-better-effects.UI.Flags_f38d9950af"), onClick: () => new DocumentFlagsEditor(app.document).render({force: true})});
  }
});
Hooks.on("renderChatMessageHTML", renderDamageMessage);
Hooks.on("renderChatMessageHTML", renderRollRequest);
let damageDialogRefresh = false;
Hooks.on("targetToken", user => {
  if (user !== game.user || damageDialogRefresh) return;
  damageDialogRefresh = true;
  requestAnimationFrame(() => {
    damageDialogRefresh = false;
    for (const app of foundry.applications.instances.values()) {
      if (app instanceof game.swade.RollDialog && app.rendered && app.isDamageRoll) {
        void app.render().catch(error => console.error(MODULE_ID, error));
      }
    }
  });
});
