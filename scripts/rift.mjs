import { MODULE_ID } from "./config.mjs";
import { effectFlag } from "./damage.mjs";
import { redirectSpell } from "./abyss.mjs";

/**
 * Pulling Rift: while a linked actor (such as a manifest blade) is on the scene, ranged attacks and area effects from
 * foes that would pass or land near it, or that include it, are redirected to it.
 *
 * The rule hangs on an effect on the protected actor (put it on an item that transfers to the actor, so it only applies
 * while the item is held), with the flag `flags.linked-characters.pullingRift`:
 *
 *   { "actor": "Vantablack Sabre", "range": 10 }
 *
 * `actor` is the ID or name of the actor whose token pulls things in; `range` is in scene units (default 10). Add
 * `flags.smithy-lib.presentWhile` = "@linked" on the same effect and it is only on while the token is on a scene.
 *
 * - Ranged attacks: each target whose line from the attacker passes within range of the token is replaced by the token.
 * - Area effects: when the area is placed within range of the token, or already includes it, circles and squares are
 *   re-centred on the token and cones and lines are turned to point at it. Targets are then re-picked for the new area.
 *
 * It runs in Midi-QOL's `midi-qol.preAoETargetConfirmation` hook, after the area is placed and before targets are
 * confirmed, on the client of the user making the roll.
 */

const FLAG = "pullingRift";
const done = new WeakSet();

/* -------------------------------------------- */
/*  Geometry                                    */
/* -------------------------------------------- */

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Shortest distance from a point to the segment a-b. */
export function segmentDistance(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  if ( !lengthSq ) return dist(p, a);
  const t = Math.clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq, 0, 1);
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}

/** The point a region shape is cast from: its origin, or the middle of a rectangle. */
export function shapeOrigin(shape) {
  if ( shape.type === "rectangle" ) return { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
  return { x: shape.x, y: shape.y };
}

/**
 * The same shape moved onto a point: circles, rings and squares are centred on it, cones and lines are turned to point at
 * it from where they start. Shapes that are attached to a token (emanations) are left alone.
 * @param {object} shape
 * @param {{x: number, y: number}} point
 * @returns {object}
 */
export function redirectShape(shape, point) {
  const moved = foundry.utils.deepClone(shape);
  switch ( shape.type ) {
    case "circle":
    case "ring":
      moved.x = point.x;
      moved.y = point.y;
      break;
    case "rectangle":
      moved.x = point.x - shape.width / 2;
      moved.y = point.y - shape.height / 2;
      break;
    case "cone":
    case "line":
      if ( dist(shape, point) > 1 ) moved.rotation = Math.toDegrees(Math.atan2(point.y - shape.y, point.x - shape.x));
      break;
  }
  return moved;
}

/* -------------------------------------------- */
/*  Finding the rule                            */
/* -------------------------------------------- */

const centerOf = token => token.getCenterPoint ? token.getCenterPoint({ x: token.x, y: token.y }) : { x: token.x, y: token.y };

/** Scene units to pixels. */
const pixels = (scene, units) => units * scene.grid.size / scene.grid.distance;

/** The Rifts in play: protected tokens with the flag and the token that pulls for each. */
export function riftsIn(scene, attacker) {
  const rifts = [];
  for ( const protector of scene.tokens ) {
    const flag = effectFlag(protector.actor, FLAG);
    if ( !flag?.actor ) continue;
    if ( (attacker.disposition * protector.disposition) >= 0 ) continue;      // only foes of the protected actor
    const ref = String(flag.actor).trim();
    const pull = scene.tokens.find(t => t.actor && ((t.actor.id === ref) || (t.actor.name === ref)));
    if ( !pull || (pull.id === attacker.id) ) continue;
    rifts.push({ protector, pull, range: Number(flag.range) || 10 });
  }
  return rifts;
}

/** How far a point is from a token's edge, in pixels. */
const gap = (scene, token, distance) => Math.max(distance - (Math.min(token.width, token.height) * scene.grid.size / 2), 0);

/* -------------------------------------------- */
/*  Redirecting                                 */
/* -------------------------------------------- */

const regionIncludes = (region, point) => {
  const target = region.object ?? region;
  try { return !!target.testPoint?.(point, region.elevation?.bottom ?? 0); } catch(err) { return false; }
};

/** Redirect the areas a workflow placed. @returns {Promise<boolean>} Whether anything moved. */
async function redirectAreas(workflow, scene, rift) {
  const center = centerOf(rift.pull);
  const range = pixels(scene, rift.range);
  let moved = false;
  for ( const uuid of workflow.templateUuids ?? [] ) {
    const region = fromUuidSync(uuid, { strict: false });
    if ( region?.documentName !== "Region" ) continue;
    const shapes = region.toObject().shapes;
    const near = shapes.some(shape => (shape.type !== "emanation")
      && (gap(scene, rift.pull, dist(shapeOrigin(shape), center)) <= range));
    if ( !near && !regionIncludes(region, center) ) continue;
    const after = shapes.map(shape => redirectShape(shape, center));
    if ( JSON.stringify(after) === JSON.stringify(shapes) ) continue;
    await region.update({ shapes: after });
    moved = true;
  }
  if ( moved ) {
    await new Promise(resolve => setTimeout(resolve, 50));
    workflow.selectAllTemplateTargets?.();
  }
  return moved;
}

/** Redirect single targets of a ranged attack. @returns {boolean} Whether anything moved. */
function redirectAttack(workflow, scene, attacker, rift) {
  const from = centerOf(attacker);
  const center = centerOf(rift.pull);
  const range = pixels(scene, rift.range);
  const pullToken = rift.pull.object ?? canvas.tokens.get(rift.pull.id);
  if ( !pullToken ) return false;

  const targets = [...workflow.targets];
  let moved = false;
  const kept = [];
  for ( const target of targets ) {
    const doc = target.document ?? target;
    if ( doc.id === rift.pull.id ) { kept.push(target); continue; }
    const passes = gap(scene, rift.pull, segmentDistance(center, from, centerOf(doc))) <= range;
    if ( passes ) moved = true;
    else kept.push(target);
  }
  if ( !moved ) return false;
  if ( !kept.some(t => (t.document ?? t).id === rift.pull.id) ) kept.push(pullToken);
  workflow.setTargets(new Set(kept));
  canvas.tokens.setTargets?.(kept.map(t => (t.document ?? t).id));
  return true;
}

/** `midi-qol.preAoETargetConfirmation`: pull ranged attacks and areas towards a Rift. */
export async function onPreAoETargetConfirmation(workflow) {
  try {
    if ( !canvas.scene || done.has(workflow) ) return;
    const attacker = workflow.token?.document ?? workflow.token ?? fromUuidSync(workflow.tokenUuid ?? "", { strict: false });
    const activity = workflow.activity;
    if ( !attacker?.parent || (attacker.parent !== canvas.scene) || !activity ) return;
    const area = !!activity.target?.template?.type;
    const ranged = activity.attack?.type?.value === "ranged";

    if ( area || ranged ) {
      for ( const rift of riftsIn(canvas.scene, attacker) ) {
        const redirected = area
          ? await redirectAreas(workflow, canvas.scene, rift)
          : redirectAttack(workflow, canvas.scene, attacker, rift);
        if ( redirected ) {
          done.add(workflow);
          ui.notifications.info(game.i18n.format("LINKED.Rift.Redirected", { name: rift.pull.name }));
          break;
        }
      }
    }

    // Consuming Abyss runs after Pulling Rift, so a spell pulled onto the token is then passed on to its owner.
    const owner = await redirectSpell(workflow, canvas.scene, attacker);
    if ( owner ) ui.notifications.info(game.i18n.format("LINKED.Abyss.Redirected", { spell: workflow.item.name, name: owner }));
  } catch(err) {
    console.warn(`${MODULE_ID} | Pulling Rift / Consuming Abyss failed:`, err);
  }
}
