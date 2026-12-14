import { MODULE_ID, MODES, ITEM_MODES, PASSBACK_MODES, PRESETS, ITEM_TYPES, ACTOR_TYPE } from "./config.mjs";
import { accessFor } from "./access.mjs";
import { passBackAll } from "./mirror.mjs";
import { getLink, getSource, presetMode, itemMode, gateOpen, syncActor, detachItems, removeCopiedItems } from "./sync.mjs";

export const BODY_TEMPLATE = `modules/${MODULE_ID}/templates/linked-body.hbs`;

/** Which type sections are open, and how tall the overrides list was dragged, per actor. Sheets re-render on every change. */
const openTypes = new Map();
const listHeights = new Map();

/**
 * Template context for the Linked tab. Shared by the dnd5e sheet and the Tidy 5e tab.
 * @param {Actor} actor
 */
export function buildLinkContext(actor) {
  const cfg = getLink(actor);
  const source = getSource(actor);
  const modes = { off: MODES.off, sync: MODES.sync, share: MODES.share };
  const ruleModes = { sync: MODES.sync, share: MODES.share, formula: "LINKED.Mode.formula" };
  const lastSync = actor.flags[MODULE_ID]?.lastSync;
  const access = accessFor(actor);

  return {
    moduleId: MODULE_ID,
    link: {
      modes,
      itemModes: ITEM_MODES,
      ruleModes,
      access,
      canEdit: access === "edit",
      summaryOnly: access === "summary",
      hasSource: !!source,
      sourceId: cfg.source,
      tether: cfg.tether || "",
      tetherOneWay: cfg.tetherOneWay,
      dismissOnZero: cfg.dismissOnZero,
      itemsDefaulted: cfg.items.types.feat === undefined,
      units: canvas?.grid?.units || "",
      sourceName: source?.name,
      brokenSource: !!cfg.source && !source,
      sourceChoices: Object.fromEntries(
        game.actors.filter(a => (a.type !== ACTOR_TYPE) && (a.id !== actor.id) && (game.user.isGM ? a.visible : a.isOwner))
          .sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang))
          .map(a => [a.id, a.name])
      ),
      sourceLevel: Number(source?.system.details?.level) || 0,
      lastSync: lastSync ? new Date(lastSync).toLocaleString(game.i18n.lang) : null,
      copied: actor.items.filter(i => i.getFlag(MODULE_ID, "sourceId")).length,
      presets: Object.entries(PRESETS).map(([key, p]) => ({
        key, label: p.label, icon: p.icon, value: presetMode(cfg, key) ?? "off"
      })),
      rules: cfg.rules.map(r => ({ ...r, isFormula: r.mode === "formula" })),
      itemTypes: Object.entries(ITEM_TYPES).map(([type, fallback]) => ({
        type, label: CONFIG.Item.typeLabels?.[type] ?? type, value: cfg.items.types[type] ?? fallback
      })),
      passbackModes: PASSBACK_MODES,
      passbackTypes: Object.keys(ITEM_TYPES).map(type => ({
        type, label: CONFIG.Item.typeLabels?.[type] ?? type, value: cfg.passback.types[type] ?? "off"
      })),
      itemGroups: itemGroups(actor, cfg, source),
      listHeight: listHeights.get(actor.id) ?? ""
    }
  };
}

/** The source's items split into one section per item type. */
function itemGroups(actor, cfg, source) {
  const groups = new Map();
  for ( const item of source?.items ?? [] ) {
    if ( !groups.has(item.type) ) groups.set(item.type, []);
    groups.get(item.type).push({
      id: item.id, name: item.name, img: item.img,
      override: cfg.items.overrides[item.id] ?? "",
      gateMin: cfg.items.gates[item.id]?.min ?? "",
      gateMax: cfg.items.gates[item.id]?.max ?? "",
      gated: !gateOpen(cfg, item, source),
      effective: itemMode(cfg, item)
    });
  }
  const open = openTypes.get(actor.id);
  return [...groups.entries()].map(([type, items]) => ({
    type,
    label: CONFIG.Item.typeLabels?.[type] ?? type,
    open: open ? open.has(type) : true,
    count: items.length,
    overridden: items.filter(i => i.override).length,
    items: items.sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang))
  })).sort((a, b) => game.i18n.localize(a.label).localeCompare(game.i18n.localize(b.label), game.i18n.lang));
}

/* -------------------------------------------- */

const readValue = input => {
  if ( input.type === "checkbox" ) return input.checked;
  if ( input.type === "number" ) return (input.value === "") ? null : Number(input.value);
  return input.value;
};

/** An update that sets every item type to Off, so nothing is copied from the source unless asked for. */
const itemsOff = () => Object.fromEntries(Object.keys(ITEM_TYPES).map(type => [`flags.${MODULE_ID}.link.items.types.${type}`, "off"]));

/** Item types start as Off when a source is chosen for the first time, instead of copying all its features. */
const newSourceDefaults = actor => (getLink(actor).source || Object.keys(getLink(actor).items.types).length) ? {} : itemsOff();

async function unlink(actor) {
  const choice = await foundry.applications.api.DialogV2.wait({
    window: { title: game.i18n.localize("LINKED.Unlink.Title") },
    content: `<p>${game.i18n.localize("LINKED.Unlink.Content")}</p>`,
    rejectClose: false,
    buttons: [
      { action: "keep", label: game.i18n.localize("LINKED.Unlink.Keep"), icon: "fa-solid fa-link-slash", default: true },
      { action: "delete", label: game.i18n.localize("LINKED.Unlink.Delete"), icon: "fa-solid fa-trash" },
      { action: "cancel", label: game.i18n.localize("Cancel"), icon: "fa-solid fa-xmark" }
    ]
  });
  if ( !choice || (choice === "cancel") ) return;
  if ( choice === "delete" ) await removeCopiedItems(actor);
  else await detachItems(actor);
  await actor.update({ [`flags.${MODULE_ID}.link.source`]: "" });
}

/**
 * Attach behaviour to a rendered Linked tab: field edits, buttons, and dropping a source actor. Safe to call again on
 * the same element.
 * @param {HTMLElement} root   Element containing `.linked-body` (or that element itself).
 * @param {Actor} actor
 */
export function wireLinked(root, actor) {
  const el = root?.matches?.(".linked-body") ? root : root?.querySelector?.(".linked-body");
  if ( !el || !actor ) return;
  el._linkAbort?.abort();
  const abort = el._linkAbort = new AbortController();
  const { signal } = abort;
  if ( accessFor(actor) !== "edit" ) return;

  el.addEventListener("change", event => {
    const input = event.target.closest("[data-field]");
    if ( !input ) return;
    event.stopPropagation();
    const update = { [input.dataset.field]: readValue(input) };
    if ( input.dataset.field === `flags.${MODULE_ID}.link.source` ) Object.assign(update, newSourceDefaults(actor));
    actor.update(update);
  }, { signal });

  // Remember which type sections are open, and the height the list was dragged to.
  const sections = [...el.querySelectorAll("details[data-type-section]")];
  if ( sections.length ) {
    const remember = () => openTypes.set(actor.id, new Set(sections.filter(d => d.open).map(d => d.dataset.typeSection)));
    for ( const details of sections ) details.addEventListener("toggle", remember, { signal });
  }
  const list = el.querySelector(".linked-items-box");
  if ( list && globalThis.ResizeObserver ) {
    const observer = new ResizeObserver(() => { if ( list.offsetHeight ) listHeights.set(actor.id, `${list.offsetHeight}px`); });
    observer.observe(list);
    signal.addEventListener("abort", () => observer.disconnect());
  }

  el.addEventListener("click", async event => {
    const button = event.target.closest("[data-link-action]");
    if ( !button ) return;
    event.preventDefault();
    switch ( button.dataset.linkAction ) {
      case "resync":
        if ( !getSource(actor) ) return;
        await syncActor(actor);
        ui.notifications.info("LINKED.Notify.Synced", { localize: true });
        break;
      case "passbackNow": {
        const count = await passBackAll(actor);
        ui.notifications.info(game.i18n.format("LINKED.Passback.Done", { count }));
        break;
      }
      case "itemsOff": await actor.update(itemsOff()); break;
      case "openSource": getSource(actor)?.sheet.render({ force: true }); break;
      case "unlink": await unlink(actor); break;
      case "detach": await detachItems(actor); break;
      case "addRule":
        await actor.update({
          [`flags.${MODULE_ID}.link.rules.${foundry.utils.randomID(8)}`]: { path: "", mode: "sync", formula: "" }
        });
        break;
      case "deleteRule": {
        const id = button.closest("[data-rule-id]")?.dataset.ruleId;
        if ( id ) await actor.update({ [`flags.${MODULE_ID}.link.rules.-=${id}`]: null });
        break;
      }
    }
  }, { signal });

  // Drop an actor anywhere on the tab to make it the source.
  el.addEventListener("dragover", event => {
    event.preventDefault();
    el.querySelector(".linked-dropzone")?.classList.add("hover");
  }, { signal });
  el.addEventListener("dragleave", event => {
    if ( !el.contains(event.relatedTarget) ) el.querySelector(".linked-dropzone")?.classList.remove("hover");
  }, { signal });
  el.addEventListener("drop", async event => {
    event.preventDefault();
    event.stopPropagation();
    el.querySelector(".linked-dropzone")?.classList.remove("hover");
    const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
    if ( data?.type !== "Actor" ) return;
    const dropped = await fromUuid(data.uuid);
    if ( !dropped || (dropped.documentName !== "Actor") || !game.actors.has(dropped.id) || !(game.user.isGM || dropped.isOwner) ) {
      return void ui.notifications.warn("LINKED.Warn.WorldActorOnly", { localize: true });
    }
    if ( (dropped.type === actor.type) || (dropped.id === actor.id) ) {
      return void ui.notifications.warn("LINKED.Warn.InvalidSource", { localize: true });
    }
    await actor.update({ [`flags.${MODULE_ID}.link.source`]: dropped.id, ...newSourceDefaults(actor) });
  }, { signal });
}
