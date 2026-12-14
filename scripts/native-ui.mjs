import { MODULE_ID } from "./config.mjs";
import { accessFor } from "./access.mjs";
import { PASSBACK_MODES } from "./config.mjs";
import { getSource, getLink } from "./sync.mjs";
import { isMirrorCopy, linkItemToSource, unlinkItem, setPassback, passbackMode } from "./mirror.mjs";

export const NATIVE_TEMPLATE = `modules/${MODULE_ID}/templates/native-body.hbs`;

/** Whether an item is one of the actor's own, rather than a copy made from the source. */
export const isNative = item => !item.getFlag(MODULE_ID, "sourceId");

/**
 * How native items are ordered inside a group.
 * TODO(human): decide how items in a group should be ordered. Return a negative number if `a` comes first, positive if
 * `b` does, 0 for a tie. Alphabetical by name is the default; you might prefer the sheet's own `sort` order, features that
 * have limited uses first, or equipped items first.
 */
export function compareNative(a, b) {
  return a.name.localeCompare(b.name, game.i18n.lang);
}

/**
 * Template context for the Native tab: the actor's own items, grouped by type.
 * @param {Actor} actor
 */
export function buildNativeContext(actor) {
  const groups = new Map();
  const canLink = !!getSource(actor) && (accessFor(actor) === "edit");
  const cfg = getLink(actor);
  for ( const item of actor.items.filter(isNative) ) {
    if ( !groups.has(item.type) ) groups.set(item.type, []);
    const uses = item.system?.uses;
    groups.get(item.type).push({
      id: item.id,
      name: item.name,
      img: item.img,
      uses: uses?.max ? `${uses.value}/${uses.max}` : "",
      quantity: (item.system?.quantity > 1) ? item.system.quantity : "",
      usable: !!item.system?.activities?.size,
      editable: item.isOwner,
      linkable: canLink && !item.getFlag(MODULE_ID, "passedTo"),
      passed: !!item.getFlag(MODULE_ID, "passedTo"),
      passback: cfg.passback.overrides[item.id] ?? "",
      effective: passbackMode(cfg, item)
    });
  }
  const mirrored = actor.items.filter(isMirrorCopy).sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang))
    .map(item => ({ id: item.id, name: item.name, img: item.img, typeLabel: CONFIG.Item.typeLabels?.[item.type] ?? item.type }));
  return {
    moduleId: MODULE_ID,
    native: {
      canLink,
      passbackModes: PASSBACK_MODES,
      mirrored: mirrored.length ? mirrored : null,
      sourceName: getSource(actor)?.name,
      empty: !groups.size,
      groups: [...groups.entries()].map(([type, items]) => ({
        type,
        label: CONFIG.Item.typeLabels?.[type] ?? type,
        items: items.sort(compareNative)
      })).sort((a, b) => game.i18n.localize(a.label).localeCompare(game.i18n.localize(b.label), game.i18n.lang))
    }
  };
}

/**
 * Attach behaviour to a rendered Native tab: open, use and delete.
 * @param {HTMLElement} root
 * @param {Actor} actor
 */
export function wireNative(root, actor) {
  const el = root?.matches?.(".native-body") ? root : root?.querySelector?.(".native-body");
  if ( !el || !actor ) return;
  el._nativeAbort?.abort();
  const abort = el._nativeAbort = new AbortController();
  el.addEventListener("click", async event => {
    const button = event.target.closest("[data-native-action]");
    const id = button?.closest("[data-item-id]")?.dataset.itemId;
    const item = id ? actor.items.get(id) : null;
    if ( !item ) return;
    event.preventDefault();
    switch ( button.dataset.nativeAction ) {
      case "open": item.sheet.render({ force: true }); break;
      case "use": await item.use({}, { event }); break;
      case "delete": await item.deleteDialog(); break;
      case "link": if ( await linkItemToSource(item) ) ui.notifications.info(game.i18n.format("LINKED.Native.Linked", { name: item.name })); break;
      case "unlink": await unlinkItem(item); break;
    }
  }, { signal: abort.signal });
  el.addEventListener("change", async event => {
    const select = event.target.closest("[data-passback]");
    const item = select ? actor.items.get(select.closest("[data-item-id]")?.dataset.itemId) : null;
    if ( !item ) return;
    event.stopPropagation();
    await setPassback(item, select.value);
  }, { signal: abort.signal });
}
