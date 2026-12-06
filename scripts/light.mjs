import {LIGHT_KEY, MODULE_ID} from "./constants.mjs";
import {conditionsValid} from "./effects.mjs";
import {t} from "./i18n.mjs";
import {hasCondition} from "./rules.mjs";

const text = key => t(`${MODULE_ID}.Light.${key}`);
const defaultLight = {dim: 6, bright: 3};

export function lightConfiguration(value = defaultLight) {
  if (!foundry.utils.isPlainObject(value)) throw new Error(text("Invalid"));
  const draft = new CONFIG.AmbientLight.documentClass({config: foundry.utils.deepClone(value)});
  return draft.config.toObject();
}

export function configureLight(value) {
  const Base = foundry.applications.sheets.AmbientLightConfig;
  let saved;
  class EffectLightConfig extends Base {
    static DEFAULT_OPTIONS = {preview: false, window: {title: text("Configure")}};

    // This sheet edits a local draft that belongs to the AEGIS editor.
    get isVisible() { return true; }
    get isEditable() { return true; }

    async _prepareContext(options) {
      const context = await super._prepareContext(options);
      context.buttons.find(button => button.type === "submit").label = text("Save");
      return context;
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      for (const field of this.element.querySelectorAll(".tab [name]")) {
        if (!field.getAttribute("name").startsWith("config.")) field.closest(".form-group")?.remove();
      }
    }

    async _processSubmitData(_event, _form, data) {
      this.document.updateSource({config: data.config});
      saved = this.document.config.toObject();
      return {updated: this.document};
    }
  }

  const draft = new CONFIG.AmbientLight.documentClass({config: lightConfiguration(value)}, {parent: canvas.scene ?? null});
  const app = new EffectLightConfig({document: draft});
  return new Promise((resolve, reject) => {
    const close = Hooks.on("closeApplicationV2", closed => {
      if (closed !== app) return;
      Hooks.off("closeApplicationV2", close);
      resolve(saved);
    });
    app.render({force: true}).catch(error => {
      Hooks.off("closeApplicationV2", close);
      reject(error);
    });
  });
}

export function itemLight(item) {
  if (item?.documentName !== "Item") return;
  let selected;
  for (const effect of item.effects) {
    const changes = effect._source.system?.changes ?? [];
    if (!changes.some(change => change.key === LIGHT_KEY) || !effect.active || !conditionsValid(effect)) continue;
    const conditions = effect.getFlag(MODULE_ID, "conditions");
    for (const [index, change] of changes.entries()) {
      if (change.key !== LIGHT_KEY || change.type !== "override" || hasCondition(conditions?.[index]?.predicate)
        || !foundry.utils.isPlainObject(change.value)) continue;
      const phase = change.phase === "final" ? 1 : 0;
      const priority = change.priority ?? 0;
      if (!selected || phase > selected.phase || phase === selected.phase && priority >= selected.priority) {
        selected = {phase, priority, value: change.value};
      }
    }
  }
  return selected?.value;
}

function lightPosition(tile) {
  const {x, y} = tile.shape.center;
  return {x: Math.round(x), y: Math.round(y), elevation: tile.elevation,
    levels: [...tile.levels], rotation: tile.rotation, hidden: tile.hidden};
}

export async function placeLightItem(board, item, config, point, {altKey: hidden = false} = {}) {
  const scene = board.scene;
  if (!game.user.isGM || !item.testUserPermission(game.user, "LIMITED")) throw new Error(text("PlacementPermission"));
  if (!scene || !board.dimensions.rect.contains(point.x, point.y)) return;
  const id = foundry.utils.randomID();
  const size = board.dimensions.size;
  const [tile] = await scene.createEmbeddedDocuments("Tile", [{
    texture: {src: item.img, anchorX: 0.5, anchorY: 0.5}, x: Math.round(point.x), y: Math.round(point.y),
    width: size, height: size, hidden, elevation: board.level?.elevation.base ?? 0,
    levels: board.level ? [board.level.id] : [],
    flags: {[MODULE_ID]: {tileLightId: id}}
  }]);
  if (!tile) return;
  try {
    const [light] = await scene.createEmbeddedDocuments("AmbientLight", [{
      _id: id, name: item.name, config: lightConfiguration(config), ...lightPosition(tile),
      flags: {[MODULE_ID]: {lightTileId: tile.id}}
    }], {keepId: true});
    if (!light) throw new Error(text("PlacementFailed"));
    // The tile may have been removed while creation was in flight.
    if (!scene.tiles.has(tile.id)) await light.delete();
    return tile;
  } catch (error) {
    if (scene.tiles.has(tile.id)) await tile.delete();
    throw error;
  }
}

export function registerTileLights() {
  const pending = new WeakMap();
  const positionFields = ["x", "y", "width", "height", "elevation", "levels", "rotation", "hidden", "texture"];
  function sync(tile, userId, remove) {
    const id = tile.getFlag(MODULE_ID, "tileLightId");
    if (!id || userId !== game.user.id) return;
    const task = (pending.get(tile) ?? Promise.resolve()).then(async () => {
      const light = tile.parent.lights.get(id);
      if (light?.getFlag(MODULE_ID, "lightTileId") !== tile.id) return;
      if (remove) await light.delete();
      else if (tile.parent.tiles.has(tile.id)) await light.update(lightPosition(tile));
    }).catch(error => console.error(`${MODULE_ID} | Tile light`, error));
    pending.set(tile, task);
    void task.finally(() => { if (pending.get(tile) === task) pending.delete(tile); });
  }
  Hooks.on("updateTile", (tile, changes, _options, userId) => {
    if (Object.keys(changes).some(key => positionFields.includes(key.split(".")[0]))) sync(tile, userId, false);
  });
  Hooks.on("deleteTile", (tile, _options, userId) => sync(tile, userId, true));
}
