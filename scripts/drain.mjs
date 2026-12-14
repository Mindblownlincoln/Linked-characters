import { MODULE_ID } from "./config.mjs";
import { isActiveGM } from "/modules/smithy-lib/scripts/index.mjs";

/**
 * Hit point drain from an item: the holder loses hit points when they first hold it and at the start of each of their
 * turns while they hold it.
 *
 * Put `flags.linked-characters.hpDrain` on an effect of the item (one that transfers to the actor, so it only applies
 * while the item is equipped):
 *
 *   { "amount": "@attributes.prof" }
 *
 * `amount` is a number or a formula over the holder's roll data. The hit points are taken straight from the holder's
 * current hit points (not temporary hit points, and not reduced by resistance), down to 0 at the lowest. Only the active
 * GM applies it.
 */

const FLAG = "hpDrain";

/** The amount an effect drains from an actor. */
export function drainAmount(effect, actor) {
  const formula = String(effect.getFlag(MODULE_ID, FLAG)?.amount ?? "").trim();
  if ( !formula ) return 0;
  try {
    const roll = new Roll(formula, actor.getRollData());
    roll.evaluateSync({ strict: false });
    return Math.max(Math.floor(roll.total) || 0, 0);
  } catch(err) {
    console.warn(`${MODULE_ID} | Could not evaluate hpDrain "${formula}":`, err.message);
    return 0;
  }
}

/** Drain every applied effect of an actor that has the flag. @returns {Promise<number>} Hit points taken. */
export async function drain(actor, effects = actor.appliedEffects) {
  let total = 0;
  for ( const effect of effects ) if ( effect.getFlag(MODULE_ID, FLAG) ) total += drainAmount(effect, actor);
  const hp = actor.system.attributes?.hp;
  if ( !hp || !total || (hp.value <= 0) ) return 0;
  const taken = Math.min(total, hp.value);
  await actor.update({ "system.attributes.hp.value": hp.value - taken });
  return taken;
}

/** `updateItem`: an item with a drain was just equipped, so the holder loses hit points now. */
export function onItemEquipped(item, changes) {
  if ( !isActiveGM() || !item.actor || (changes.system?.equipped !== true) ) return;
  const effects = item.effects.filter(e => e.getFlag(MODULE_ID, FLAG) && !e.disabled);
  if ( effects.length ) drain(item.actor, item.actor.appliedEffects.filter(e => effects.some(x => x.id === e.id)));
}

/** `combatTurnChange`: a turn started, so its actor loses hit points to anything draining them. */
export function onTurnStart(combat, prior, current) {
  if ( !isActiveGM() ) return;
  const combatant = combat.combatants.get(current?.combatantId);
  if ( combatant?.actor ) drain(combatant.actor);
}
