import { MODULE_ID, ACTOR_TYPE } from "./config.mjs";
import { getLink, getSource } from "./sync.mjs";
import { isActiveGM, createQueue } from "/modules/smithy-lib/scripts/index.mjs";

/**
 * Tether: a linked character's token cannot be moved further than a set distance from its source actor's token, and
 * is pulled along when the source moves away. Distances are measured centre to centre in scene units, including
 * elevation, and only on the scene currently being viewed.
 *
 * Drag mode (a GM-only toggle in the token tools) reverses the pull: moving a linked token drags its source's token along
 * behind it, by the same rules.
 */

const EPSILON = 0.001;
/** Foundry writes movement data into the options it is given, so every update needs a fresh object. */
const opts = () => ({ linkedTether: true });

/** Distance in scene units between two points, including the difference in elevation. */
const measure = (a, b) => canvas.grid.measurePath([a, b]).distance;

/** Centre of a token if its top-left corner were at `position`, with the elevation it would have there. */
const centerAt = (tokenDoc, position) => {
  // The document's own x/y/elevation follow the animation; the source data is where the token has been sent.
  const src = tokenDoc._source;
  const point = position ?? { x: src.x, y: src.y };
  const center = tokenDoc.getCenterPoint(point);
  return { x: center.x, y: center.y, elevation: point.elevation ?? src.elevation ?? 0 };
};

/** Tokens on the scene that belong to a given actor. */
const tokensOf = (scene, actorId) => scene.tokens.filter(t => t.actorId === actorId);

/**
 * The source token nearest to a linked token.
 * @returns {{token: TokenDocument, center: {x: number, y: number}}|null}
 */
function nearestSourceToken(linkedToken) {
  const source = getSource(linkedToken.actor);
  if ( !source ) return null;
  const here = centerAt(linkedToken);
  let best = null;
  for ( const token of tokensOf(linkedToken.parent, source.id) ) {
    const center = centerAt(token);
    const distance = measure(center, here);
    if ( !best || (distance < best.distance) ) best = { token, center, distance };
  }
  return best;
}

let suspendedUntil = 0;

/**
 * Switch the tether off for a short time, for movement a module makes itself (a teleport or swap).
 * A single update or move can also skip it with the option `ignoreTether: true`.
 * @param {number} [ms=2000]
 */
export function suspendTether(ms = 2000) {
  suspendedUntil = Date.now() + ms;
}

/** Whether a movement is exempt from tethers: an explicit option, or a recent `suspendTether`. */
const bypassed = operation => !!(operation?.linkedTether || operation?.ignoreTether || (Date.now() < suspendedUntil));

/** Whether tether checks can run for a token: viewed scene, linked character with a tether set. */
function tetherOf(tokenDoc) {
  const actor = tokenDoc.actor;
  if ( (actor?.type !== ACTOR_TYPE) || !canvas.ready || (tokenDoc.parent !== canvas.scene) ) return 0;
  return getLink(actor).tether || 0;
}

/** Whether the GM's drag mode is on: moving a linked token pulls its source along (toggled from the token tools). */
const dragMode = () => game.user.isGM && game.settings.get(MODULE_ID, "gmDragsSource");

/**
 * The tokens that follow a moving token, with the tether that holds each. Normally that is the linked characters of a
 * source token. In drag mode it is the source's tokens when a linked token is the one moving.
 * @returns {{token: TokenDocument, tether: number}[]}
 */
function followersOf(tokenDoc) {
  const scene = tokenDoc.parent;
  const actor = tokenDoc.actor;
  if ( actor?.type === ACTOR_TYPE ) {
    const link = getLink(actor);
    if ( !dragMode() || !link.source || !link.tether ) return [];
    return tokensOf(scene, link.source).map(token => ({ token, tether: link.tether, oneWay: false }));
  }
  if ( !tokenDoc.actorId ) return [];
  return scene.tokens.filter(t => (t.actor?.type === ACTOR_TYPE) && (getLink(t.actor).source === tokenDoc.actorId)
    && getLink(t.actor).tether).map(token => ({ token, tether: getLink(token.actor).tether, oneWay: getLink(token.actor).tetherOneWay }));
}

/* -------------------------------------------- */
/*  Preventing movement                         */
/* -------------------------------------------- */

/** Whether GMs are currently held to tethers (toggled from the token tools). */
const gmEnforced = () => game.settings.get(MODULE_ID, "enforceTetherForGM");

/**
 * `preMoveToken`: a linked token that is moved beyond its tether goes as far as the end of its tether and stops there.
 * The movement is not allowed to continue as planned, so it is replaced by the same path cut short at the last
 * waypoint within range. A path that ends closer to the source than the token already is stays allowed, so a token that
 * is out of range can walk back. GMs are only held to the tether while the token-tools toggle is on.
 */
export function limitMovement(tokenDoc, movement, operation) {
  if ( bypassed(operation) || (game.user.isGM && (!gmEnforced() || dragMode())) ) return;
  const tether = tetherOf(tokenDoc);
  if ( !tether ) return;
  const near = nearestSourceToken(tokenDoc);
  if ( !near ) return;

  const path = movement.passed?.waypoints?.length ? movement.passed.waypoints : [movement.destination];
  const allowed = point => {
    const distance = measure(near.center, centerAt(tokenDoc, point));
    return (distance <= tether + EPSILON) || (distance < near.distance - EPSILON);
  };
  const stop = path.findIndex(point => !allowed(point));
  if ( stop < 0 ) return;

  const kept = path.slice(0, stop).map(({ x, y, elevation, action }) => ({ x, y, elevation, action }));
  if ( kept.length ) {
    ui.notifications.info("LINKED.Tether.Stopped", { localize: true });
    // Walk the part of the path that is in range, once this movement has been refused.
    setTimeout(() => tokenDoc.move(kept, { linkedTether: true }), 50);
  } else {
    ui.notifications.warn(game.i18n.format("LINKED.Tether.TooFar", { distance: tether, units: canvas.grid.units || "" }));
  }
  return false;
}

/* -------------------------------------------- */
/*  Pulling                                     */
/* -------------------------------------------- */

/**
 * Move a linked token to the nearest spot within its tether, along the line towards its source.
 * @param {TokenDocument} linkedToken
 */
/** Run pulls for one token strictly one after another, so a path of waypoints is followed in order. */
const enqueue = createQueue({ label: `${MODULE_ID} | Could not pull a linked token back within its tether:`, onError: () => false });

/** Where a token is, or is on its way to being. The document's x/y lag behind while it animates. */
const originOf = token => ({ x: token._source.x, y: token._source.y, elevation: token._source.elevation ?? 0 });

/**
 * Work out where a linked token should step to so that it is within its tether of a point (the source token's
 * centre): in a straight line towards the source, on the nearest grid position that is in range.
 * @param {TokenDocument} linkedToken
 * @param {{x: number, y: number, elevation: number}} base     Where the token is, or is about to be.
 * @param {{x: number, y: number, elevation: number}} center   The source token's centre.
 * @param {number} tether
 * @returns {{x: number, y: number, elevation: number}|null}   The new position, or null if no step is needed.
 */
function stepToward(linkedToken, base, center, tether) {
  const here = centerAt(linkedToken, base);
  const distance = measure(center, here);
  if ( distance <= tether + EPSILON ) return null;

  const offset = { x: here.x - base.x, y: here.y - base.y };
  let ratio = tether / distance;
  for ( let i = 0; i < 8; i++, ratio *= 0.9 ) {
    // Move in a straight line towards the source in all three dimensions, so a source in the air lifts the token.
    const point = {
      x: center.x + ((here.x - center.x) * ratio),
      y: center.y + ((here.y - center.y) * ratio),
      elevation: center.elevation + ((here.elevation - center.elevation) * ratio)
    };
    let origin = { x: point.x - offset.x, y: point.y - offset.y, elevation: point.elevation };
    try {
      origin = linkedToken.getSnappedPosition(origin);
    } catch(err) { /* keep the unsnapped position */ }
    const destination = { x: origin.x, y: origin.y, elevation: origin.elevation ?? base.elevation };
    const landing = { x: destination.x + offset.x, y: destination.y + offset.y, elevation: destination.elevation };
    if ( measure(center, landing) > tether + EPSILON ) continue;
    const moved = (destination.x !== base.x) || (destination.y !== base.y) || (destination.elevation !== base.elevation);
    return moved ? destination : null;
  }
  return null;
}

/** Drop waypoints that lie on the straight line between their neighbours. */
function simplify(path) {
  const out = [];
  for ( const point of path ) {
    const prev = out.at(-1);
    if ( prev && (prev.x === point.x) && (prev.y === point.y) && (prev.elevation === point.elevation) ) continue;
    out.push(point);
  }
  return out.filter((c, i) => {
    const a = out[i - 1];
    const b = out[i + 1];
    if ( !a || !b ) return true;
    const u = [c.x - a.x, c.y - a.y, c.elevation - a.elevation];
    const v = [b.x - c.x, b.y - c.y, b.elevation - c.elevation];
    const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const dot = (u[0] * v[0]) + (u[1] * v[1]) + (u[2] * v[2]);
    return cross.some(n => Math.abs(n) > EPSILON) || (dot < 0);
  });
}

/**
 * Bring a linked token within its tether of each of the given source positions, in order. The steps are worked out
 * first and then walked as one movement, so the linked token travels at the same pace as the source instead of
 * stopping and starting for every waypoint.
 * @param {TokenDocument} linkedToken
 * @param {{x: number, y: number, elevation: number}[]} [points]  Source centres. Default: where the source is now.
 */
async function pullAlong(linkedToken, points) {
  const tether = tetherOf(linkedToken);
  if ( !tether ) return;
  const targets = points?.length ? points : [nearestSourceToken(linkedToken)?.center].filter(Boolean);
  let base = originOf(linkedToken);
  const path = [];
  for ( const center of targets ) {
    const next = stepToward(linkedToken, base, center, tether);
    if ( !next ) continue;
    path.push(next);
    base = next;
  }
  const waypoints = simplify(path);
  if ( waypoints.length ) await linkedToken.move(waypoints, opts());
}

/** Pull every linked token of a source actor along the given source positions. */
function pullDependents(scene, sourceActorId, points) {
  for ( const token of scene.tokens ) {
    const actor = token.actor;
    if ( (actor?.type !== ACTOR_TYPE) || (getLink(actor).source !== sourceActorId) || !getLink(actor).tether ) continue;
    enqueue(token.id, () => pullAlong(token, points));
  }
}

/* -------------------------------------------- */
/*  Following the source                        */
/* -------------------------------------------- */

/** Lower the elevation of a point only as far as the tether needs when the source is above or below it. */
function settleElevation(point, source, tether) {
  const step = canvas.grid.distance || 5;
  const direction = Math.sign(source.elevation - point.elevation);
  let elevation = point.elevation;
  for ( let i = 0; (i < 400) && (measure(source, { ...point, elevation }) > tether + EPSILON); i++ ) {
    if ( elevation === source.elevation ) break;
    elevation += direction * step;
    if ( ((direction > 0) && (elevation > source.elevation)) || ((direction < 0) && (elevation < source.elevation)) ) {
      elevation = source.elevation;
    }
  }
  return elevation;
}

const MAX_SEARCH = 1500;

/** Whether a wall stands between two points for this token. */
const blockedBetween = (token, from, to) => !!token.object?.checkCollision(to, { origin: from, type: "move", mode: "any" });

/**
 * Find a way around walls from one point to another through grid cells that all lie within the tether of the source.
 * Steps are cell to cell and each is checked for walls as the token itself would meet them. The search is bounded.
 * @returns {{x: number, y: number, elevation: number}[]|null}  Centres to walk through (not the start), or null.
 */
function routeAround(token, from, to, source, tether) {
  const grid = canvas.grid;
  const key = o => `${o.i},${o.j}`;
  const pointOf = o => ({ ...grid.getCenterPoint(o), elevation: to.elevation });
  const startOffset = grid.getOffset(from);
  const goal = key(grid.getOffset(to));
  const first = { offset: startOffset, point: from, g: 0, f: measure(from, to), parent: null };
  const open = new Map([[key(startOffset), first]]);
  const closed = new Set();

  for ( let n = 0; (n < MAX_SEARCH) && open.size; n++ ) {
    let node;
    for ( const candidate of open.values() ) if ( !node || (candidate.f < node.f) ) node = candidate;
    open.delete(key(node.offset));
    closed.add(key(node.offset));
    if ( key(node.offset) === goal ) {
      const path = [];
      for ( let c = node; c.parent; c = c.parent ) path.unshift(c.point);
      return path.length ? [...path.slice(0, -1), to] : null;
    }
    for ( const next of grid.getAdjacentOffsets(node.offset) ) {
      const id = key(next);
      if ( closed.has(id) ) continue;
      const point = pointOf(next);
      if ( measure(source, point) > tether + EPSILON ) continue;   // the way round must stay within the tether
      if ( blockedBetween(token, node.point, point) ) continue;
      const g = node.g + measure(node.point, point);
      const known = open.get(id);
      if ( known && (known.g <= g) ) continue;
      open.set(id, { offset: next, point, g, f: g + measure(point, to), parent: node });
    }
  }
  return null;
}

/**
 * How a linked token gets from where it is to a point on the source's trail: straight there if no wall is in the way,
 * otherwise round the wall if there is room within the tether.
 * @returns {{x: number, y: number, elevation: number}[]|null}  Centres to walk through, or null if there is no way.
 */
function routeTo(token, from, to, source, tether) {
  if ( !blockedBetween(token, from, to) ) return [to];
  return routeAround(token, from, to, source, tether);
}

/**
 * Plan how a linked token retraces the path a source token took. The trail is the source's own path. Whenever the
 * source gets further than the tether from the linked token, the linked token walks along the trail, exactly where the
 * source went, until it is back within range, and no further, so it always stays behind the source.
 * @param {TokenDocument} linkedToken
 * @param {{x: number, y: number, elevation: number}[]} trail   Centres the source passed through, in order.
 * @param {number} tether
 * @returns {{waypoints: object[], firstIndex: number, blockedAt: number|null}}
 *   The waypoints to walk, where in the trail the first step is needed, and the trail index at which a wall left the
 *   linked token with no way to keep within range (null if it never does).
 */
function planFollow(linkedToken, trail, tether) {
  const base = originOf(linkedToken);
  let here = centerAt(linkedToken, base);
  const offset = { x: here.x - base.x, y: here.y - base.y };
  const toOrigin = (center, elevation) => {
    const position = { x: center.x - offset.x, y: center.y - offset.y, elevation };
    try { return linkedToken.getSnappedPosition(position); } catch(err) { return position; }
  };

  const path = [];
  let firstIndex = -1;
  let pointer = -1;
  let blockedAt = null;
  for ( let k = 1; k < trail.length; k++ ) {
    const source = trail[k];
    if ( measure(source, here) <= tether + EPSILON ) continue;
    let j = pointer + 1;
    while ( (j < k) && (measure(source, trail[j]) > tether + EPSILON) ) j++;
    // On the trail already: retrace every point in between. Otherwise get to the point where it joins, round any wall.
    const points = (pointer >= 0) ? trail.slice(pointer + 1, j + 1) : routeTo(linkedToken, here, trail[j], source, tether);
    if ( !points ) {
      blockedAt = k;
      break;
    }
    const elevation = settleElevation(trail[j], source, tether);
    for ( const center of points ) path.push(toOrigin(center, elevation));
    here = { ...trail[j], elevation };
    pointer = j;
    if ( firstIndex < 0 ) firstIndex = k;
  }

  // Snapping can leave the token a little out of range at the end; close the gap in a straight line.
  const end = trail.at(-1);
  if ( (blockedAt === null) && (measure(end, here) > tether + EPSILON) ) {
    const last = path.at(-1) ?? base;
    const step = stepToward(linkedToken, last, end, tether);
    if ( step ) {
      path.push(step);
      if ( firstIndex < 0 ) firstIndex = trail.length - 1;
    }
  }
  return { waypoints: simplify(path), firstIndex, blockedAt };
}

/**
 * `moveToken`: when a source token moves, its linked characters retrace its path behind it. A linked token only starts
 * to move once the source has got far enough away to need it, timed against the source's own animation, so it never
 * gets ahead of the source. Only the active GM acts.
 */
export function followSource(tokenDoc, movement, operation) {
  if ( bypassed(operation) || !isActiveGM() ) return;
  if ( !canvas.ready || (tokenDoc.parent !== canvas.scene) ) return;

  const trail = [movement.origin, ...(movement.passed?.waypoints ?? [])].filter(Boolean).map(p => centerAt(tokenDoc, p));
  if ( trail.length < 2 ) return;
  // Time at which the source's animation reaches each point of the trail.
  const lengths = trail.map((p, i) => (i === 0) ? 0 : Math.hypot(p.x - trail[i - 1].x, p.y - trail[i - 1].y));
  for ( let i = 1; i < lengths.length; i++ ) lengths[i] += lengths[i - 1];
  const total = lengths.at(-1) || 1;
  const duration = movement.animation?.duration ?? 0;

  for ( const { token, tether } of followersOf(tokenDoc) ) {
    enqueue(token.id, async () => {
      const plan = planFollow(token, trail, tether);
      if ( !plan.waypoints.length ) return;
      // The follower should reach the trail just as the leader gets out of range, so it leaves early enough to cover
      // the ground from where it stands to the trail. It moves at the same pace as the leader.
      const start = originOf(token);
      const lead = Math.hypot(plan.waypoints[0].x - start.x, plan.waypoints[0].y - start.y);
      const delay = duration * ((lengths[plan.firstIndex] - lead) / total);
      if ( delay > 0 ) await new Promise(resolve => setTimeout(resolve, delay));
      await token.move(plan.waypoints, opts());
    });
  }
}

/**
 * `preMoveToken` for a source token: if a wall would leave a linked character unable to keep within its tether, the
 * source is stopped at the last point where it still could. The move is refused and replayed cut short. Like the
 * linked token's own limit, it applies to GMs only while the token-tools toggle is on.
 */
export function limitSource(tokenDoc, movement, operation) {
  if ( bypassed(operation) || operation?.tetherTruncated ) return;
  if ( !canvas.ready || (tokenDoc.parent !== canvas.scene) ) return;
  // A GM moving a source is only held to this while the toggle is on; a GM dragging a linked token always is.
  const dragging = tokenDoc.actor?.type === ACTOR_TYPE;
  if ( !dragging && game.user.isGM && !gmEnforced() ) return;
  const path = movement.passed?.waypoints ?? [];
  if ( !path.length ) return;

  // A one-way tether holds the linked token only, so it never stops the source.
  const followers = followersOf(tokenDoc).filter(f => !f.oneWay);
  if ( !followers.length ) return;

  const trail = [movement.origin, ...path].map(p => centerAt(tokenDoc, p));
  let stopAt = Infinity;
  for ( const { token, tether } of followers ) {
    const { blockedAt } = planFollow(token, trail, tether);
    if ( blockedAt !== null ) stopAt = Math.min(stopAt, blockedAt);
  }
  if ( !Number.isFinite(stopAt) ) return;

  const kept = path.slice(0, stopAt - 1).map(({ x, y, elevation, action }) => ({ x, y, elevation, action }));
  ui.notifications.warn("LINKED.Tether.Blocked", { localize: true });
  if ( kept.length ) setTimeout(() => tokenDoc.move(kept, { tetherTruncated: true }), 50);
  return false;
}

/** `updateActor`: when a tether is set or shortened, bring in linked tokens that are now too far. */
export function recheckTether(actor, changes) {
  if ( (actor.type !== ACTOR_TYPE) || !changes.flags?.[MODULE_ID] || !isActiveGM() || !canvas.ready ) return;
  for ( const token of canvas.scene.tokens ) if ( token.actorId === actor.id ) enqueue(token.id, () => pullAlong(token));
}

/* -------------------------------------------- */
/*  GM toggle                                   */
/* -------------------------------------------- */

/** Register the client setting behind the GM toggle. */
export function registerTetherSetting() {
  game.settings.register(MODULE_ID, "enforceTetherForGM", {
    scope: "client", config: false, type: Boolean, default: false
  });
  game.settings.register(MODULE_ID, "gmDragsSource", {
    scope: "client", config: false, type: Boolean, default: false
  });
}

/** `getSceneControlButtons`: token tools to hold the GM to tethers, and to let the GM drag a source with its linked token. */
export function addTetherToggle(controls) {
  const tokens = controls.tokens;
  if ( !tokens || !game.user.isGM ) return;
  tokens.tools.linkedTether = {
    name: "linkedTether",
    title: "LINKED.Tether.Toggle",
    icon: "fa-solid fa-link",
    order: Object.keys(tokens.tools).length,
    toggle: true,
    active: gmEnforced(),
    onChange: (event, active) => game.settings.set(MODULE_ID, "enforceTetherForGM", !!active)
  };
  tokens.tools.linkedDrag = {
    name: "linkedDrag",
    title: "LINKED.Tether.DragToggle",
    icon: "fa-solid fa-people-pulling",
    order: Object.keys(tokens.tools).length,
    toggle: true,
    active: dragMode(),
    onChange: (event, active) => game.settings.set(MODULE_ID, "gmDragsSource", !!active)
  };
}
