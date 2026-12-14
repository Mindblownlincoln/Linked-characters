import { MODULE_ID } from "./config.mjs";

/**
 * What players can see and do on the Linked tab. A world setting picks the level for players who own the linked actor;
 * GMs always have full access, and users who do not own the actor see nothing.
 *
 *  - none:     the tab is hidden.
 *  - summary:  a short card: the source, tether, last sync and how many items are copied.
 *  - readonly: the full tab with every control disabled.
 *  - edit:     the full tab, editable. The source list is limited to actors the player owns.
 */
export const ACCESS_LEVELS = ["none", "summary", "readonly", "edit"];

/** Register the world setting. */
export function registerAccessSetting() {
  game.settings.register(MODULE_ID, "playerAccess", {
    name: "LINKED.Access.SettingName",
    hint: "LINKED.Access.SettingHint",
    scope: "world",
    config: true,
    type: String,
    default: "none",
    choices: Object.fromEntries(ACCESS_LEVELS.map(level => [level, `LINKED.Access.${level}`])),
    onChange: () => {
      for ( const app of foundry.applications.instances.values() ) {
        if ( app.document?.documentName === "Actor" ) app.render();
      }
    }
  });
}

/**
 * The access the current user has to an actor's Linked tab.
 * @param {Actor} actor
 * @returns {"none"|"summary"|"readonly"|"edit"}
 */
export function accessFor(actor) {
  if ( game.user.isGM ) return "edit";
  if ( !actor?.isOwner ) return "none";
  const level = game.settings.get(MODULE_ID, "playerAccess");
  return ACCESS_LEVELS.includes(level) ? level : "none";
}
