import {
  MODULE_ID, ACTOR_TYPE, SOCKET, PROF_PATH, PROF_FLAG, PRESETS, ITEM_TYPES, SHARED_ITEM_PATHS, ITEM_LOCAL_KEYS
} from "./config.mjs";
import { isActiveGM, createQueue, createDebouncer } from "/modules/smithy-lib/scripts/index.mjs";

const {
  getProperty, deepClone, diffObject, flattenObject, expandObject, objectsEqual, isEmpty, deleteProperty
} = foundry.utils;

/* -------------------------------------------- */
/*  Configuration access                        */
/* -------------------------------------------- */

/**
 * Read the normalised link configuration of a linked character.
 * @param {Actor} actor
 * @returns {{source: string, presets: object, rules: object[], items: {types: object, overrides: object, gates: object}}}
 */
export function getLink(actor) {
  const raw = actor.flags?.[MODULE_ID]?.link ?? {};
  return {
    source: raw.source ?? "",
    tether: Math.max(Number(raw.tether) || 0, 0),
    tetherOneWay: !!raw.tetherOneWay,
    dismissOnZero: !!raw.dismissOnZero,
    presets: raw.presets ?? {},
    rules: Object.entries(raw.rules ?? {}).map(([id, r]) => ({
      id, path: String(r?.path ?? "").trim(), mode: r?.mode ?? "sync", formula: String(r?.formula ?? "").trim()
    })),
    passback: { types: raw.passback?.types ?? {}, overrides: raw.passback?.overrides ?? {} },
    items: {
      types: raw.items?.types ?? {},
      overrides: raw.items?.overrides ?? {},
      gates: Object.fromEntries(Object.entries(raw.items?.gates ?? {}).map(([id, g]) => [id, {
        min: gateValue(g?.min), max: gateValue(g?.max)
      }]))
    }
  };
}

/** A level gate bound: a number, or null when it is empty (no limit). */
function gateValue(value) {
  if ( (value === null) || (value === undefined) || (value === "") ) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * Resolve the source actor of a linked character.
 * @param {Actor} actor
 * @returns {Actor|null}
 */
export function getSource(actor) {
  const id = getLink(actor).source;
  const source = id ? game.actors.get(id) : null;
  if ( !source || (source.id === actor.id) || (source.type === ACTOR_TYPE) ) return null;
  return source;
}

/**
 * All linked characters that derive from a given source actor.
 * @param {string} sourceId
 * @returns {Actor[]}
 */
export function dependentsOf(sourceId) {
  return game.actors.filter(a => (a.type === ACTOR_TYPE) && (a.flags?.[MODULE_ID]?.link?.source === sourceId));
}

/** Effective mode of a source item for a given link configuration. */
export function itemMode(cfg, item) {
  const override = cfg.items.overrides[item.id];
  if ( override ) return override;
  return cfg.items.types[item.type] ?? ITEM_TYPES[item.type] ?? "off";
}

export { isActiveGM };

/**
 * Whether a source item's level gate is met. An item with no gate, or a gate with no bounds, always is.
 * @param {object} cfg      Link configuration.
 * @param {Item} item       The source item.
 * @param {Actor} source    The source actor, whose level is compared.
 */
export function gateOpen(cfg, item, source) {
  const gate = cfg.items.gates[item.id];
  if ( !gate || ((gate.min === null) && (gate.max === null)) ) return true;
  const level = Number(source.system.details?.level) || 0;
  return ((gate.min === null) || (level >= gate.min)) && ((gate.max === null) || (level <= gate.max));
}

/* -------------------------------------------- */
/*  Actor value rules                           */
/* -------------------------------------------- */

/**
 * Expand `*` wildcards in a path against a data object.
 * @param {object} data
 * @param {string} path
 * @returns {string[]}
 */
function expandPath(data, path) {
  if ( !path.includes("*") ) return [path];
  let results = [[]];
  for ( const seg of path.split(".") ) {
    const next = [];
    for ( const prefix of results ) {
      if ( seg !== "*" ) {
        next.push([...prefix, seg]);
        continue;
      }
      const node = prefix.length ? getProperty(data, prefix.join(".")) : data;
      if ( node && (typeof node === "object") ) for ( const key of Object.keys(node) ) next.push([...prefix, key]);
    }
    results = next;
  }
  return results.map(segs => segs.join("."));
}

/**
 * The mode of a preset. The damage and condition presets used to be one "traits" preset, so an unset one inherits the
 * old setting.
 */
export function presetMode(cfg, key) {
  const preset = PRESETS[key];
  return cfg.presets[key] ?? (preset?.fallback ? cfg.presets[preset.fallback] : undefined);
}

/**
 * Build the effective list of value rules (presets + custom rules).
 * @param {object} cfg           Link configuration.
 * @param {object} [data]        Source data used to expand wildcards. Wildcards are left as-is if omitted.
 * @returns {{path: string, mode: string, formula: string}[]}
 */
export function effectiveRules(cfg, data) {
  const rules = [];
  for ( const [key, preset] of Object.entries(PRESETS) ) {
    const mode = presetMode(cfg, key);
    if ( !mode || (mode === "off") ) continue;
    for ( const p of preset.paths ) rules.push({ path: `system.${p}`, mode, formula: "" });
  }
  for ( const r of cfg.rules ) {
    if ( r.path && ["sync", "share", "formula"].includes(r.mode) ) rules.push(r);
  }
  if ( !data ) return rules;
  return rules.flatMap(r => expandPath(data, r.path).map(path => ({ ...r, path })));
}

/** Convert a rule path (with optional `*`) into a regular expression matching it and its sub-paths. */
function pathMatcher(path) {
  const body = path.split(".").map(seg => (seg === "*") ? "[^.]+" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${body.join("\\.")}(\\..+)?$`);
}

/** Matchers for every path that is shared two-way on a linked character. */
export function sharedMatchers(cfg) {
  return effectiveRules(cfg).filter(r => r.mode === "share").map(r => pathMatcher(r.path));
}

/**
 * Evaluate a deterministic formula against source roll data.
 * @param {string} formula
 * @param {object} data
 * @returns {number|undefined}
 */
function evaluateFormula(formula, data) {
  try {
    const roll = new Roll(formula, data);
    if ( !roll.isDeterministic ) throw new Error("formula must not contain dice");
    roll.evaluateSync({ strict: false });
    return Number.isFinite(roll.total) ? Math.floor(roll.total) : undefined;
  } catch(err) {
    console.warn(`${MODULE_ID} | Could not evaluate "${formula}":`, err.message);
    return undefined;
  }
}

/**
 * Work out the update needed to bring a linked actor's values in line with its source.
 * @param {Actor} linked
 * @param {Actor} source
 * @param {object} cfg
 * @returns {object}
 */
function computeActorUpdate(linked, source, cfg) {
  const update = {};
  let rollData;
  for ( const rule of effectiveRules(cfg, source._source) ) {
    let value;
    if ( rule.mode === "formula" ) {
      if ( !rule.formula ) continue;
      rollData ??= source.getRollData();
      value = evaluateFormula(rule.formula, rollData);
    } else if ( rule.path === PROF_PATH ) value = source.system.attributes?.prof ?? undefined;
    else value = deepClone(getProperty(source._source, rule.path));
    if ( value === undefined ) continue;
    const isProf = rule.path === PROF_PATH;
    const target = isProf ? PROF_FLAG : rule.path;
    const current = getProperty(linked._source, target);
    const same = ((typeof value === "object") && value && current && (typeof current === "object"))
      ? objectsEqual(current, value) : (current === value);
    if ( !same ) update[target] = value;
  }
  return update;
}

/* -------------------------------------------- */
/*  Item reconciliation                         */
/* -------------------------------------------- */

const strip = (data, keys) => {
  const copy = deepClone(data);
  for ( const key of keys ) delete copy[key];
  return copy;
};

/**
 * Compute the update for an existing linked item copy, or null if it is already current.
 * Item definitions always flow source -> linked. Usage state (uses, quantity) only flows in "share" and "mirror" modes.
 * (Mirror mode also sends edits the other way; see mirror.mjs.)
 */
function diffItem(copy, item, mode) {
  const local = strip(copy.toObject(), ITEM_LOCAL_KEYS);
  const remote = strip(item.toObject(), ITEM_LOCAL_KEYS);
  // A mirrored item also shares other modules' flags (this module's own flags stay local).
  if ( mode === "mirror" ) {
    const foreign = data => Object.fromEntries(Object.entries(data.flags ?? {}).filter(([key]) => key !== MODULE_ID));
    local.flags = foreign(copy.toObject());
    remote.flags = foreign(item.toObject());
  }
  let diff = diffObject(local, remote, { deletionKeys: true });
  if ( (mode !== "share") && (mode !== "mirror") ) {
    const kept = Object.entries(flattenObject(diff)).filter(([k]) => !SHARED_ITEM_PATHS.some(re => re.test(k)));
    diff = expandObject(Object.fromEntries(kept));
  }
  if ( copy.getFlag(MODULE_ID, "mode") !== mode ) diff.flags = { [MODULE_ID]: { mode } };
  return isEmpty(diff) ? null : diff;
}

/** Synchronise the ActiveEffects of one linked item copy with its source item. */
async function reconcileItemEffects(copy, item) {
  const wanted = new Map(item.effects.map(e => [e.id, e.toObject()]));
  const mine = copy.effects.filter(e => e.getFlag(MODULE_ID, "sourceId"));
  const byOrigin = new Map(mine.map(e => [e.getFlag(MODULE_ID, "sourceId"), e]));
  // An effect that was just created here with the same ID as a source effect (a mirrored one) is that effect's copy.
  for ( const e of copy.effects ) if ( !e.getFlag(MODULE_ID, "sourceId") && wanted.has(e.id) && !byOrigin.has(e.id) ) byOrigin.set(e.id, e);
  const keys = ["_id", "_stats", "sort", "flags", "origin"];
  const create = [];
  const update = [];
  for ( const [id, data] of wanted ) {
    const cur = byOrigin.get(id);
    if ( !cur ) {
      const fresh = deepClone(data);
      delete fresh._id;
      fresh.origin = copy.uuid;
      foundry.utils.setProperty(fresh, `flags.${MODULE_ID}.sourceId`, id);
      create.push(fresh);
      continue;
    }
    const diff = diffObject(strip(cur.toObject(), keys), strip(data, keys), { deletionKeys: true });
    if ( !isEmpty(diff) ) update.push({ _id: cur.id, ...diff });
  }
  const remove = mine.filter(e => !wanted.has(e.getFlag(MODULE_ID, "sourceId"))).map(e => e.id);
  if ( remove.length ) await copy.deleteEmbeddedDocuments("ActiveEffect", remove, { linkedSync: true });
  if ( create.length ) await copy.createEmbeddedDocuments("ActiveEffect", create, { linkedSync: true });
  if ( update.length ) await copy.updateEmbeddedDocuments("ActiveEffect", update, { linkedSync: true });
  return !!(remove.length || create.length || update.length);
}

/**
 * Bring the copied items on a linked actor in line with the source.
 * @returns {Promise<boolean>}  Whether anything changed.
 */
async function reconcileItems(linked, source, cfg) {
  const wanted = new Map();
  for ( const item of source.items ) {
    const mode = itemMode(cfg, item);
    // An item outside its level range is not wanted, so any copy already on the linked actor is removed below.
    if ( (mode !== "off") && gateOpen(cfg, item, source) ) wanted.set(item.id, { item, mode });
  }

  const create = [];
  const update = [];
  const keep = [];
  for ( const [id, { item, mode }] of wanted ) {
    const copy = linked.items.get(id);
    if ( !copy ) {
      const data = item.toObject();
      foundry.utils.setProperty(data, `flags.${MODULE_ID}`, { sourceId: id, mode });
      for ( const e of data.effects ?? [] ) {
        foundry.utils.setProperty(e, `flags.${MODULE_ID}.sourceId`, e._id);
        e.origin = `${linked.uuid}.Item.${id}`;
      }
      create.push(data);
    } else if ( copy.getFlag(MODULE_ID, "sourceId") ) {
      keep.push({ copy, item });
      const diff = diffItem(copy, item, mode);
      if ( diff ) update.push({ _id: id, ...diff });
    }
  }
  const remove = linked.items.filter(i => i.getFlag(MODULE_ID, "sourceId") && !wanted.has(i.id)).map(i => i.id);

  if ( remove.length ) await linked.deleteEmbeddedDocuments("Item", remove, { linkedSync: true });
  if ( create.length ) await linked.createEmbeddedDocuments("Item", create, { linkedSync: true, keepId: true });
  if ( update.length ) await linked.updateEmbeddedDocuments("Item", update, { linkedSync: true });
  let changed = !!(remove.length || create.length || update.length);
  for ( const { copy, item } of keep ) changed = (await reconcileItemEffects(copy, item)) || changed;
  return changed;
}

/* -------------------------------------------- */
/*  Sync driver                                 */
/* -------------------------------------------- */

const enqueue = createQueue({ label: MODULE_ID });
const debounce = createDebouncer(150);

/* Tasks for one linked actor run strictly one after another (see `enqueue`). */

/**
 * Synchronise a linked character with its source right now.
 * @param {Actor} linked
 * @returns {Promise<void>}
 */
export function syncActor(linked) {
  return enqueue(linked.id, async () => {
    const source = getSource(linked);
    if ( !source ) return;
    const cfg = getLink(linked);
    const update = computeActorUpdate(linked, source, cfg);
    const itemsChanged = await reconcileItems(linked, source, cfg);
    if ( !isEmpty(update) || itemsChanged ) {
      update[`flags.${MODULE_ID}.lastSync`] = Date.now();
      await linked.update(update, { linkedSync: true });
    }
  });
}

/**
 * Debounced sync request. Only the active GM performs the work.
 * @param {Actor} linked
 */
export function scheduleSync(linked) {
  if ( !isActiveGM() ) return;
  debounce(linked.id, () => syncActor(linked));
}

/** Schedule a sync for every linked character derived from the given source actor. */
export function scheduleDependents(sourceActor) {
  if ( !sourceActor || !isActiveGM() ) return;
  for ( const dep of dependentsOf(sourceActor.id) ) scheduleSync(dep);
}

/**
 * Convert copied items into ordinary local items.
 * @param {Actor} linked
 */
export async function detachItems(linked) {
  const updates = linked.items.filter(i => i.getFlag(MODULE_ID, "sourceId")).map(i => ({
    _id: i.id, [`flags.${MODULE_ID}.-=sourceId`]: null, [`flags.${MODULE_ID}.-=mode`]: null
  }));
  if ( updates.length ) await linked.updateEmbeddedDocuments("Item", updates, { linkedSync: true });
}

/**
 * Delete every item copied from a source.
 * @param {Actor} linked
 */
export async function removeCopiedItems(linked) {
  const ids = linked.items.filter(i => i.getFlag(MODULE_ID, "sourceId")).map(i => i.id);
  if ( ids.length ) await linked.deleteEmbeddedDocuments("Item", ids, { linkedSync: true });
}

/* -------------------------------------------- */
/*  Shared (two-way) writes                     */
/* -------------------------------------------- */

/**
 * Split a flat change set into the entries that match shared paths and the rest.
 * @param {object} flat                Flat changes.
 * @param {(RegExp)[]} matchers
 * @returns {string[]}                 Matching keys.
 */
const matchingKeys = (flat, matchers) => Object.keys(flat).filter(k => matchers.some(re => re.test(k)));

/**
 * Send changes to the source document, directly if permitted or through the GM otherwise.
 * @returns {boolean}  False if the changes could not be delivered.
 */
function deliver(linked, doc, changes) {
  if ( doc.canUserModify(game.user, "update") ) {
    doc.update(changes);
    return true;
  }
  if ( !game.users.activeGM ) return false;
  game.socket.emit(SOCKET, { action: "redirect", userId: game.user.id, linked: linked.id, uuid: doc.uuid, changes });
  return true;
}

/**
 * `preUpdateActor` handler for linked characters: redirect shared values to the source.
 */
export function redirectActorUpdate(linked, changes, options, userId) {
  if ( (linked.type !== ACTOR_TYPE) || options.linkedSync || (userId !== game.user.id) ) return;
  const source = getSource(linked);
  if ( !source ) return;
  const flat = flattenObject(changes);
  const keys = matchingKeys(flat, sharedMatchers(getLink(linked)));
  if ( !keys.length ) return;
  if ( !source.canUserModify(game.user, "update") && !game.users.activeGM ) {
    ui.notifications.warn("LINKED.Warn.NoGM", { localize: true });
    return;
  }
  const redirected = Object.fromEntries(keys.map(k => [k, flat[k]]));
  for ( const key of keys ) deleteProperty(changes, key);
  deliver(linked, source, redirected);
}

/**
 * `preUpdateItem` handler: redirect shared usage state of a copied item to its source item.
 */
export function redirectItemUpdate(item, changes, options, userId) {
  const linked = item.parent;
  if ( (linked?.documentName !== "Actor") || (linked.type !== ACTOR_TYPE) || options.linkedSync
    || (userId !== game.user.id) || (item.getFlag(MODULE_ID, "mode") !== "share") ) return;
  const sourceItem = getSource(linked)?.items.get(item.getFlag(MODULE_ID, "sourceId"));
  if ( !sourceItem ) return;
  const flat = flattenObject(changes);
  const keys = matchingKeys(flat, SHARED_ITEM_PATHS);
  if ( !keys.length ) return;
  if ( !sourceItem.canUserModify(game.user, "update") && !game.users.activeGM ) {
    ui.notifications.warn("LINKED.Warn.NoGM", { localize: true });
    return;
  }
  const redirected = Object.fromEntries(keys.map(k => [k, flat[k]]));
  for ( const key of keys ) deleteProperty(changes, key);
  deliver(linked, sourceItem, redirected);
}

/**
 * Socket handler (active GM only): apply a redirected shared write on behalf of a player.
 */
export async function handleSocket(message) {
  if ( (message?.action !== "redirect") || !isActiveGM() ) return;
  const user = game.users.get(message.userId);
  const linked = game.actors.get(message.linked);
  if ( !user || !linked || (linked.type !== ACTOR_TYPE) || !linked.testUserPermission(user, "OWNER") ) return;
  const source = getSource(linked);
  const doc = await fromUuid(message.uuid);
  if ( !source || !doc ) return;

  let allowed;
  if ( (doc.documentName === "Actor") && (doc.id === source.id) ) allowed = sharedMatchers(getLink(linked));
  else if ( (doc.documentName === "Item") && (doc.parent?.id === source.id) ) {
    const copy = linked.items.get(doc.id);
    if ( copy?.getFlag(MODULE_ID, "mode") !== "share" ) return;
    allowed = SHARED_ITEM_PATHS;
  } else return;

  const flat = flattenObject(message.changes ?? {});
  const keys = matchingKeys(flat, allowed);
  if ( keys.length ) await doc.update(Object.fromEntries(keys.map(k => [k, flat[k]])));
}
