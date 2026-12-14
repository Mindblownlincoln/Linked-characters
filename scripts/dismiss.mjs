import { MODULE_ID, ACTOR_TYPE } from "./config.mjs";
import { dependentsOf, getLink, presetMode } from "./sync.mjs";
import { isActiveGM, escapeHtml as escape } from "/modules/smithy-lib/scripts/index.mjs";

/**
 * Auto-dismiss: when a source actor goes down (0 hit points, or the unconscious or dead status), the linked characters
 * that derive from it leave every scene. Nothing brings them back when the source recovers.
 */

const STATUSES = ["unconscious", "dead"];

/** Register the world setting that switches auto-dismiss on or off. */
export function registerDismissSetting() {
  game.settings.register(MODULE_ID, "autoDismiss", {
    name: "LINKED.Dismiss.SettingName",
    hint: "LINKED.Dismiss.SettingHint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });
}

const enabled = () => game.settings.get(MODULE_ID, "autoDismiss");

/**
 * Remove every token of the given linked characters from all scenes and say so in chat.
 * @param {Actor[]} actors
 */
async function dismiss(actors) {
  for ( const actor of actors ) {
    let removed = 0;
    for ( const scene of game.scenes ) {
      const ids = scene.tokens.filter(t => t.actorId === actor.id).map(t => t.id);
      if ( !ids.length ) continue;
      try {
        await scene.deleteEmbeddedDocuments("Token", ids);
        removed += ids.length;
      } catch(err) {
        console.warn(`${MODULE_ID} | Could not dismiss ${actor.name} from ${scene.name}:`, err.message);
      }
    }
    if ( removed ) {
      await ChatMessage.create({
        content: `<p>${escape(game.i18n.format("LINKED.Dismiss.Message", { name: actor.name }))}</p>`,
        speaker: { alias: actor.name }
      });
    }
  }
}

/**
 * `updateActor`: a source's hit points reached 0, or a linked character whose hit points follow its source (synced or
 * shared) reached 0 itself. Only the active GM acts.
 */
export function onActorUpdate(actor, changes) {
  if ( !isActiveGM() || !enabled() ) return;
  if ( !foundry.utils.hasProperty(changes, "system.attributes.hp.value") ) return;
  if ( (actor.system.attributes?.hp?.value ?? 1) > 0 ) return;

  if ( actor.type === ACTOR_TYPE ) {
    const cfg = getLink(actor);
    if ( cfg.dismissOnZero || ["sync", "share"].includes(presetMode(cfg, "hitPoints")) ) dismiss([actor]);
    return;
  }
  dismiss(dependentsOf(actor.id));
}

/**
 * `createActiveEffect`: a source actor gained the unconscious or dead status. Only the active GM acts.
 */
export function onEffectCreate(effect) {
  if ( !isActiveGM() || !enabled() ) return;
  const actor = effect.parent;
  if ( (actor?.documentName !== "Actor") || (actor.type === ACTOR_TYPE) ) return;
  if ( !STATUSES.some(status => effect.statuses?.has(status)) ) return;
  dismiss(dependentsOf(actor.id));
}
