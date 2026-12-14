import { MODULE_ID, ACTOR_TYPE, SOCKET, PROF_PATH } from "./config.mjs";
import { createLinkedSheet } from "./sheet.mjs";
import { BODY_TEMPLATE } from "./link-ui.mjs";
import {
  onItemUpdate as mirrorItemUpdate, onItemCreate as mirrorItemCreate, onPreDeleteItem as mirrorPreDelete,
  onItemDelete as mirrorItemDelete, onEffectCreate as mirrorEffectCreate, onEffectUpdate as mirrorEffectUpdate,
  onEffectDelete as mirrorEffectDelete, onMirrorSocket
} from "./mirror.mjs";
import { registerAccessSetting } from "./access.mjs";
import { NATIVE_TEMPLATE } from "./native-ui.mjs";
import { registerTidySheet } from "./tidy.mjs";
import { presence } from "/modules/smithy-lib/scripts/index.mjs";
import { registerDismissSetting, onActorUpdate, onEffectCreate } from "./dismiss.mjs";
import { onPreTargetDamageApplication } from "./damage.mjs";
import { onItemEquipped, onTurnStart } from "./drain.mjs";
import { onPreAoETargetConfirmation } from "./rift.mjs";
import { onAbyssSocket, cleanUp as cleanUpAbyss } from "./abyss.mjs";
import {
  suspendTether, limitMovement, limitSource, followSource, recheckTether, registerTetherSetting, addTetherToggle
} from "./tether.mjs";
import {
  getLink, getSource, presetMode, dependentsOf, scheduleSync, scheduleDependents, redirectActorUpdate, redirectItemUpdate, handleSocket, syncActor
} from "./sync.mjs";

Hooks.once("init", () => {
  // Data model: identical to the dnd5e NPC model, so every NPC calculation and rule applies unchanged.
  const { NPCData } = dnd5e.dataModels.actor;
  class LinkedCharacterData extends NPCData {
    /** @inheritDoc */
    prepareBaseData() {
      super.prepareBaseData();
      // Proficiency is derived from CR, so a linked value is applied here instead of being written to the actor.
      const flags = this.parent.flags?.[MODULE_ID];
      const rules = Object.values(flags?.link?.rules ?? {});
      const active = (flags?.link?.source && ((flags.link.presets?.proficiency ?? "off") !== "off"))
        || rules.some(r => r?.path === PROF_PATH);
      if ( active && Number.isFinite(flags.prof) ) this.attributes.prof = flags.prof;
    }

    /**
     * When hit points are synced or shared, the source's maximum wins. The NPC model adds class hit points (from this
     * actor's own Constitution) on top of the stored maximum, so copying the stored value could never match.
     * @inheritDoc
     */
    prepareDerivedData() {
      super.prepareDerivedData();
      const actor = this.parent;
      if ( !game.actors || !actor.flags?.[MODULE_ID]?.link?.source ) return;
      const cfg = getLink(actor);
      if ( !["sync", "share"].includes(presetMode(cfg, "hitPoints")) ) return;
      const max = getSource(actor)?.system?.attributes?.hp?.max;
      if ( !Number.isFinite(max) ) return;
      const hp = this.attributes.hp;
      hp.max = max;
      hp.effectiveMax = Math.max(max + (hp.tempmax ?? 0), 0);
      hp.value = Math.min(hp.value, hp.effectiveMax);
      hp.damage = hp.effectiveMax - hp.value;
      hp.pct = Math.clamp(hp.effectiveMax ? (hp.value / hp.effectiveMax) * 100 : 0, 0, 100);
    }
  }
  CONFIG.Actor.dataModels[ACTOR_TYPE] = LinkedCharacterData;
  if ( CONFIG.Actor.typeIcons ) CONFIG.Actor.typeIcons[ACTOR_TYPE] = "fa-solid fa-link";

  foundry.applications.handlebars.loadTemplates([BODY_TEMPLATE, NATIVE_TEMPLATE]);

  // Sheet: the dnd5e NPC sheet plus a Linked tab.
  const LinkedCharacterSheet = createLinkedSheet();
  foundry.applications.apps.DocumentSheetConfig.registerSheet(Actor, MODULE_ID, LinkedCharacterSheet, {
    types: [ACTOR_TYPE],
    makeDefault: true,
    label: "LINKED.SheetLabel"
  });

  game.modules.get(MODULE_ID).api = { syncActor, dependentsOf, suspendTether, presence };
});

registerTidySheet();

// Presence effects (library): "@linked" stands for every actor linked to the effect's owner.
Hooks.once("init", () => {
  presence.registerPresenceResolver("@linked", (effect, owner) => dependentsOf(owner.id));
});

Hooks.once("ready", () => {
  game.socket.on(SOCKET, handleSocket);
  game.socket.on(SOCKET, onAbyssSocket);
  game.socket.on(SOCKET, onMirrorSocket);
});

/* -------------------------------------------- */
/*  Defaults for new linked characters          */
/* -------------------------------------------- */

Hooks.on("preCreateActor", (actor, data) => {
  if ( actor.type !== ACTOR_TYPE ) return;
  actor.updateSource({
    prototypeToken: {
      actorLink: true,
      disposition: CONST.TOKEN_DISPOSITIONS.FRIENDLY,
      ...(data.prototypeToken ?? {})
    }
  });
});

/* -------------------------------------------- */
/*  Shared values: redirect edits to the source */
/* -------------------------------------------- */

Hooks.on("preUpdateActor", redirectActorUpdate);
Hooks.on("preUpdateItem", redirectItemUpdate);

/* -------------------------------------------- */
/*  Propagate source changes                    */
/* -------------------------------------------- */

// Actor values on the source changed, or the link configuration of a linked character changed.
Hooks.on("updateActor", (actor, changes, options) => {
  onActorUpdate(actor, changes);   // auto-dismiss, including hit points written by a sync
  if ( options.linkedSync ) return;
  if ( actor.type === ACTOR_TYPE ) {
    if ( changes.flags?.[MODULE_ID] ) scheduleSync(actor);
    return;
  }
  // The source's maximum hit points are read when a linked actor's data is prepared, so refresh them everywhere.
  if ( changes.system?.attributes?.hp || changes.system?.abilities ) {
    for ( const linked of dependentsOf(actor.id) ) {
      if ( !["sync", "share"].includes(presetMode(getLink(linked), "hitPoints")) ) continue;
      linked.reset();
      linked.render();
    }
  }
  scheduleDependents(actor);
});

Hooks.on("deleteActor", actor => {
  if ( actor.type !== ACTOR_TYPE ) scheduleDependents(actor);
});

// Items on the source.
for ( const hook of ["createItem", "updateItem", "deleteItem"] ) {
  Hooks.on(hook, (item, ...args) => {
    const options = (hook === "updateItem") ? args[1] : args[0];
    if ( options?.linkedSync || (item.parent?.documentName !== "Actor") ) return;
    if ( item.parent.type !== ACTOR_TYPE ) scheduleDependents(item.parent);
  });
}

// Effects on items of the source.
for ( const hook of ["createActiveEffect", "updateActiveEffect", "deleteActiveEffect"] ) {
  Hooks.on(hook, (effect, ...args) => {
    if ( hook === "createActiveEffect" ) onEffectCreate(effect);   // auto-dismiss on unconscious or dead
    const options = (hook === "updateActiveEffect") ? args[1] : args[0];
    const actor = effect.parent?.parent;
    if ( options?.linkedSync || (effect.parent?.documentName !== "Item") || (actor?.documentName !== "Actor") ) return;
    if ( actor.type !== ACTOR_TYPE ) scheduleDependents(actor);
  });
}

/* -------------------------------------------- */
/*  Tether                                      */
/* -------------------------------------------- */

Hooks.once("init", registerTetherSetting);
Hooks.once("init", registerDismissSetting);
Hooks.once("init", registerAccessSetting);
Hooks.on("getSceneControlButtons", addTetherToggle);
Hooks.on("preMoveToken", limitMovement);
Hooks.on("preMoveToken", limitSource);
Hooks.on("moveToken", followSource);
Hooks.on("updateActor", recheckTether);

/* -------------------------------------------- */
/*  Damage types (Midi-QOL)                     */
/* -------------------------------------------- */

// Does nothing unless Midi-QOL is installed and effects carry the damage flags.
Hooks.on("midi-qol.preTargetDamageApplication", onPreTargetDamageApplication);
Hooks.on("midi-qol.preAoETargetConfirmation", onPreAoETargetConfirmation);
Hooks.on("midi-qol.RollComplete", cleanUpAbyss);
Hooks.on("updateItem", onItemEquipped);
Hooks.on("combatTurnChange", onTurnStart);

/* -------------------------------------------- */
/*  Mirror mode for items (two-way definitions) */
/* -------------------------------------------- */

Hooks.on("updateItem", mirrorItemUpdate);
Hooks.on("createItem", mirrorItemCreate);
Hooks.on("preDeleteItem", mirrorPreDelete);
Hooks.on("deleteItem", mirrorItemDelete);
Hooks.on("createActiveEffect", mirrorEffectCreate);
Hooks.on("updateActiveEffect", mirrorEffectUpdate);
Hooks.on("deleteActiveEffect", mirrorEffectDelete);
