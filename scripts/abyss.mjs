import { MODULE_ID, SOCKET } from "./config.mjs";
import { effectFlag } from "./damage.mjs";

/**
 * Consuming Abyss: spells that target or include a linked actor (a manifest blade) affect its protected actor instead.
 * The protected actor may spend a spell slot of the spell's level for advantage on the save, or for resistance to the
 * spell's damage.
 *
 * It is switched on by the flag `flags.linked-characters.consumingAbyss` on an effect of the protected actor:
 *
 *   { "actor": "Vantablack Sabre" }
 *
 * `actor` is the ID or name of the actor whose token is the stand-in. Put the effect on something the actor only has when
 * the power applies (a level-gated feature) and add `flags.smithy-lib.presentWhile` = "@linked" so it is only on while
 * the token is on a scene. Only spells cast by foes of the protected actor (opposite token disposition) are redirected.
 *
 * The choice is asked of the protected actor's player (or the GM if no owner is online) over the module socket, and
 * the chosen benefit is a temporary effect that is removed when the workflow finishes. It runs from
 * `midi-qol.preAoETargetConfirmation` (see rift.mjs), after any Pulling Rift redirection.
 */

const FLAG = "consumingAbyss";
const TIMEOUT = 60000;
const pending = new Map();

/** Choices offered. */
export const CHOICES = ["none", "advantage", "resistance"];

/* -------------------------------------------- */
/*  Finding the rule                            */
/* -------------------------------------------- */

/** The protected token whose Abyss pulls the given pulled token's spells onto itself. */
export function abyssFor(scene, caster, stand) {
  for ( const protector of scene.tokens ) {
    const flag = effectFlag(protector.actor, FLAG);
    if ( !flag?.actor || (protector.id === stand.id) ) continue;
    const ref = String(flag.actor).trim();
    if ( (stand.actor?.id !== ref) && (stand.actor?.name !== ref) ) continue;
    if ( (caster.disposition * protector.disposition) >= 0 ) continue;
    return protector;
  }
  return null;
}

/** The damage types a spell activity deals. */
export function damageTypesOf(activity) {
  const types = new Set();
  for ( const part of activity?.damage?.parts ?? [] ) for ( const type of part.types ?? [] ) types.add(type);
  return [...types];
}

const spellLevelOf = workflow => Number(workflow.spellLevel ?? workflow.castData?.castLevel ?? workflow.item?.system?.level ?? 0);
const slotKey = level => `spell${level}`;

/** Whether the actor has a slot of exactly this level. */
export function hasSlot(actor, level) {
  return (level > 0) && (Number(actor.system.spells?.[slotKey(level)]?.value) > 0);
}

/* -------------------------------------------- */
/*  Prompt                                      */
/* -------------------------------------------- */

/** How much to spend: a number input. @returns {Promise<number>} 0 if cancelled. */
async function askAmountHere({ name, item, target, max }) {
  const result = await foundry.applications.api.DialogV2.prompt({
    window: { title: game.i18n.localize("LINKED.Strike.Title") },
    content: `<p>${game.i18n.format("LINKED.Strike.Prompt", { name, item, target, max })}</p>
      <div class="form-group"><label>${game.i18n.localize("LINKED.Strike.Amount")}</label>
      <div class="form-fields"><input type="number" name="amount" min="0" max="${max}" step="1" value="0" autofocus></div></div>`,
    ok: {
      label: game.i18n.localize("LINKED.Strike.Spend"), icon: "fa-solid fa-bolt",
      callback: (event, button) => Number(button.form.elements.amount.value)
    },
    rejectClose: false
  });
  return Math.clamp(Math.floor(Number(result)) || 0, 0, max);
}

/** Ask the user the question, locally. @returns {Promise<string|number>} A value of CHOICES, or an amount. */
async function askHere(details) {
  if ( details.kind === "amount" ) return askAmountHere(details);
  const { name, spell, level, canAdvantage, canResist } = details;
  const buttons = [{ action: "none", label: game.i18n.localize("LINKED.Abyss.None"), icon: "fa-solid fa-xmark", default: true }];
  if ( canAdvantage ) buttons.unshift({
    action: "advantage", label: game.i18n.localize("LINKED.Abyss.Advantage"), icon: "fa-solid fa-dice-d20"
  });
  if ( canResist ) buttons.unshift({
    action: "resistance", label: game.i18n.localize("LINKED.Abyss.Resistance"), icon: "fa-solid fa-shield-halved"
  });
  const choice = await foundry.applications.api.DialogV2.wait({
    window: { title: game.i18n.localize("LINKED.Abyss.Title") },
    content: `<p>${game.i18n.format("LINKED.Abyss.Prompt", { name, spell, level })}</p>`,
    buttons,
    rejectClose: false
  });
  return CHOICES.includes(choice) ? choice : "none";
}

/** The user who should answer for an actor: an online owner who is not a GM, otherwise the active GM. */
function responderFor(actor) {
  const owner = game.users.find(u => u.active && !u.isGM && actor.testUserPermission(u, "OWNER"));
  return owner ?? game.users.activeGM;
}

/** Ask whoever answers for the protected actor. Falls back to "none" if nobody answers in time. */
export async function ask(actor, details) {
  const user = responderFor(actor);
  if ( !user || user.isSelf ) return askHere(details);
  const id = foundry.utils.randomID();
  const fallback = (details.kind === "amount") ? 0 : "none";
  return new Promise(resolve => {
    const timer = setTimeout(() => { pending.delete(id); resolve(fallback); }, TIMEOUT);
    pending.set(id, answer => { clearTimeout(timer); pending.delete(id); resolve(answer); });
    game.socket.emit(SOCKET, { action: "abyssAsk", id, to: user.id, from: game.user.id, details });
  });
}

/** Socket listener: answer a question from another client, or receive an answer. */
export function onAbyssSocket(message) {
  if ( message?.action === "abyssAsk" && (message.to === game.user.id) ) {
    askHere(message.details).then(answer => game.socket.emit(SOCKET, {
      action: "abyssAnswer", id: message.id, to: message.from, answer
    }));
  } else if ( (message?.action === "abyssAnswer") && (message.to === game.user.id) ) {
    pending.get(message.id)?.(message.answer);
  }
}

/* -------------------------------------------- */
/*  Effects                                     */
/* -------------------------------------------- */

/** Build the temporary effect for a choice. */
export function effectData(choice, workflow, types) {
  const changes = (choice === "advantage")
    ? [{ key: "flags.midi-qol.advantage.ability.save.all", mode: CONST.ACTIVE_EFFECT_MODES.CUSTOM, value: "1" }]
    : types.map(type => ({ key: "system.traits.dr.value", mode: CONST.ACTIVE_EFFECT_MODES.ADD, value: type }));
  return {
    name: game.i18n.localize(`LINKED.Abyss.Effect.${choice}`),
    img: "icons/svg/aura.svg",
    changes,
    flags: { [MODULE_ID]: { abyssWorkflow: workflow.id } }
  };
}

/** `midi-qol.RollComplete`: remove the temporary effects of a finished workflow. */
export async function cleanUp(workflow) {
  if ( !game.users.activeGM?.isSelf ) return;
  for ( const actor of game.actors ) {
    const ids = actor.effects.filter(e => e.getFlag(MODULE_ID, "abyssWorkflow") === workflow.id).map(e => e.id);
    if ( ids.length ) await actor.deleteEmbeddedDocuments("ActiveEffect", ids);
  }
}

/* -------------------------------------------- */
/*  Redirecting                                 */
/* -------------------------------------------- */

/**
 * Swap the stand-in token for the protected one in a spell's targets, then offer the choice.
 * @param {object} workflow   A Midi-QOL workflow.
 * @param {Scene} scene
 * @param {TokenDocument} caster
 * @returns {Promise<string|null>}  The name of the protected actor the spell was moved onto, if any.
 */
export async function redirectSpell(workflow, scene, caster) {
  const activity = workflow.activity;
  if ( workflow.item?.type !== "spell" ) return null;
  const targets = [...workflow.targets];
  for ( const target of targets ) {
    const stand = target.document ?? target;
    const protector = abyssFor(scene, caster, stand);
    if ( !protector ) continue;
    const protectorToken = protector.object ?? canvas.tokens.get(protector.id);
    if ( !protectorToken ) continue;

    const kept = targets.filter(t => t !== target);
    if ( !kept.some(t => (t.document ?? t).id === protector.id) ) kept.push(protectorToken);
    workflow.setTargets(new Set(kept));
    canvas.tokens.setTargets?.(kept.map(t => (t.document ?? t).id));

    // The choice costs a slot of exactly the spell's level, so cantrips and uncastable levels get none.
    const level = spellLevelOf(workflow);
    const types = damageTypesOf(activity);
    const slot = hasSlot(protector.actor, level);
    const canAdvantage = slot && (activity?.type === "save");
    const canResist = slot && (types.length > 0);
    if ( canAdvantage || canResist ) {
      const answer = await ask(protector.actor, {
        name: protector.actor.name, spell: workflow.item.name, level, canAdvantage, canResist
      });
      const choice = CHOICES.includes(answer) ? answer : "none";
      if ( choice !== "none" ) {
        await protector.actor.update({ [`system.spells.${slotKey(level)}.value`]: protector.actor.system.spells[slotKey(level)].value - 1 });
        await protector.actor.createEmbeddedDocuments("ActiveEffect", [effectData(choice, workflow, types)]);
      }
    }
    return protector.actor.name;
  }
  return null;
}
