import { MODULE_ID, ACTOR_TYPE } from "./config.mjs";
import { buildLinkContext, wireLinked } from "./link-ui.mjs";
import { accessFor } from "./access.mjs";
import { buildNativeContext, wireNative } from "./native-ui.mjs";
import { tidy } from "/modules/smithy-lib/scripts/index.mjs";

/**
 * Tidy 5e Sheets integration for linked characters.
 *
 * Tidy's NPC sheet is registered for the Linked Character type as well, and the Linked tab is added to it through
 * Tidy's tab API. If Tidy's NPC sheet is the default for NPCs in the world, it is also the default for linked
 * characters.
 */
export function registerTidySheet() {
  tidy.registerTidyActorSheet({
    moduleId: MODULE_ID, baseType: "npc", actorType: ACTOR_TYPE, label: "LINKED.TidySheetLabel", className: "LinkedTidyNpcSheet"
  });

  tidy.registerTidyTab("npc", {
    moduleId: MODULE_ID,
    tabId: "linked",
    title: "LINKED.Tab",
    iconClass: "fa-solid fa-link",
    path: `modules/${MODULE_ID}/templates/linked-tidy.hbs`,
    enabled: actor => (actor?.type === ACTOR_TYPE) && (accessFor(actor) !== "none"),
    getContext: actor => buildLinkContext(actor),
    wire: wireLinked,
    options: { layout: ["quadrone"] }
  });

  tidy.registerTidyTab("npc", {
    moduleId: MODULE_ID,
    tabId: "native",
    title: "LINKED.NativeTab",
    iconClass: "fa-solid fa-box-open",
    path: `modules/${MODULE_ID}/templates/native-tidy.hbs`,
    enabled: actor => actor?.type === ACTOR_TYPE,
    getContext: actor => buildNativeContext(actor),
    wire: wireNative,
    options: { layout: ["quadrone"] }
  });
}
