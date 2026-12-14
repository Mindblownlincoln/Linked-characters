import { MODULE_ID } from "./config.mjs";
import { accessFor } from "./access.mjs";
import { insertPart } from "/modules/smithy-lib/scripts/index.mjs";
import { NATIVE_TEMPLATE, buildNativeContext, wireNative } from "./native-ui.mjs";
import { BODY_TEMPLATE, buildLinkContext, wireLinked } from "./link-ui.mjs";

/**
 * Build the Linked Character sheet. This has to happen after dnd5e has initialised, so it is a factory.
 * The sheet is the stock dnd5e NPC sheet with one extra tab.
 * @returns {typeof dnd5e.applications.actor.NPCActorSheet}
 */
export function createLinkedSheet() {
  const { NPCActorSheet } = dnd5e.applications.actor;

  // Insert the new part ahead of the warnings/tabs parts so the tab body renders with the others.
  const withLinked = insertPart(NPCActorSheet.PARTS, "warnings", "linked", {
    container: { classes: ["tab-body"], id: "tabs" },
    template: `modules/${MODULE_ID}/templates/linked-tab.hbs`,
    templates: [BODY_TEMPLATE],
    scrollable: [""]
  });
  const parts = insertPart(withLinked, "warnings", "native", {
    container: { classes: ["tab-body"], id: "tabs" },
    template: `modules/${MODULE_ID}/templates/native-tab.hbs`,
    templates: [NATIVE_TEMPLATE],
    scrollable: [""]
  });

  return class LinkedCharacterSheet extends NPCActorSheet {
    /** @override */
    static DEFAULT_OPTIONS = { classes: ["linked-character"] };

    /** @override */
    static PARTS = parts;

    /** @override */
    static TABS = [
      ...NPCActorSheet.TABS,
      { tab: "linked", label: "LINKED.Tab", icon: "fa-solid fa-link", condition: doc => accessFor(doc) !== "none" },
      { tab: "native", label: "LINKED.NativeTab", icon: "fa-solid fa-box-open" }
    ];

    /** @inheritDoc */
    async _preparePartContext(partId, context, options) {
      context = await super._preparePartContext(partId, context, options);
      if ( partId === "linked" ) Object.assign(context, buildLinkContext(this.actor));
      if ( partId === "native" ) Object.assign(context, buildNativeContext(this.actor));
      return context;
    }

    /** @inheritDoc */
    async _onRender(context, options) {
      await super._onRender(context, options);
      const root = this.element.querySelector('[data-application-part="linked"]');
      if ( root ) wireLinked(root, this.actor);
      const native = this.element.querySelector('[data-application-part="native"]');
      if ( native ) wireNative(native, this.actor);
    }
  };
}
