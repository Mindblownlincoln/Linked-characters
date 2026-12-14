import { MODULE_ID } from "./config.mjs";
import { effectFlag, recalculate } from "./damage.mjs";
import { ask } from "./abyss.mjs";

/**
 * Charge strike (Nightblood): on a hit with a chosen weapon, the wielder may spend any number of charges, up to a cap, to
 * deal that much extra damage (force by default).
 *
 * `flags.linked-characters.chargeStrike`, on an effect of the wielder:
 *
 *   { "item": "Nightblood",                                  // the weapon (name or ID); leave out for any attack
 *     "counter": { "actor": "Vantablack Sabre", "item": "Charges" },   // where the charges live; defaults to the wielder
 *     "type": "force",                                       // damage type
 *     "cap": "@details.level" }                              // most that can be spent at once (a formula)
 *
 * `flags.linked-characters.chargeStrikeUnlimited` = `{ "actors": ["Vantablack Sabre"] }`, on an effect of the same
 * wielder, is the capstone (Oblivion): the cap goes away, and spells cast by the listed actors can be given the same
 * charge spend.
 *
 * Charges are spent by raising the counter item's `uses.spent`. The player of the wielder is asked how many on each hit.
 */

const lower = value => String(value ?? "").trim().toLowerCase();
const same = (doc, ref) => !!ref && [doc?.id, doc?.name].some(v => v && (lower(v) === lower(ref)));

/** The counter item named by a flag, or null. */
export function findCounter(wielder, ref) {
  const holderRef = ref?.actor;
  const holder = holderRef ? (game.actors.get(holderRef) ?? game.actors.getName(holderRef)) : wielder;
  const name = ref?.item ?? ref;
  const item = holder?.items.get(name) ?? holder?.items.getName(name);
  return item?.system?.uses ? item : null;
}

/** Charges left on a counter item. */
export const available = counter => Math.max(Number(counter?.system?.uses?.value) || 0, 0);

/** The cap on one spend: the flag's formula, or unlimited. */
export function capFor(wielder, flag, unlimited, charges) {
  if ( unlimited ) return charges;
  try {
    const roll = new Roll(String(flag.cap ?? "@details.level"), wielder.getRollData());
    roll.evaluateSync({ strict: false });
    return Math.max(Math.floor(roll.total) || 0, 0);
  } catch(err) {
    return 0;
  }
}

/** Who gets to use a charge strike for this attacker and item: the attacker itself, or an Oblivion owner for its spells. */
export function wielderFor(attacker, used) {
  const own = effectFlag(attacker, "chargeStrike");
  if ( own && (!own.item || same(used, own.item)) ) return { wielder: attacker, flag: own };
  if ( used?.type !== "spell" ) return null;
  for ( const token of canvas.scene?.tokens ?? [] ) {
    const actor = token.actor;
    if ( !actor || (actor === attacker) ) continue;
    const flag = effectFlag(actor, "chargeStrike");
    const unlimited = effectFlag(actor, "chargeStrikeUnlimited");
    if ( flag && [].concat(unlimited?.actors ?? []).some(ref => same(attacker, ref)) ) return { wielder: actor, flag };
  }
  return null;
}

/**
 * Offer a charge strike for one hit and add the damage.
 * @param {object} ditem        Midi's damage item for the target (modified in place).
 * @param {Actor} attacker
 * @param {Actor} target
 * @param {Item} used           The item the attack came from.
 */
export async function chargeStrike(ditem, attacker, target, used) {
  const found = wielderFor(attacker, used);
  if ( !found ) return;
  const { wielder, flag } = found;
  const counter = findCounter(wielder, flag.counter ?? flag.item);
  const charges = available(counter);
  const unlimited = !!effectFlag(wielder, "chargeStrikeUnlimited");
  const max = Math.min(charges, capFor(wielder, flag, unlimited, charges));
  const dealt = (ditem.rawDamageDetail ?? ditem.damageDetail ?? []).reduce((sum, d) => sum + (Number(d.damage) || 0), 0);
  if ( !counter || (max <= 0) || (dealt <= 0) ) return;

  const amount = Number(await ask(wielder, {
    kind: "amount", name: wielder.name, item: used?.name ?? "", target: target?.name ?? "", max
  })) || 0;
  const spend = Math.clamp(Math.floor(amount), 0, max);
  if ( !spend ) return;

  await counter.update({ "system.uses.spent": (Number(counter.system.uses.spent) || 0) + spend });
  const entry = { damage: spend, type: lower(flag.type) || "force" };
  for ( const list of [ditem.rawDamageDetail, ditem.damageDetail] ) if ( Array.isArray(list) ) list.push({ ...entry });
  recalculate(ditem, target);
}
