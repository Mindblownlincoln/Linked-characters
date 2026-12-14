import { MODULE_ID, ACTOR_TYPE, SOCKET } from "./config.mjs";
import { getLink, getSource, itemMode, dependentsOf } from "./sync.mjs";
import { isActiveGM } from "/modules/smithy-lib/scripts/index.mjs";

/**
 * Mirror mode for items: the item's whole definition (name, description, activities, effects, other modules' flags) is
 * shared both ways between a linked character and its source, along with uses and quantity.
 *
 * - An edit on either copy is written to the other.
 * - An item created on the linked character (of a type set to Mirror) is created on the source too, with the same ID.
 * - Deleting a mirrored item on either side asks first, then deletes it on both.
 * - Level gates still apply to the linked copy only: a closed gate removes the copy, never the source item.
 *
 * Source -> linked is the normal sync (sync.mjs). Everything here is linked -> source, plus the delete prompt. Players
 * who cannot edit the source ask the active GM to do the write over the module socket.
 */

const { flattenObject, expandObject, deepClone } = foundry.utils;

/** Item data that is never mirrored. */
const LOCAL = ["_id", "_stats", "sort", "folder", "ownership", "effects"];

/** Whether an item is a mirrored copy on a linked character. */
export const isMirrorCopy = item => (item?.parent?.type === ACTOR_TYPE)
  && !!item.getFlag(MODULE_ID, "sourceId") && (item.getFlag(MODULE_ID, "mode") === "mirror");

/** The source item behind a mirrored copy. */
export const sourceItemOf = copy => getSource(copy.parent)?.items.get(copy.getFlag(MODULE_ID, "sourceId")) ?? null;

/** The changes that should be mirrored: everything except local data and this module's own flags. */
export function mirroredChanges(changes) {
  const flat = flattenObject(changes ?? {});
  const kept = Object.entries(flat).filter(([key]) => !LOCAL.includes(key.split(".")[0])
    && !key.startsWith(`flags.${MODULE_ID}`));
  return Object.fromEntries(kept);
}

/* -------------------------------------------- */
/*  Delivering writes to the source             */
/* -------------------------------------------- */

/** Apply one mirror operation to the source. Shared by the local path and the GM's socket handler. */
async function apply(op, source, p) {
  const item = p.itemId ? source.items.get(p.itemId) : null;
  switch ( op ) {
    case "update":
      if ( item ) await item.update(expandObject(p.changes), { linkedMirror: true });
      break;
    case "create":
      if ( !source.items.has(p.data._id) ) {
        await source.createEmbeddedDocuments("Item", [p.data], { keepId: true, linkedMirror: true });
      }
      break;
    case "delete":
      if ( item ) await item.delete({ mirrorConfirmed: true });
      break;
    case "effectCreate":
      if ( item && !item.effects.has(p.data._id) ) {
        await item.createEmbeddedDocuments("ActiveEffect", [p.data], { keepId: true, linkedMirror: true });
      }
      break;
    case "effectUpdate":
      if ( item?.effects.has(p.effectId) ) {
        await item.effects.get(p.effectId).update(expandObject(p.changes), { linkedMirror: true });
      }
      break;
    case "effectDelete":
      if ( item?.effects.has(p.effectId) ) await item.effects.get(p.effectId).delete({ linkedMirror: true });
      break;
  }
}

/** Whether a user may ask for an operation: they own the linked character and its config mirrors the item. */
function permitted(op, linked, source, p) {
  const cfg = getLink(linked);
  if ( op === "create" ) {
    const origin = linked.items.get(p.originId);
    return !!origin && (passbackMode(cfg, origin) !== "off");
  }
  const item = source.items.get(p.itemId);
  return !!item && (itemMode(cfg, item) === "mirror");
}

/**
 * Send an operation to the source, directly when this user may edit it, otherwise through the active GM.
 * @param {string} op
 * @param {Actor} linked
 * @param {object} payload
 */
export async function send(op, linked, payload) {
  const source = getSource(linked);
  if ( !source ) return;
  if ( game.user.isGM || source.isOwner ) return apply(op, source, payload);
  if ( !game.users.activeGM ) return void ui.notifications.warn("LINKED.Warn.NoGM", { localize: true });
  game.socket.emit(SOCKET, { action: "mirror", op, userId: game.user.id, linked: linked.id, payload });
}

/** Socket listener (active GM only): do a mirror write on behalf of a player. */
export async function onMirrorSocket(message) {
  if ( (message?.action !== "mirror") || !isActiveGM() ) return;
  const user = game.users.get(message.userId);
  const linked = game.actors.get(message.linked);
  if ( !user || (linked?.type !== ACTOR_TYPE) || !linked.testUserPermission(user, "OWNER") ) return;
  const source = getSource(linked);
  if ( !source || !permitted(message.op, linked, source, message.payload ?? {}) ) return;
  try {
    await apply(message.op, source, message.payload);
  } catch(err) {
    console.error(`${MODULE_ID} | Mirror write for ${user.name} failed`, err);
    ui.notifications.error(game.i18n.format("LINKED.Passback.RelayFailed", { user: user.name, error: err.message }));
  }
}

/* -------------------------------------------- */
/*  Hooks (run on the user who made the change) */
/* -------------------------------------------- */

/** `updateItem`: a mirrored copy was edited, so write the edit to the source item. */
export function onItemUpdate(item, changes, options, userId) {
  if ( (userId !== game.user.id) || options.linkedSync || options.linkedMirror || !isMirrorCopy(item) ) return;
  const flat = mirroredChanges(changes);
  if ( !Object.keys(flat).length ) return;
  send("update", item.parent, { itemId: item.id, changes: flat });
}

/** How a linked character's own item is passed back to the source: its own override, else its type's rule, else never. */
export const passbackMode = (cfg, item) => {
  const mode = cfg.passback.overrides[item.id] ?? cfg.passback.types[item.type];
  if ( mode ) return mode;
  return (cfg.items.types[item.type] === "mirror") ? "mirror" : "off";   // Item types that were set to Mirror before passback rules
};

/** Whether an item is one of the linked character's own that has not been passed back yet. */
export const isPassable = item => (item.parent?.type === ACTOR_TYPE) && !item.getFlag(MODULE_ID, "sourceId")
  && !item.getFlag(MODULE_ID, "passedTo");

/** `createItem`: an item created on a linked character is passed back to the source if its passback rule says so. */
export async function onItemCreate(item, options, userId) {
  const linked = item.parent;
  if ( (userId !== game.user.id) || options.linkedSync || options.linkedMirror || (linked?.type !== ACTOR_TYPE) ) return;
  if ( !isPassable(item) || !getSource(linked) ) return;
  const mode = passbackMode(getLink(linked), item);
  if ( mode !== "off" ) await passItem(item, mode);
}

/**
 * Pass one of a linked character's own items back to its source.
 * - "mirror": a copy with the same ID is created on the source and the two are mirrored from then on.
 * - "once": a copy with a new ID is created on the source. Nothing links them afterwards, and the link's sync is told to
 *   leave the copy alone so it does not come back as a second item.
 * @param {Item} item
 * @param {"once"|"mirror"} mode
 * @returns {Promise<boolean>}   Whether the item was passed back.
 */
export async function passItem(item, mode) {
  const linked = item.parent;
  const source = getSource(linked);
  if ( !source || !isPassable(item) || !["once", "mirror"].includes(mode) ) return false;
  try {
    const data = item.toObject();
    delete data.flags?.[MODULE_ID];
    if ( mode === "mirror" ) {
      if ( source.items.has(item.id) ) {
        ui.notifications.warn(game.i18n.format("LINKED.Mirror.AlreadyThere", { name: item.name, source: source.name }));
        return false;
      }
      await linked.update({
        [`flags.${MODULE_ID}.link.items.overrides.${item.id}`]: "mirror",
        [`flags.${MODULE_ID}.link.passback.overrides.${item.id}`]: "mirror"
      }, { linkedSync: true });
      await send("create", linked, { data, originId: item.id });
      // Both copies share the ID; mark the linked one as a mirror, and its effects as matching the source's.
      await item.update({ [`flags.${MODULE_ID}`]: { sourceId: item.id, mode: "mirror" } }, { linkedSync: true });
      const effects = item.effects.map(e => ({ _id: e.id, [`flags.${MODULE_ID}.sourceId`]: e.id }));
      if ( effects.length ) await item.updateEmbeddedDocuments("ActiveEffect", effects, { linkedSync: true });
    } else {
      data._id = foundry.utils.randomID();
      await linked.update({
        [`flags.${MODULE_ID}.link.items.overrides.${data._id}`]: "off",
        [`flags.${MODULE_ID}.link.passback.overrides.${item.id}`]: "once"
      }, { linkedSync: true });
      await send("create", linked, { data, originId: item.id });
      await item.update({ [`flags.${MODULE_ID}.passedTo`]: data._id }, { linkedSync: true });
    }
    return true;
  } catch(err) {
    console.error(`${MODULE_ID} | Could not pass ${item.name} back to its source`, err);
    ui.notifications.error(game.i18n.format("LINKED.Passback.Failed", { name: item.name, error: err.message }));
    return false;
  }
}

/**
 * Apply a passback choice for one item from the Own Items tab. An empty value removes the item's own rule (its type's
 * rule applies again, to future items only). Off stops mirroring an item that is mirrored.
 * @param {Item} item
 * @param {""|"off"|"once"|"mirror"} mode
 */
export async function setPassback(item, mode) {
  const linked = item.parent;
  if ( !mode ) return void await linked.update({ [`flags.${MODULE_ID}.link.passback.overrides.-=${item.id}`]: null });
  if ( mode === "off" ) {
    if ( isMirrorCopy(item) ) return unlinkItem(item);
    return void await linked.update({ [`flags.${MODULE_ID}.link.passback.overrides.${item.id}`]: "off" });
  }
  if ( isPassable(item) ) await passItem(item, mode);
}

/**
 * Pass back every item of a linked character that its rules say to, and that has not been passed back yet.
 * @param {Actor} linked
 * @returns {Promise<number>}   How many items were passed back.
 */
export async function passBackAll(linked) {
  const cfg = getLink(linked);
  let count = 0;
  for ( const item of linked.items.filter(isPassable) ) {
    const mode = passbackMode(cfg, item);
    if ( (mode !== "off") && await passItem(item, mode) ) count++;
  }
  return count;
}

/** Link an own item to the source as a mirror (the link button on the Own Items tab). */
export const linkItemToSource = item => passItem(item, "mirror");

/**
 * Stop mirroring an item. Both copies stay, and each becomes an ordinary item of its own actor.
 * @param {Item} item   A mirrored copy on a linked character.
 */
export async function unlinkItem(item) {
  const linked = item.parent;
  if ( !isMirrorCopy(item) ) return;
  await linked.update({
    [`flags.${MODULE_ID}.link.items.overrides.-=${item.id}`]: null,
    [`flags.${MODULE_ID}.link.passback.overrides.${item.id}`]: "off"
  }, { linkedSync: true });
  await item.update({ [`flags.${MODULE_ID}.-=sourceId`]: null, [`flags.${MODULE_ID}.-=mode`]: null }, { linkedSync: true });
  const effects = item.effects.filter(e => e.getFlag(MODULE_ID, "sourceId")).map(e => ({ _id: e.id, [`flags.${MODULE_ID}.-=sourceId`]: null }));
  if ( effects.length ) await item.updateEmbeddedDocuments("ActiveEffect", effects, { linkedSync: true });
}

/** The effect's mirrored item, if its item is a mirrored copy and the change did not come from the sync. */
const mirroredEffectItem = (effect, options, userId) => {
  const item = effect.parent;
  if ( (userId !== game.user.id) || options?.linkedSync || options?.linkedMirror ) return null;
  return ((item?.documentName === "Item") && isMirrorCopy(item)) ? item : null;
};

/** `createActiveEffect` on a mirrored copy: create the effect on the source item, with the same ID. */
export async function onEffectCreate(effect, options, userId) {
  const item = mirroredEffectItem(effect, options, userId);
  if ( !item || effect.getFlag(MODULE_ID, "sourceId") ) return;
  const data = effect.toObject();
  delete data.flags?.[MODULE_ID];
  data.origin = sourceItemOf(item)?.uuid ?? data.origin;
  await send("effectCreate", item.parent, { itemId: item.id, data });
  await effect.update({ [`flags.${MODULE_ID}.sourceId`]: effect.id }, { linkedSync: true });
}

/** `updateActiveEffect` on a mirrored copy: write the change to the matching source effect. */
export function onEffectUpdate(effect, changes, options, userId) {
  const item = mirroredEffectItem(effect, options, userId);
  const effectId = effect.getFlag(MODULE_ID, "sourceId");
  if ( !item || !effectId ) return;
  const flat = mirroredChanges(changes);
  delete flat.origin;
  if ( Object.keys(flat).length ) send("effectUpdate", item.parent, { itemId: item.id, effectId, changes: flat });
}

/** `deleteActiveEffect` on a mirrored copy: delete the matching source effect. */
export function onEffectDelete(effect, options, userId) {
  const item = mirroredEffectItem(effect, options, userId);
  const effectId = effect.getFlag(MODULE_ID, "sourceId");
  if ( item && effectId ) send("effectDelete", item.parent, { itemId: item.id, effectId });
}

/* -------------------------------------------- */
/*  Deleting                                    */
/* -------------------------------------------- */

/** The name of the actor on the other side of a mirrored item, or null if the item is not mirrored. */
function counterpartNames(item) {
  const actor = item.parent;
  if ( actor?.documentName !== "Actor" ) return null;
  if ( isMirrorCopy(item) ) return getSource(actor)?.name ?? null;
  if ( actor.type === ACTOR_TYPE ) return null;
  const names = dependentsOf(actor.id).filter(l => {
    const copy = l.items.get(item.id);
    return copy && isMirrorCopy(copy);
  }).map(l => l.name);
  return names.length ? names.join(", ") : null;
}

/**
 * `preDeleteItem`: deleting a mirrored item asks first. The delete is cancelled here and repeated, confirmed, if the user
 * agrees. Deletes made by the sync, and ones that pass `mirrorConfirmed`, go straight through.
 */
export function onPreDeleteItem(item, options, userId) {
  if ( (userId !== game.user.id) || options.linkedSync || options.mirrorConfirmed ) return;
  const other = counterpartNames(item);
  if ( !other ) return;
  foundry.applications.api.DialogV2.confirm({
    window: { title: game.i18n.localize("LINKED.Mirror.DeleteTitle") },
    content: `<p>${game.i18n.format("LINKED.Mirror.DeleteContent", { name: foundry.utils.escapeHTML(item.name), other: foundry.utils.escapeHTML(other) })}</p>`,
    rejectClose: false
  }).then(yes => { if ( yes ) item.parent.deleteEmbeddedDocuments("Item", [item.id], { mirrorConfirmed: true }); });
  return false;
}

/** `deleteItem`: a confirmed delete of a mirrored copy also deletes the source item. (The reverse is done by the sync.) */
export function onItemDelete(item, options, userId) {
  if ( (userId !== game.user.id) || !options.mirrorConfirmed || options.linkedSync ) return;
  if ( isMirrorCopy(item) ) send("delete", item.parent, { itemId: item.id });
}
