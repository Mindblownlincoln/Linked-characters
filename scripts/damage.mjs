import { MODULE_ID } from "./config.mjs";
import { isActiveGM } from "/modules/smithy-lib/scripts/index.mjs";
import { chargeStrike } from "./strike.mjs";

/**
 * Damage-type overrides driven by flags on an actor's active effects, applied through Midi-QOL's
 * `midi-qol.preTargetDamageApplication` hook:
 *
 * - `flags.linked-characters.damageDealtType`: a damage type, for example "fire". Damage the actor deals becomes that
 *   type.
 * - `flags.linked-characters.damageTakenType`: `{ "to": "fire", "except": ["cold", "psychic"] }`. Damage the actor takes
 *   becomes the `to` type, apart from the types listed in `except`.
 * - `flags.linked-characters.tempHpOnDealt`: a formula such as "@abilities.con.mod". When the actor deals fire damage,
 *   its temporary hit points are set to the result, replacing what it had.
 *
 * - `flags.linked-characters.chargeOnDamage`: `{ "item": "Charges", "actor": "Vantablack Sabre" }`. All damage the actor takes
 *   is added to that item's charge counter (its `uses.spent` goes down, never below 0). `actor` is an ID or name and
 *   defaults to the actor taking the damage. Combine it with `flags.smithy-lib.presentWhile` on the same effect so it
 *   only counts while the other actor is on a scene.
 * - `flags.linked-characters.healOnDealt`: `{ "item": "Nightblood", "activity": "Charge Strike", "fraction": 0.5 }`. When the
 *   actor deals damage with that item (and activity, if given), it heals for `fraction` of the damage dealt (default
 *   half, rounded down), or for all of it if the hit dropped the target to 0. `item` and `activity` are names or IDs;
 *   leave both out to heal from everything the actor deals.
 *
 * The flags live on the effect documents, so they apply while the effect is applied to the actor (not disabled or
 * suppressed). Only the active GM changes anything.
 */

const NOT_DAMAGE = new Set(["healing", "temphp", "temp", "maximum"]);

/** The first value set for a flag on any of the actor's applied effects. */
export function effectFlag(actor, key) {
  const effects = actor?.appliedEffects ?? actor?.effects?.filter(e => !e.disabled) ?? [];
  for ( const effect of effects ) {
    const value = effect.flags?.[MODULE_ID]?.[key];
    if ( (value !== undefined) && (value !== null) && (value !== "") ) return value;
  }
  return undefined;
}

const lower = value => String(value ?? "").trim().toLowerCase();
const asList = value => (Array.isArray(value) ? value : (value instanceof Set) ? [...value] : (value ? [value] : [])).map(lower);

/**
 * The damage dealt and taken conversions that apply to one hit.
 * @returns {{dealt: string|null, taken: {to: string, except: string[]}|null}}
 */
function conversions(attacker, target) {
  const dealt = lower(effectFlag(attacker, "damageDealtType")) || null;
  const flag = effectFlag(target, "damageTakenType");
  const to = lower((typeof flag === "string") ? flag : flag?.to);
  return { dealt, taken: to ? { to, except: asList(flag?.except) } : null };
}

/**
 * Give a damage type its new value, or return it unchanged.
 * @param {string} type
 * @param {{dealt: string|null, taken: {to: string, except: string[]}|null}} rules
 */
function convertType(type, { dealt, taken }) {
  let result = lower(type);
  if ( !result || NOT_DAMAGE.has(result) ) return type;
  if ( dealt ) result = dealt;
  if ( taken && !taken.except.includes(result) ) result = taken.to;
  return result;
}

/** The damage entries of a Midi damage item: `{damage, type}` lists, before and after the target's resistances. */
const detailLists = item => [item.rawDamageDetail, item.damageDetail].filter(Array.isArray);

/**
 * Work out what the target takes once the types have changed, using dnd5e's own resistance calculation, and update the
 * Midi damage item to match.
 */
export function recalculate(item, actor) {
  const raw = item.rawDamageDetail ?? item.damageDetail;
  if ( !raw?.length || (typeof actor?.calculateDamage !== "function") ) return;
  const summary = actor.calculateDamage(raw.map(d => ({
    value: Number(d.damage) || 0, type: d.type, properties: new Set(d.properties ?? [])
  })));
  if ( !summary ) return;

  const applied = Math.max(Math.floor(summary.amount ?? 0), 0);
  const oldTemp = item.oldTempHP ?? actor.system.attributes?.hp?.temp ?? 0;
  const oldHP = item.oldHP ?? actor.system.attributes?.hp?.value ?? 0;
  const tempDamage = Math.min(oldTemp, applied);
  const hpDamage = Math.min(oldHP, applied - tempDamage);
  item.damageDetail = [...summary].map(d => ({ ...d, damage: d.value, type: d.type }));
  item.totalDamage = raw.reduce((sum, d) => sum + (Number(d.damage) || 0), 0);
  item.appliedDamage = applied;
  item.tempDamage = tempDamage;
  item.hpDamage = hpDamage;
  item.newTempHP = oldTemp - tempDamage;
  item.newHP = oldHP - hpDamage;
}

/** Add the damage a target took to the counter named by its `chargeOnDamage` flag. */
async function addCharges(target, item) {
  const flag = effectFlag(target, "chargeOnDamage");
  const amount = Number(item.appliedDamage) || 0;
  if ( !flag?.item || (amount <= 0) ) return;
  const ref = String(flag.actor ?? "").trim();
  const holder = ref ? (game.actors.get(ref) ?? game.actors.getName(ref)) : target;
  const counter = holder?.items.get(flag.item) ?? holder?.items.getName(flag.item);
  const spent = Number(counter?.system?.uses?.spent);
  if ( !counter || !Number.isFinite(spent) ) return;
  await counter.update({ "system.uses.spent": Math.max(spent - amount, 0) });
}

const matches = (doc, ref) => !ref || [doc?.id, doc?.name].some(v => v && (lower(v) === lower(ref)));

/** Heal the attacker from damage it dealt, following its `healOnDealt` flag. */
async function healFromDamage(attacker, item, source, workflow) {
  const flag = effectFlag(attacker, "healOnDealt");
  const amount = Number(item.appliedDamage) || 0;
  if ( !flag || (amount <= 0) ) return;
  const used = source ?? workflow?.item;
  const activity = workflow?.activity;
  if ( !matches(used, flag.item) || !matches(activity, flag.activity) ) return;
  const killed = (Number(item.oldHP ?? 1) > 0) && (Number(item.newHP) <= 0);
  const fraction = Number.isFinite(Number(flag.fraction)) ? Number(flag.fraction) : 0.5;
  const heal = killed ? amount : Math.floor(amount * fraction);
  const hp = attacker.system.attributes?.hp;
  if ( !hp || (heal <= 0) ) return;
  const value = Math.min(hp.value + heal, hp.effectiveMax ?? hp.max);
  if ( value > hp.value ) await attacker.update({ "system.attributes.hp.value": value });
}

const tempHpGiven = new WeakSet();

/** Set the attacker's temporary hit points from its `tempHpOnDealt` formula, once per workflow. */
async function grantTempHp(attacker, item, workflow) {
  const formula = effectFlag(attacker, "tempHpOnDealt");
  if ( !formula || !detailLists(item).some(list => list.some(d => (lower(d.type) === "fire") && (Number(d.damage) > 0))) ) return;
  if ( workflow && tempHpGiven.has(workflow) ) return;
  if ( workflow ) tempHpGiven.add(workflow);
  try {
    const roll = new Roll(String(formula), attacker.getRollData());
    roll.evaluateSync({ strict: false });
    const value = Math.max(Math.floor(roll.total), 0);
    if ( Number.isFinite(value) ) await attacker.update({ "system.attributes.hp.temp": value });
  } catch(err) {
    console.warn(`${MODULE_ID} | Could not evaluate tempHpOnDealt "${formula}":`, err.message);
  }
}

/**
 * `midi-qol.preTargetDamageApplication`: rewrite the damage types of one hit, then recalculate what the target takes.
 * @param {Token} token                    The target token.
 * @param {object} data                    Midi's data: `{item, workflow, ditem}` (or `damageItem`).
 */
export async function onPreTargetDamageApplication(token, data = {}) {
  if ( !isActiveGM() ) return;
  const item = data.ditem ?? data.damageItem;
  if ( !item ) return;
  const workflow = data.workflow;
  const attacker = workflow?.actor ?? data.item?.actor ?? workflow?.token?.actor ?? workflow?.item?.actor;
  const target = token?.actor;
  if ( !attacker && !target ) return;

  const rules = conversions(attacker, target);
  let changed = false;
  if ( rules.dealt || rules.taken ) {
    for ( const list of detailLists(item) ) {
      for ( const detail of list ) {
        const type = convertType(detail.type, rules);
        if ( type !== detail.type ) {
          detail.type = type;
          changed = true;
        }
      }
    }
  }
  if ( changed ) recalculate(item, target);
  if ( attacker && target ) await chargeStrike(item, attacker, target, data.item ?? workflow?.item);
  if ( target ) await addCharges(target, item);
  if ( attacker ) await healFromDamage(attacker, item, data.item, workflow);
  if ( attacker ) await grantTempHp(attacker, item, workflow);
}
