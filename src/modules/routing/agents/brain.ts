// Pure, DOM-free, timer-free 2-D behavior state machine for the five routing agent avatars.
// Agents roam text/UI surfaces ("perches") and the window floor under gravity: walks are linear, hops are projectile
// arcs (constant horizontal speed, vertical motion under g), falls are free falls. Routes between surfaces come from a
// reachability graph (hop limits + fall edges) searched with Dijkstra, so agents climb from text to text instead of
// flying across empty space. Time (`now` ms) and randomness (`rand` in [0, 1)) are explicit parameters.

import { AGENT_IDS, type AgentId, type Emote, type Mood } from './sprites.ts';
import { AWAY_KEY, FLOOR_KEY, makeFloorSurface, type Surface, type SurfaceKind } from './surfaces.ts';

export { AWAY_KEY, FLOOR_KEY, type Surface, type SurfaceKind };

export type SurfaceTag = 'floor' | 'text' | 'own' | 'away';
export type Action = 'idle' | 'walk' | 'run' | 'jump' | 'hop' | 'fall' | 'exit' | 'sit' | 'chase' | 'meeting';
export type JumpKind = 'normal' | 'hop' | 'double' | 'stomp' | 'leap';
export type MoveEasing = 'linear' | 'hop' | 'fall';
export type Arrive = 'stroll' | 'rest' | 'exit' | 'meeting';

/**
 * One motion segment. `linear`: walk (x and y linear). `hop`: projectile arc, x linear over the whole duration,
 * y rises under gravity to `apexY` at `tUpMs`, then falls to `toY`. `fall`: free fall from rest (tUpMs = 0).
 * `g` is gravity in px/ms² (0 for walks).
 */
export interface Move {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  startMs: number;
  durationMs: number;
  easing: MoveEasing;
  apexY: number;
  tUpMs: number;
  g: number;
}

/** One edge of a route: walk along `from` to `takeoffX`, then hop or fall onto `to` at `landX`. */
export interface PathStep {
  kind: 'hop' | 'fall';
  from: string;
  to: string;
  takeoffX: number;
  landX: number;
}

export interface AgentState {
  id: AgentId;
  x: number;
  y: number;
  surfaceKey: string;
  surfaceRelX: number;
  move: Move | null;
  facing: 1 | -1;
  action: Action;
  actionUntil: number;
  jumpKind: JumpKind;
  jumpSeq: number;
  landJump: JumpKind | null;
  exitPhase: 'leaving' | 'away' | null;
  awaySide: 'left' | 'right' | null;
  path: PathStep[];
  travel: 'walk' | 'air' | 'pause' | null;
  arrive: Arrive;
  goalKey: string | null;
  mood: Mood;
  moodUntil: number;
  emote: Emote | null;
  emoteUntil: number;
  bubble: boolean;
  speedFactor: number;
  roam: boolean;
  blinking: boolean;
  nextBlinkAt: number;
  blinkEndAt: number;
  pokeTimes: number[];
  chasePartner: AgentId | null;
  chaseRole: 'runner' | 'chaser' | null;
}

export interface MeetingState {
  phase: 'gather' | 'talk';
  centerX: number;
  startedAt: number;
  talkStartAt: number;
  endAt: number;
  talkDurMs: number;
  participants: AgentId[];
  slots: Partial<Record<AgentId, number>>;
  speakerIndex: number;
  nextTurnAt: number;
}

export interface BrainState {
  worldWidth: number;
  worldHeight: number;
  spriteWidth: number;
  surfaces: Surface[];
  speed: number;
  meetingsEnabled: boolean;
  reactionsEnabled: boolean;
  reducedMotion: boolean;
  rtl: boolean;
  userIdle: boolean;
  lastUserInputAt: number;
  lastErrorAt: number | null;
  lastErrorAgent: AgentId | null;
  nextMeetingAt: number;
  meeting: MeetingState | null;
  friends: Partial<Record<AgentId, AgentId>>;
  friendCooldowns: Record<string, number>;
  agents: Record<AgentId, AgentState>;
}

export interface BrainOptions {
  worldWidth: number;
  worldHeight: number;
  spriteWidth: number;
  surfaces?: readonly Surface[];
  speed?: number;
  meetingsEnabled?: boolean;
  reactionsEnabled?: boolean;
  reducedMotion?: boolean;
  rtl?: boolean;
  roam?: Partial<Record<AgentId, boolean>>;
  now: number;
  rand: () => number;
}

export const BASE_WALK_SPEED = 32; // px/s
export const RUN_MULTIPLIER = 1.6;
export const SAD_SPEED_MULTIPLIER = 0.65;
export const MEETING_GATHER_MULTIPLIER = 1.35;

// Physics and reachability (all distances in sprite sizes).
export const GRAVITY_PER_SPRITE = 60; // g = 60 × sprite size px/s²
export const APEX_SPRITES = 0.75; // apex height above the higher of take-off and landing
export const MAX_HOP_DX_SPRITES = 5;
export const MAX_HOP_RISE_SPRITES = 3.5;
export const MAX_PATH_HOPS = 12;
export const HOP_COST_SPRITES = 3;
export const FALL_COST_SPRITES = 2;
export const PATH_PAUSE_MIN_MS = 450;
export const PATH_PAUSE_MAX_MS = 1100;

export const USER_IDLE_MS = 90_000;
export const ERROR_ESCALATION_MS = 30_000;
export const POKE_WINDOW_MS = 3_000;
export const POKE_ANGRY_COUNT = 4;
export const FRIEND_COOLDOWN_MS = 60_000;
export const FRIEND_HEART_MS = 2_000;

export const EXIT_MIN_AWAY_MS = 3_000;
export const EXIT_MAX_AWAY_MS = 8_000;

export const MEETING_MIN_INTERVAL_MS = 240_000; // 4 min
export const MEETING_MAX_INTERVAL_MS = 480_000; // 8 min
export const MEETING_MIN_TALK_MS = 10_000;
export const MEETING_MAX_TALK_MS = 15_000;
export const MEETING_TURN_MS = 2_000;
export const MEETING_GATHER_TIMEOUT_MS = 30_000;

export const BLINK_DURATION_MS = 150;
export const BLINK_MIN_GAP_MS = 2_000;
export const BLINK_MAX_GAP_MS = 6_000;

export const MEETING_EMOTES: readonly Emote[] = ['dots', 'bulb', 'question', 'bang', 'heart', 'note'];

const MOOD_EMOTES: Record<Mood, Emote | null> = {
  neutral: null,
  happy: 'heart',
  excited: 'sparkle',
  sad: 'sweat',
  angry: 'anger',
  surprised: 'bang',
  sleepy: 'zzz',
};

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const range = (rand: () => number, min: number, max: number): number => min + rand() * (max - min);
const pairKey = (a: AgentId, b: AgentId): string => (a < b ? `${a}:${b}` : `${b}:${a}`);
const pickOne = <T>(arr: readonly T[], rand: () => number): T =>
  arr[Math.min(arr.length - 1, Math.floor(rand() * arr.length))];

export function isAgentId(value: string): value is AgentId {
  return (AGENT_IDS as readonly string[]).includes(value);
}

export function agentFromHash(hash: string): AgentId | null {
  const clean = hash.startsWith('#/') ? hash.slice(2) : hash.replace(/^#/, '');
  return isAgentId(clean) ? clean : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Surfaces and geometry
// ---------------------------------------------------------------------------------------------------------------

function normalizeSurfaces(
  surfaces: readonly Surface[] | undefined,
  worldWidth: number,
  worldHeight: number,
): Surface[] {
  const floor = makeFloorSurface(worldWidth, worldHeight);
  if (!surfaces || surfaces.length === 0) return [floor];
  const out: Surface[] = [floor];
  for (const s of surfaces) {
    if (s.key === FLOOR_KEY || s.kind === 'floor') continue;
    out.push({ ...s });
  }
  return out;
}

export function getFloor(state: Pick<BrainState, 'surfaces' | 'worldWidth' | 'worldHeight'>): Surface {
  const found = state.surfaces.find((s) => s.key === FLOOR_KEY);
  return found ?? makeFloorSurface(state.worldWidth, state.worldHeight);
}

export function findSurface(state: Pick<BrainState, 'surfaces'>, key: string): Surface | undefined {
  return state.surfaces.find((s) => s.key === key);
}

export function surfaceMinX(s: Surface): number {
  return s.x0;
}

export function surfaceMaxX(s: Surface, spriteWidth: number): number {
  return Math.max(s.x0, s.x1 - spriteWidth);
}

export function surfaceTopY(s: Surface, spriteWidth: number): number {
  return Math.max(0, s.y - spriteWidth);
}

export function relXOnSurface(s: Surface, x: number, spriteWidth: number): number {
  const minX = surfaceMinX(s);
  const maxX = surfaceMaxX(s, spriteWidth);
  const span = maxX - minX;
  return span > 0 ? clamp((x - minX) / span, 0, 1) : 0;
}

export function xFromRelOnSurface(s: Surface, rel: number, spriteWidth: number): number {
  const minX = surfaceMinX(s);
  const maxX = surfaceMaxX(s, spriteWidth);
  return Math.round(minX + clamp(rel, 0, 1) * (maxX - minX));
}

export function maxFloorX(state: Pick<BrainState, 'worldWidth' | 'spriteWidth'>): number {
  return Math.max(0, state.worldWidth - state.spriteWidth);
}

// ---------------------------------------------------------------------------------------------------------------
// Physics
// ---------------------------------------------------------------------------------------------------------------

/** Gravity in px/s² for a sprite of `spriteWidth` px (60 sprite sizes per second squared). */
export function gravity(spriteWidth: number): number {
  return GRAVITY_PER_SPRITE * spriteWidth;
}

/**
 * Projectile hop from (fromX, fromY) to (toX, toY): apex 0.75 sprite heights above the higher end,
 * t_up = sqrt(2·(y0 − apexY)/g), t_down = sqrt(2·(y1 − apexY)/g), x linear over T = t_up + t_down.
 */
export function hopMove(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  now: number,
  spriteWidth: number,
): Move {
  const gS = gravity(spriteWidth);
  const apexY = Math.min(fromY, toY) - APEX_SPRITES * spriteWidth;
  const tUp = Math.sqrt((2 * (fromY - apexY)) / gS);
  const tDown = Math.sqrt((2 * (toY - apexY)) / gS);
  return {
    fromX,
    fromY,
    toX,
    toY,
    startMs: now,
    durationMs: (tUp + tDown) * 1000,
    easing: 'hop',
    apexY,
    tUpMs: tUp * 1000,
    g: gS / 1e6,
  };
}

/** Free fall from rest: duration sqrt(2h/g), accelerating; x drifts linearly. Null when there is nothing to fall. */
export function fallMove(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  now: number,
  spriteWidth: number,
): Move | null {
  const h = toY - fromY;
  if (h < 0.5) return null;
  const gS = gravity(spriteWidth);
  const t = Math.sqrt((2 * h) / gS);
  return {
    fromX,
    fromY,
    toX,
    toY,
    startMs: now,
    durationMs: t * 1000,
    easing: 'fall',
    apexY: fromY,
    tUpMs: 0,
    g: gS / 1e6,
  };
}

function walkMove(fromX: number, y: number, toX: number, speedPxPerSec: number, now: number): Move | null {
  const dist = Math.abs(toX - fromX);
  if (dist < 0.5 || speedPxPerSec <= 0) return null;
  const durationMs = Math.max(120, Math.round((dist / speedPxPerSec) * 1000));
  return { fromX, fromY: y, toX, toY: y, startMs: now, durationMs, easing: 'linear', apexY: y, tUpMs: 0, g: 0 };
}

/** Position on a move at time `now`: linear for walks, the exact gravity parabola for hops and falls. */
export function positionAt(move: Move, now: number): { x: number; y: number } {
  if (move.durationMs <= 0 || now >= move.startMs + move.durationMs) {
    return { x: move.toX, y: move.toY };
  }
  if (now <= move.startMs) {
    return { x: move.fromX, y: move.fromY };
  }
  const t = now - move.startMs;
  const f = t / move.durationMs;
  const x = move.fromX + (move.toX - move.fromX) * f;
  if (move.easing === 'linear') {
    return { x, y: move.fromY + (move.toY - move.fromY) * f };
  }
  if (t <= move.tUpMs) {
    return { x, y: move.fromY - move.g * move.tUpMs * t + 0.5 * move.g * t * t };
  }
  const d = t - move.tUpMs;
  return { x, y: move.apexY + 0.5 * move.g * d * d };
}

/** Current (x, y) of an agent at time `now`. */
export function agentPos(agent: AgentState, now: number): { x: number; y: number } {
  return agent.move ? positionAt(agent.move, now) : { x: agent.x, y: agent.y };
}

/** True while the agent is in a hop or a fall. */
export function isAirborne(agent: Pick<AgentState, 'move'>): boolean {
  return agent.move !== null && agent.move.easing !== 'linear';
}

/** Semantic surface tag exposed in `data-surface`: 'floor' | 'text' | 'own' | 'away'. */
export function surfaceTag(state: Pick<BrainState, 'surfaces'>, agent: AgentState): SurfaceTag {
  if (agent.action === 'exit' || agent.surfaceKey === AWAY_KEY) return 'away';
  if (agent.surfaceKey === FLOOR_KEY) return 'floor';
  const s = findSurface(state, agent.surfaceKey);
  if (!s || s.kind === 'floor') return 'floor';
  return s.owner === agent.id ? 'own' : 'text';
}

function cloneState(state: BrainState): BrainState {
  const agents = {} as Record<AgentId, AgentState>;
  for (const id of AGENT_IDS) {
    const a = state.agents[id];
    agents[id] = {
      ...a,
      move: a.move ? { ...a.move } : null,
      path: [...a.path],
      pokeTimes: [...a.pokeTimes],
    };
  }
  return {
    ...state,
    surfaces: state.surfaces.map((s) => ({ ...s })),
    meeting: state.meeting
      ? {
          ...state.meeting,
          participants: [...state.meeting.participants],
          slots: { ...state.meeting.slots },
        }
      : null,
    friends: { ...state.friends },
    friendCooldowns: { ...state.friendCooldowns },
    agents,
  };
}

/** Walking speed of an agent in px/s (base × per-agent factor × speed setting, slower when sad). */
export function agentWalkSpeed(state: Pick<BrainState, 'speed'>, agent: AgentState): number {
  const moodMul = agent.mood === 'sad' ? SAD_SPEED_MULTIPLIER : 1;
  return BASE_WALK_SPEED * agent.speedFactor * state.speed * moodMul;
}

function reducedMotionPositions(
  worldWidth: number,
  worldHeight: number,
  spriteWidth: number,
  rtl: boolean,
  roamMap: Record<AgentId, boolean>,
): { x: Record<AgentId, number>; y: number } {
  const limit = Math.max(0, worldWidth - spriteWidth);
  const y = Math.max(0, worldHeight - spriteWidth);
  const visible = AGENT_IDS.filter((id) => roamMap[id]);
  const n = visible.length;
  const gap = 6;
  const step = n <= 1 ? 0 : Math.min(spriteWidth + gap, Math.max(0, (limit - 16) / (n - 1)));
  const margin = Math.min(12, limit / 4);
  const x = {} as Record<AgentId, number>;
  for (const id of AGENT_IDS) x[id] = Math.round(clamp(limit - margin, 0, limit));
  visible.forEach((id, i) => {
    const pos = rtl ? margin + i * step : limit - margin - (n - 1 - i) * step;
    x[id] = Math.round(clamp(pos, 0, limit));
  });
  return { x, y };
}

function offscreenX(side: 'left' | 'right', worldWidth: number, spriteWidth: number): number {
  return side === 'left' ? -spriteWidth - 8 : worldWidth + 8;
}

/** Stop where the agent is (a hop or fall in progress completes instantly at its landing point). */
function stopAtCurrent(state: BrainState, agent: AgentState, now: number): void {
  const pos = agent.move && isAirborne(agent) ? { x: agent.move.toX, y: agent.move.toY } : agentPos(agent, now);
  agent.x = pos.x;
  agent.y = pos.y;
  agent.move = null;
  const s = findSurface(state, agent.surfaceKey);
  if (s) {
    agent.x = clamp(agent.x, surfaceMinX(s), surfaceMaxX(s, state.spriteWidth));
    agent.y = surfaceTopY(s, state.spriteWidth);
    agent.surfaceRelX = relXOnSurface(s, agent.x, state.spriteWidth);
  }
}

function scheduleNextMeeting(now: number, rand: () => number): number {
  return now + Math.round(range(rand, MEETING_MIN_INTERVAL_MS, MEETING_MAX_INTERVAL_MS));
}

function nextBlinkTime(now: number, rand: () => number): number {
  return now + Math.round(range(rand, BLINK_MIN_GAP_MS, BLINK_MAX_GAP_MS));
}

function pickRandomRoaming(state: BrainState, rand: () => number): AgentId {
  const roaming = AGENT_IDS.filter((id) => state.agents[id].roam);
  const pool = roaming.length > 0 ? roaming : AGENT_IDS;
  return pickOne(pool, rand);
}

function isGroundedCalm(agent: AgentState): boolean {
  return (
    agent.roam &&
    agent.surfaceKey !== AWAY_KEY &&
    agent.travel === null &&
    !isAirborne(agent) &&
    (agent.mood === 'neutral' || agent.mood === 'happy') &&
    (agent.action === 'idle' || agent.action === 'walk' || agent.action === 'run')
  );
}

function isCalmForChase(agent: AgentState): boolean {
  return (
    agent.roam &&
    agent.surfaceKey !== AWAY_KEY &&
    agent.travel === null &&
    !isAirborne(agent) &&
    (agent.mood === 'neutral' || agent.mood === 'happy') &&
    (agent.action === 'idle' || agent.action === 'walk')
  );
}

function isMeetingParticipant(state: BrainState, id: AgentId): boolean {
  return state.meeting !== null && state.meeting.participants.includes(id);
}

// ---------------------------------------------------------------------------------------------------------------
// Reachability graph and path finding
// ---------------------------------------------------------------------------------------------------------------

/**
 * Hop edge from surface A to surface B. The landing point must be within 5 sprite widths horizontally of the
 * take-off point and at most 3.5 sprite heights higher (any height lower is allowed). Take-off is at A's end nearest
 * B, or straight up/down (take-off x = landing x, as close to `refX` as possible) when they overlap horizontally.
 */
export function hopLanding(
  state: Pick<BrainState, 'spriteWidth'>,
  a: Surface,
  b: Surface,
  refX: number,
): { takeoffX: number; landX: number } | null {
  if (a.key === b.key) return null;
  const sw = state.spriteWidth;
  const rise = a.y - b.y;
  if (rise > MAX_HOP_RISE_SPRITES * sw + 1e-6) return null;

  const aMin = surfaceMinX(a);
  const aMax = surfaceMaxX(a, sw);
  const bMin = surfaceMinX(b);
  const bMax = surfaceMaxX(b, sw);
  const lo = Math.max(aMin, bMin);
  const hi = Math.min(aMax, bMax);

  let takeoffX: number;
  let landX: number;
  if (lo <= hi) {
    if (Math.abs(rise) < 1) return null; // same level and overlapping: effectively the same platform
    takeoffX = landX = clamp(refX, lo, hi);
  } else if (bMin > aMax) {
    takeoffX = aMax;
    landX = bMin;
  } else {
    takeoffX = aMin;
    landX = bMax;
  }
  if (Math.abs(landX - takeoffX) > MAX_HOP_DX_SPRITES * sw + 1e-6) return null;
  return { takeoffX, landX };
}

/**
 * Where a free fall from (x, feetY) lands: the highest surface strictly below whose walkable range can be reached with
 * a sideways drift of at most walking speed × fall time; the floor otherwise. Null when already at floor level.
 */
export function findLandingBelow(
  state: Pick<BrainState, 'surfaces' | 'worldWidth' | 'worldHeight' | 'spriteWidth'>,
  x: number,
  feetY: number,
  walkSpeed: number,
  excludeKey: string | null = null,
): { surface: Surface; landX: number } | null {
  const sw = state.spriteWidth;
  const gS = gravity(sw);
  let best: { surface: Surface; landX: number } | null = null;
  for (const s of state.surfaces) {
    if (s.kind === 'floor' || s.key === excludeKey) continue;
    if (s.y <= feetY + 1) continue;
    if (best && s.y >= best.surface.y) continue;
    const drift = walkSpeed * Math.sqrt((2 * (s.y - feetY)) / gS);
    const landX = clamp(x, surfaceMinX(s), surfaceMaxX(s, sw));
    if (Math.abs(landX - x) <= drift + 1e-6) best = { surface: s, landX };
  }
  if (best) return best;
  const floor = getFloor(state);
  if (floor.y <= feetY + 0.5) return null;
  return { surface: floor, landX: clamp(x, surfaceMinX(floor), surfaceMaxX(floor, sw)) };
}

/** Fall edge: walk past A's `side` end until half the sprite hangs over, then fall onto whatever is below. */
export function fallEdge(
  state: Pick<BrainState, 'surfaces' | 'worldWidth' | 'worldHeight' | 'spriteWidth'>,
  a: Surface,
  side: 'left' | 'right',
  walkSpeed: number,
): PathStep | null {
  if (a.kind === 'floor') return null;
  const sw = state.spriteWidth;
  const aMin = surfaceMinX(a);
  const aMax = surfaceMaxX(a, sw);
  const raw = side === 'right' ? aMax + sw * 0.5 : aMin - sw * 0.5;
  const xEdge = clamp(raw, 0, maxFloorX(state));
  if (xEdge >= aMin && xEdge <= aMax) return null; // touches the window edge: no overhang to step off
  const landing = findLandingBelow(state, xEdge, a.y, walkSpeed, a.key);
  if (!landing) return null;
  return { kind: 'fall', from: a.key, to: landing.surface.key, takeoffX: xEdge, landX: landing.landX };
}

export interface RouteNode {
  cost: number;
  hops: number;
  x: number;
  prev: string | null;
  step: PathStep | null;
}

/**
 * Dijkstra over the current surfaces from `fromKey` (standing at `fromX`): edge cost = walking distance to the
 * take-off point + a fixed cost per hop or fall; paths are limited to MAX_PATH_HOPS edges.
 */
export function computeRoutes(
  state: Pick<BrainState, 'surfaces' | 'worldWidth' | 'worldHeight' | 'spriteWidth'>,
  fromKey: string,
  fromX: number,
  walkSpeed: number,
): Map<string, RouteNode> {
  const sw = state.spriteWidth;
  const byKey = new Map(state.surfaces.map((s) => [s.key, s]));
  const routes = new Map<string, RouteNode>();
  if (!byKey.has(fromKey)) return routes;

  const done = new Set<string>();
  const hopCost = HOP_COST_SPRITES * sw;
  const fallCost = FALL_COST_SPRITES * sw;
  routes.set(fromKey, { cost: 0, hops: 0, x: fromX, prev: null, step: null });

  const relax = (node: RouteNode, step: PathStep, cost: number): void => {
    if (done.has(step.to)) return;
    const existing = routes.get(step.to);
    if (existing && existing.cost <= cost) return;
    routes.set(step.to, { cost, hops: node.hops + 1, x: step.landX, prev: step.from, step });
  };

  for (;;) {
    let bestKey: string | null = null;
    let bestCost = Infinity;
    for (const [k, n] of routes) {
      if (!done.has(k) && n.cost < bestCost) {
        bestCost = n.cost;
        bestKey = k;
      }
    }
    if (bestKey === null) break;
    done.add(bestKey);
    const node = routes.get(bestKey)!;
    if (node.hops >= MAX_PATH_HOPS) continue;
    const a = byKey.get(bestKey)!;

    for (const b of state.surfaces) {
      if (b.key === a.key || done.has(b.key)) continue;
      const land = hopLanding(state, a, b, node.x);
      if (!land) continue;
      relax(
        node,
        { kind: 'hop', from: a.key, to: b.key, takeoffX: land.takeoffX, landX: land.landX },
        node.cost + Math.abs(node.x - land.takeoffX) + hopCost,
      );
    }
    if (a.kind !== 'floor') {
      for (const side of ['left', 'right'] as const) {
        const edge = fallEdge(state, a, side, walkSpeed);
        if (edge) relax(node, edge, node.cost + Math.abs(node.x - edge.takeoffX) + fallCost);
      }
    }
  }
  return routes;
}

/** Steps from the route origin to `targetKey` ([] when already there, null when unreachable). */
export function routeSteps(routes: Map<string, RouteNode>, targetKey: string): PathStep[] | null {
  if (!routes.has(targetKey)) return null;
  const steps: PathStep[] = [];
  let k: string | null = targetKey;
  let guard = 0;
  while (k !== null && guard++ <= MAX_PATH_HOPS + 1) {
    const n: RouteNode | undefined = routes.get(k);
    if (!n || !n.step) break;
    steps.push(n.step);
    k = n.prev;
  }
  return steps.reverse();
}

function routesFor(state: BrainState, agent: AgentState, now: number): Map<string, RouteNode> {
  return computeRoutes(state, agent.surfaceKey, agentPos(agent, now).x, agentWalkSpeed(state, agent));
}

/** An agent's own surface: the open screen title first, else its sidebar link. */
export function findOwnSurface(state: Pick<BrainState, 'surfaces'>, id: AgentId): Surface | null {
  const owned = state.surfaces.filter((s) => s.kind === 'text' && s.owner === id);
  if (owned.length === 0) return null;
  const title = owned.find((s) => !s.key.startsWith('nav:'));
  return title ?? owned[0];
}

export type TargetChoice =
  | { kind: 'surface'; surface: Surface; path: PathStep[] }
  | { kind: 'exit'; path: PathStep[] };

/**
 * Choose a reachable destination: own surfaces ~30%, other text surfaces ~40%, floor ~20%, exit ~10% (no exit during
 * a meeting or a mood reaction). Categories without a reachable member drop out, so an unreachable target is always
 * replaced by a reachable one.
 */
export function chooseTarget(
  state: BrainState,
  agent: AgentState,
  rand: () => number,
  routes: Map<string, RouteNode> = computeRoutes(state, agent.surfaceKey, agent.x, agentWalkSpeed(state, agent)),
  excludeKey: string | null = null,
): TargetChoice {
  const floor = getFloor(state);
  const ok = (s: Surface): boolean => s.key !== excludeKey && routes.has(s.key);
  const own = state.surfaces.filter((s) => s.kind === 'text' && s.owner === agent.id && ok(s));
  const otherText = state.surfaces.filter((s) => s.kind === 'text' && s.owner !== agent.id && ok(s));
  const floorOk = ok(floor);
  const canExit = !state.meeting && agent.mood === 'neutral' && routes.has(floor.key);

  const wOwn = own.length > 0 ? 30 : 0;
  const wText = otherText.length > 0 ? 40 : 0;
  const wFloor = floorOk ? 20 : 0;
  const wExit = canExit ? 10 : 0;
  const total = wOwn + wText + wFloor + wExit;
  const pathTo = (s: Surface): PathStep[] => routeSteps(routes, s.key) ?? [];

  if (total <= 0) {
    const here = findSurface(state, agent.surfaceKey) ?? floor;
    return { kind: 'surface', surface: here, path: [] };
  }
  const roll = rand() * total;
  if (roll < wOwn) {
    const s = pickOne(own, rand);
    return { kind: 'surface', surface: s, path: pathTo(s) };
  }
  if (roll < wOwn + wText) {
    const s = pickOne(otherText, rand);
    return { kind: 'surface', surface: s, path: pathTo(s) };
  }
  if (roll < wOwn + wText + wFloor) return { kind: 'surface', surface: floor, path: pathTo(floor) };
  return { kind: 'exit', path: pathTo(floor) };
}

// ---------------------------------------------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------------------------------------------

/** Create the initial 2-D world state for all five routing agents. */
export function createBrain(opts: BrainOptions): BrainState {
  const worldWidth = Math.max(0, Math.round(opts.worldWidth));
  const worldHeight = Math.max(0, Math.round(opts.worldHeight));
  const spriteWidth = Math.max(1, Math.round(opts.spriteWidth));
  const surfaces = normalizeSurfaces(opts.surfaces, worldWidth, worldHeight);
  const floor = surfaces[0];
  const floorMax = surfaceMaxX(floor, spriteWidth);
  const floorY = surfaceTopY(floor, spriteWidth);
  const reducedMotion = Boolean(opts.reducedMotion);
  const rtl = Boolean(opts.rtl);

  const roamMap = {} as Record<AgentId, boolean>;
  for (const id of AGENT_IDS) {
    roamMap[id] = opts.roam?.[id] ?? true;
  }

  const staticPos = reducedMotion ? reducedMotionPositions(worldWidth, worldHeight, spriteWidth, rtl, roamMap) : null;
  const agents = {} as Record<AgentId, AgentState>;

  AGENT_IDS.forEach((id, i) => {
    const spreadX = floorMax > 0 ? Math.round(((i + 0.5) / AGENT_IDS.length) * floorMax) : 0;
    const x = staticPos ? staticPos.x[id] : clamp(spreadX, 0, floorMax);
    const y = staticPos ? staticPos.y : floorY;
    const initialHold = reducedMotion ? Infinity : Math.round(250 + i * 500 + opts.rand() * 450);

    agents[id] = {
      id,
      x,
      y,
      surfaceKey: FLOOR_KEY,
      surfaceRelX: relXOnSurface(floor, x, spriteWidth),
      move: null,
      facing: i % 2 === 0 ? 1 : -1,
      action: 'idle',
      actionUntil: opts.now + initialHold,
      jumpKind: 'normal',
      jumpSeq: 0,
      landJump: null,
      exitPhase: null,
      awaySide: null,
      path: [],
      travel: null,
      arrive: 'stroll',
      goalKey: null,
      mood: 'neutral',
      moodUntil: opts.now,
      emote: null,
      emoteUntil: opts.now,
      bubble: false,
      speedFactor: 0.7 + opts.rand() * 0.6,
      roam: roamMap[id],
      blinking: false,
      nextBlinkAt: reducedMotion ? Infinity : nextBlinkTime(opts.now, opts.rand),
      blinkEndAt: opts.now,
      pokeTimes: [],
      chasePartner: null,
      chaseRole: null,
    };
  });

  return {
    worldWidth,
    worldHeight,
    spriteWidth,
    surfaces,
    speed: opts.speed ?? 1,
    meetingsEnabled: opts.meetingsEnabled ?? true,
    reactionsEnabled: opts.reactionsEnabled ?? true,
    reducedMotion,
    rtl,
    userIdle: false,
    lastUserInputAt: opts.now,
    lastErrorAt: null,
    lastErrorAgent: null,
    nextMeetingAt: scheduleNextMeeting(opts.now, opts.rand),
    meeting: null,
    friends: {},
    friendCooldowns: {},
    agents,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Travel along a path (walk to take-off, hop/fall, pause, repeat)
// ---------------------------------------------------------------------------------------------------------------

function clearTravel(agent: AgentState): void {
  agent.path = [];
  agent.travel = null;
  agent.goalKey = null;
  agent.arrive = 'stroll';
}

function startJump(state: BrainState, agent: AgentState, kind: JumpKind, now: number): void {
  if (isAirborne(agent) || agent.surfaceKey === AWAY_KEY) return;
  stopAtCurrent(state, agent, now);
  clearTravel(agent);
  agent.action = 'jump';
  agent.jumpKind = kind;
  agent.jumpSeq += 1;
  agent.landJump = null;
  agent.exitPhase = null;
  agent.awaySide = null;
  agent.chasePartner = null;
  agent.chaseRole = null;
  const dur = kind === 'double' ? 1050 : kind === 'stomp' ? 700 : kind === 'hop' ? 480 : 760;
  agent.actionUntil = now + dur;
}

/** Free fall from the current position onto the highest reachable surface below (the floor otherwise). */
function startFallBelow(state: BrainState, agent: AgentState, now: number): void {
  const sw = state.spriteWidth;
  const floor = getFloor(state);
  const cur = agentPos(agent, now);
  const x = clamp(cur.x, 0, maxFloorX(state));
  clearTravel(agent);
  agent.landJump = null;
  agent.chasePartner = null;
  agent.chaseRole = null;
  agent.exitPhase = null;
  agent.awaySide = null;

  const landing = findLandingBelow(state, x, cur.y + sw, agentWalkSpeed(state, agent)) ?? {
    surface: floor,
    landX: x,
  };
  const toY = surfaceTopY(landing.surface, sw);
  const mv = fallMove(cur.x, cur.y, landing.landX, toY, now, sw);
  agent.surfaceKey = landing.surface.key;
  agent.surfaceRelX = relXOnSurface(landing.surface, landing.landX, sw);
  if (!mv) {
    agent.x = landing.landX;
    agent.y = toY;
    agent.move = null;
    agent.action = 'idle';
    agent.actionUntil = now + 400;
    return;
  }
  agent.x = cur.x;
  agent.y = cur.y;
  agent.move = mv;
  agent.action = 'fall';
  agent.actionUntil = now + mv.durationMs;
}

function startTravel(
  state: BrainState,
  agent: AgentState,
  path: readonly PathStep[],
  arrive: Arrive,
  goalKey: string | null,
  now: number,
  rand: () => number,
  landJump: JumpKind | null = null,
): void {
  stopAtCurrent(state, agent, now);
  agent.chasePartner = null;
  agent.chaseRole = null;
  agent.exitPhase = null;
  agent.awaySide = null;
  agent.bubble = false;
  agent.path = [...path];
  agent.arrive = arrive;
  agent.goalKey = goalKey;
  agent.landJump = landJump;
  agent.travel = 'pause';
  if (agent.path.length === 0) {
    finishTravel(state, agent, now, rand);
    return;
  }
  beginStep(state, agent, now);
}

function abortTravel(state: BrainState, agent: AgentState, now: number): void {
  clearTravel(agent);
  agent.landJump = null;
  agent.action = isMeetingParticipant(state, agent.id) ? 'meeting' : 'idle';
  agent.actionUntil = now + 200;
}

/** Walk along the current surface to the next step's take-off point (or take off at once when already there). */
function beginStep(state: BrainState, agent: AgentState, now: number): void {
  const step = agent.path[0];
  if (!step || step.from !== agent.surfaceKey || !findSurface(state, step.from)) {
    abortTravel(state, agent, now);
    return;
  }
  const dx = step.takeoffX - agent.x;
  if (Math.abs(dx) > 0.5) {
    const speed = agentWalkSpeed(state, agent) * (agent.arrive === 'meeting' ? MEETING_GATHER_MULTIPLIER : 1);
    const mv = walkMove(agent.x, agent.y, step.takeoffX, speed, now);
    if (mv) {
      agent.move = mv;
      agent.facing = dx < 0 ? -1 : 1;
      agent.travel = 'walk';
      agent.action = agent.arrive === 'meeting' ? 'meeting' : 'walk';
      agent.actionUntil = now + mv.durationMs;
      return;
    }
    agent.x = step.takeoffX;
  }
  beginAir(state, agent, now);
}

/** Take off: a projectile hop or a free fall onto the step's target surface. */
function beginAir(state: BrainState, agent: AgentState, now: number): void {
  const step = agent.path[0];
  const to = step ? findSurface(state, step.to) : undefined;
  if (!step || !to) {
    startFallBelow(state, agent, now);
    return;
  }
  const sw = state.spriteWidth;
  const toY = surfaceTopY(to, sw);
  const fromX = agent.x;
  const fromY = agent.y;
  const mv =
    (step.kind === 'fall' ? fallMove(fromX, fromY, step.landX, toY, now, sw) : null) ??
    hopMove(fromX, fromY, step.landX, toY, now, sw);

  agent.move = mv;
  agent.surfaceKey = to.key;
  agent.surfaceRelX = relXOnSurface(to, step.landX, sw);
  if (step.landX < fromX - 0.5) agent.facing = -1;
  else if (step.landX > fromX + 0.5) agent.facing = 1;
  if (mv.easing === 'hop') {
    agent.jumpSeq += 1;
    agent.jumpKind = 'leap';
  }
  agent.travel = 'air';
  agent.action = agent.arrive === 'meeting' ? 'meeting' : mv.easing === 'hop' ? 'hop' : 'fall';
  agent.actionUntil = now + mv.durationMs;
}

function advanceTravel(state: BrainState, agent: AgentState, now: number, rand: () => number): void {
  if (agent.travel === 'walk') {
    beginAir(state, agent, now);
    return;
  }
  if (agent.travel === 'air') {
    agent.move = null;
    agent.path.shift();
    if (agent.path.length > 0) {
      agent.travel = 'pause';
      agent.action = agent.arrive === 'meeting' ? 'meeting' : 'idle';
      agent.actionUntil = now + Math.round(range(rand, PATH_PAUSE_MIN_MS, PATH_PAUSE_MAX_MS));
      return;
    }
    finishTravel(state, agent, now, rand);
    return;
  }
  beginStep(state, agent, now);
}

function finishTravel(state: BrainState, agent: AgentState, now: number, rand: () => number): void {
  const arrive = agent.arrive;
  const landJump = agent.landJump;
  clearTravel(agent);
  agent.landJump = null;
  if (landJump) {
    startJump(state, agent, landJump, now);
    return;
  }
  if (arrive === 'exit') {
    startExit(state, agent, now, rand);
    return;
  }
  if (arrive === 'meeting') {
    agent.action = 'meeting';
    agent.actionUntil = now;
    return;
  }
  if (arrive === 'rest') {
    agent.action = 'idle';
    agent.actionUntil = now + Math.round(range(rand, 1_500, 3_000));
    return;
  }
  pickNextAction(state, agent, now, rand, true);
}

// ---------------------------------------------------------------------------------------------------------------
// Exits (walk off a window edge along the floor, come back the same way)
// ---------------------------------------------------------------------------------------------------------------

function startExit(state: BrainState, agent: AgentState, now: number, rand: () => number): void {
  const floor = getFloor(state);
  const floorY = surfaceTopY(floor, state.spriteWidth);
  stopAtCurrent(state, agent, now);
  clearTravel(agent);
  const curX = agent.x;
  let side: 'left' | 'right';
  if (curX < state.worldWidth * 0.35) side = 'left';
  else if (curX > state.worldWidth * 0.65) side = 'right';
  else side = rand() < 0.5 ? 'left' : 'right';

  const offX = offscreenX(side, state.worldWidth, state.spriteWidth);
  const mv = walkMove(curX, floorY, offX, agentWalkSpeed(state, agent) * RUN_MULTIPLIER * 1.15, now);

  agent.y = floorY;
  agent.surfaceKey = AWAY_KEY;
  agent.surfaceRelX = 0;
  agent.action = 'exit';
  agent.exitPhase = 'leaving';
  agent.awaySide = side;
  agent.facing = side === 'left' ? -1 : 1;
  agent.landJump = null;
  agent.chasePartner = null;
  agent.chaseRole = null;
  agent.bubble = false;

  if (!mv) {
    enterAwayPhase(state, agent, now, rand);
    return;
  }
  agent.move = mv;
  agent.actionUntil = now + mv.durationMs;
}

function enterAwayPhase(state: BrainState, agent: AgentState, now: number, rand: () => number): void {
  const floor = getFloor(state);
  const enterSide: 'left' | 'right' = rand() < 0.5 ? 'left' : 'right';
  agent.x = offscreenX(enterSide, state.worldWidth, state.spriteWidth);
  agent.y = surfaceTopY(floor, state.spriteWidth);
  agent.move = null;
  agent.surfaceKey = AWAY_KEY;
  agent.action = 'exit';
  agent.exitPhase = 'away';
  agent.awaySide = enterSide;
  agent.facing = enterSide === 'left' ? 1 : -1;
  agent.actionUntil = now + Math.round(range(rand, EXIT_MIN_AWAY_MS, EXIT_MAX_AWAY_MS));
}

/** Walk back in from the window edge along the floor. */
function reenterFromAway(state: BrainState, agent: AgentState, now: number, rand: () => number): void {
  const side: 'left' | 'right' = agent.awaySide ?? (rand() < 0.5 ? 'left' : 'right');
  const floor = getFloor(state);
  const sw = state.spriteWidth;
  const startX = offscreenX(side, state.worldWidth, sw);
  const floorY = surfaceTopY(floor, sw);
  const minX = surfaceMinX(floor);
  const maxX = surfaceMaxX(floor, sw);
  const inset = Math.min(200, Math.max(40, (maxX - minX) * 0.35));
  const toX =
    side === 'left'
      ? Math.round(clamp(range(rand, minX + 16, minX + inset), minX, maxX))
      : Math.round(clamp(range(rand, maxX - inset, maxX - 16), minX, maxX));
  const mv = walkMove(startX, floorY, toX, agentWalkSpeed(state, agent) * 1.15, now);

  clearTravel(agent);
  agent.exitPhase = null;
  agent.awaySide = null;
  agent.x = startX;
  agent.y = floorY;
  agent.surfaceKey = FLOOR_KEY;
  agent.surfaceRelX = relXOnSurface(floor, toX, sw);
  agent.facing = side === 'left' ? 1 : -1;
  agent.action = 'walk';
  agent.move = mv;
  agent.actionUntil = now + (mv?.durationMs ?? 400);
}

// ---------------------------------------------------------------------------------------------------------------
// On-surface behavior
// ---------------------------------------------------------------------------------------------------------------

function startChasePair(
  state: BrainState,
  runner: AgentState,
  chaser: AgentState,
  surface: Surface,
  now: number,
  rand: () => number,
): void {
  const minX = surfaceMinX(surface);
  const maxX = surfaceMaxX(surface, state.spriteWidth);
  const y = surfaceTopY(surface, state.spriteWidth);
  const curR = clamp(agentPos(runner, now).x, minX, maxX);
  const curC = clamp(agentPos(chaser, now).x, minX, maxX);

  const dir: 1 | -1 = maxX - curR >= curR - minX ? 1 : -1;
  const runSpeed = agentWalkSpeed(state, runner) * RUN_MULTIPLIER;
  const chaseSpeed = agentWalkSpeed(state, chaser) * RUN_MULTIPLIER;
  const runTo = Math.round(clamp(curR + dir * range(rand, 100, 240), minX, maxX));
  const chaseTo = Math.round(
    clamp(runTo - dir * Math.min(state.spriteWidth * 1.05, Math.abs(runTo - curC)), minX, maxX),
  );

  const rMove = walkMove(curR, y, runTo, runSpeed, now);
  const cMove = walkMove(curC, y, chaseTo, chaseSpeed, now);
  if (!rMove && !cMove) {
    runner.action = 'idle';
    runner.actionUntil = now + 2_000;
    return;
  }

  const endAt = now + Math.max(rMove?.durationMs ?? 0, cMove?.durationMs ?? 0, 1_000);
  for (const [a, mv, to, partner, role] of [
    [runner, rMove, runTo, chaser.id, 'runner'],
    [chaser, cMove, chaseTo, runner.id, 'chaser'],
  ] as const) {
    a.x = a === runner ? curR : curC;
    a.y = y;
    a.move = mv;
    a.surfaceRelX = relXOnSurface(surface, to, state.spriteWidth);
    a.facing = to < a.x ? -1 : 1;
    a.action = 'chase';
    a.actionUntil = endAt;
    a.chasePartner = partner;
    a.chaseRole = role;
    a.bubble = false;
  }
}

function walkOrRunOnSurface(
  state: BrainState,
  agent: AgentState,
  surface: Surface,
  isRun: boolean,
  now: number,
  rand: () => number,
): boolean {
  const minX = surfaceMinX(surface);
  const maxX = surfaceMaxX(surface, state.spriteWidth);
  const y = surfaceTopY(surface, state.spriteWidth);
  if (maxX - minX < 8) return false;

  const curX = clamp(agent.x, minX, maxX);
  const durSec = isRun ? range(rand, 2.0, 4.0) : range(rand, 3.0, 6.0);
  const speed = agentWalkSpeed(state, agent) * (isRun ? RUN_MULTIPLIER : 1);

  let dir: 1 | -1;
  if (curX <= minX + state.spriteWidth * 0.4) dir = 1;
  else if (curX >= maxX - state.spriteWidth * 0.4) dir = -1;
  else dir = rand() < 0.5 ? 1 : -1;

  const toX = Math.round(clamp(curX + dir * speed * durSec, minX, maxX));
  const mv = walkMove(curX, y, toX, speed, now);
  if (!mv) return false;

  agent.x = curX;
  agent.y = y;
  agent.surfaceKey = surface.key;
  agent.surfaceRelX = relXOnSurface(surface, toX, state.spriteWidth);
  agent.action = isRun ? 'run' : 'walk';
  agent.facing = dir;
  agent.move = mv;
  agent.actionUntil = now + mv.durationMs;

  // A calm friend on the same surface may chase a running agent along its path.
  if (isRun) {
    const friendId = state.friends[agent.id];
    if (friendId && rand() < 0.6) {
      const friend = state.agents[friendId];
      if (friend && friend.surfaceKey === surface.key && isCalmForChase(friend)) {
        const curF = clamp(agentPos(friend, now).x, minX, maxX);
        const chaseTo = Math.round(clamp(toX - dir * state.spriteWidth, minX, maxX));
        const fMove = walkMove(curF, y, chaseTo, agentWalkSpeed(state, friend) * RUN_MULTIPLIER, now);
        if (fMove) {
          const endAt = now + Math.max(mv.durationMs, fMove.durationMs);
          agent.action = 'chase';
          agent.actionUntil = endAt;
          agent.chasePartner = friend.id;
          agent.chaseRole = 'runner';

          friend.x = curF;
          friend.y = y;
          friend.move = fMove;
          friend.surfaceRelX = relXOnSurface(surface, chaseTo, state.spriteWidth);
          friend.facing = chaseTo < curF ? -1 : 1;
          friend.action = 'chase';
          friend.actionUntil = endAt;
          friend.chasePartner = agent.id;
          friend.chaseRole = 'chaser';
        }
      }
    }
  }
  return true;
}

function pickNextAction(
  state: BrainState,
  agent: AgentState,
  now: number,
  rand: () => number,
  justLanded = false,
): void {
  stopAtCurrent(state, agent, now);
  clearTravel(agent);
  agent.landJump = null;
  agent.chasePartner = null;
  agent.chaseRole = null;
  agent.bubble = false;
  agent.exitPhase = null;
  agent.awaySide = null;

  if (state.reducedMotion || !agent.roam) {
    agent.action = 'idle';
    agent.actionUntil = Infinity;
    return;
  }

  const cur = findSurface(state, agent.surfaceKey);
  if (!cur) {
    startFallBelow(state, agent, now);
    return;
  }

  // Just landed after a trip: stroll on the new perch so agents visibly walk on top of the text.
  if (justLanded) {
    const r = rand();
    if (r < 0.65 && walkOrRunOnSurface(state, agent, cur, false, now, rand)) return;
    if (r < 0.85) {
      agent.action = 'idle';
      if (rand() < 0.5) agent.facing = agent.facing === 1 ? -1 : 1;
      agent.actionUntil = now + Math.round(range(rand, 2_000, 4_000));
      return;
    }
    startJump(state, agent, 'normal', now);
    return;
  }

  // ~62%: plan a trip to a reachable destination; otherwise act locally on the current surface.
  if (rand() * 100 < 62) {
    const target = chooseTarget(state, agent, rand, routesFor(state, agent, now));
    if (target.kind === 'exit') {
      if (target.path.length === 0) startExit(state, agent, now, rand);
      else startTravel(state, agent, target.path, 'exit', FLOOR_KEY, now, rand);
      return;
    }
    if (target.surface.key !== cur.key && target.path.length > 0) {
      startTravel(state, agent, target.path, 'stroll', target.surface.key, now, rand);
      // A calm friend on the same surface may chase the runner along its multi-hop path.
      const friendId = state.friends[agent.id];
      if (friendId && target.path.length <= 5 && rand() < 0.5) {
        const friend = state.agents[friendId];
        if (friend && friend.surfaceKey === cur.key && isCalmForChase(friend)) {
          startTravel(state, friend, target.path, 'stroll', target.surface.key, now, rand);
          friend.move = null;
          friend.travel = 'pause';
          friend.action = 'idle';
          friend.actionUntil = now + 220;
        }
      }
      return;
    }
    if (walkOrRunOnSurface(state, agent, cur, rand() < 0.3, now, rand)) return;
  }

  const localRoll = rand() * 100;
  if (localRoll < 30) {
    if (walkOrRunOnSurface(state, agent, cur, false, now, rand)) return;
  } else if (localRoll < 42) {
    if (walkOrRunOnSurface(state, agent, cur, true, now, rand)) return;
  } else if (localRoll < 50) {
    startJump(state, agent, 'normal', now);
    return;
  } else if (localRoll < 57) {
    const dur = Math.round(range(rand, 4_000, 6_500));
    agent.action = 'sit';
    agent.actionUntil = now + dur;
    if (agent.mood === 'neutral') {
      agent.mood = 'sleepy';
      agent.moodUntil = now + dur;
      agent.emote = 'zzz';
      agent.emoteUntil = now + dur;
    }
    return;
  } else if (localRoll < 63 && cur.kind !== 'floor') {
    const sides: readonly ('left' | 'right')[] = rand() < 0.5 ? ['left', 'right'] : ['right', 'left'];
    for (const side of sides) {
      const edge = fallEdge(state, cur, side, agentWalkSpeed(state, agent));
      if (edge) {
        startTravel(state, agent, [edge], 'stroll', edge.to, now, rand);
        return;
      }
    }
  } else if (localRoll < 70 && cur.x1 - cur.x0 > state.spriteWidth * 2.5) {
    const candidates = AGENT_IDS.map((id) => state.agents[id]).filter(
      (other) => other.id !== agent.id && other.surfaceKey === cur.key && isCalmForChase(other),
    );
    if (candidates.length > 0) {
      startChasePair(state, agent, pickOne(candidates, rand), cur, now, rand);
      return;
    }
  }

  agent.action = 'idle';
  if (rand() < 0.5) agent.facing = agent.facing === 1 ? -1 : 1;
  agent.actionUntil = now + Math.round(range(rand, 3_000, 5_200));
}

function finishChase(state: BrainState, agent: AgentState, now: number, rand: () => number): void {
  const partner = agent.chasePartner ? state.agents[agent.chasePartner] : null;
  const pair = partner && partner.chasePartner === agent.id ? [agent, partner] : [agent];
  for (const a of pair) {
    stopAtCurrent(state, a, now);
    a.action = 'idle';
    a.actionUntil = now + Math.round(range(rand, 2_200, 3_800));
    a.mood = 'happy';
    a.moodUntil = now + 5_000;
    a.emote = 'sparkle';
    a.emoteUntil = now + 3_000;
    a.chasePartner = null;
    a.chaseRole = null;
  }
  if (pair.length === 2) {
    const [a, b] = pair;
    a.facing = b.x >= a.x ? 1 : -1;
    b.facing = a.x >= b.x ? 1 : -1;
  }
}

function checkFriendships(state: BrainState, now: number): void {
  if (state.reducedMotion || state.meeting || state.userIdle) return;
  const calm = AGENT_IDS.map((id) => state.agents[id]).filter(isGroundedCalm);
  const greeted = new Set<AgentId>();

  for (let i = 0; i < calm.length; i++) {
    const a = calm[i];
    if (greeted.has(a.id)) continue;
    const posA = agentPos(a, now);

    for (let j = i + 1; j < calm.length; j++) {
      const b = calm[j];
      if (greeted.has(b.id) || a.surfaceKey !== b.surfaceKey) continue;
      const key = pairKey(a.id, b.id);
      if (now - (state.friendCooldowns[key] ?? -Infinity) < FRIEND_COOLDOWN_MS) continue;

      const posB = agentPos(b, now);
      if (Math.abs(posA.x - posB.x) < state.spriteWidth) {
        state.friendCooldowns[key] = now;
        state.friends[a.id] = b.id;
        state.friends[b.id] = a.id;
        stopAtCurrent(state, a, now);
        stopAtCurrent(state, b, now);
        a.facing = posB.x >= posA.x ? 1 : -1;
        b.facing = posA.x >= posB.x ? 1 : -1;
        for (const g of [a, b]) {
          g.action = 'idle';
          g.actionUntil = now + FRIEND_HEART_MS;
          g.mood = 'happy';
          g.moodUntil = Math.max(g.moodUntil, now + 3_500);
          g.emote = 'heart';
          g.emoteUntil = now + FRIEND_HEART_MS;
          g.bubble = false;
        }
        greeted.add(a.id);
        greeted.add(b.id);
        break;
      }
    }
  }
}

/** Send an agent to `targetKey` along the cheapest route; an unreachable target is replaced by a reachable one. */
export function planTravelTo(
  state: BrainState,
  id: AgentId,
  targetKey: string,
  now: number,
  rand: () => number,
): BrainState {
  const next = cloneState(state);
  const a = next.agents[id];
  if (next.reducedMotion || !a.roam || isAirborne(a) || a.surfaceKey === AWAY_KEY) return next;
  stopAtCurrent(next, a, now);
  const routes = routesFor(next, a, now);
  const path = routeSteps(routes, targetKey);
  if (path && path.length > 0) {
    startTravel(next, a, path, 'stroll', targetKey, now, rand);
    return next;
  }
  if (path) return next; // already there

  const alt = chooseTarget(next, a, rand, routes, targetKey);
  if (alt.kind === 'exit') {
    if (alt.path.length === 0) startExit(next, a, now, rand);
    else startTravel(next, a, alt.path, 'exit', FLOOR_KEY, now, rand);
  } else if (alt.path.length > 0) {
    startTravel(next, a, alt.path, 'stroll', alt.surface.key, now, rand);
  } else {
    const cur = findSurface(next, a.surfaceKey);
    if (cur) walkOrRunOnSurface(next, a, cur, false, now, rand);
  }
  return next;
}

/** Walk off the `side` end of the current surface and fall onto whatever surface is below. */
export function walkOffEnd(
  state: BrainState,
  id: AgentId,
  side: 'left' | 'right',
  now: number,
  rand: () => number,
): BrainState {
  const next = cloneState(state);
  const a = next.agents[id];
  if (next.reducedMotion || !a.roam || isAirborne(a)) return next;
  stopAtCurrent(next, a, now);
  const cur = findSurface(next, a.surfaceKey);
  if (!cur) return next;
  const edge = fallEdge(next, cur, side, agentWalkSpeed(next, a));
  if (edge) startTravel(next, a, [edge], 'rest', edge.to, now, rand);
  return next;
}

// ---------------------------------------------------------------------------------------------------------------
// Meetings (everyone drops to the floor, walks to a spot, takes turns with speech bubbles)
// ---------------------------------------------------------------------------------------------------------------

function assignMeetingSpeaker(state: BrainState, now: number, rand: () => number): void {
  const m = state.meeting;
  if (!m || m.participants.length === 0) return;
  const speakerId = m.participants[m.speakerIndex % m.participants.length];
  const emote = pickOne(MEETING_EMOTES, rand);
  const turnEnd = Math.min(now + MEETING_TURN_MS, m.endAt);
  for (const id of m.participants) {
    const a = state.agents[id];
    if (id === speakerId) {
      a.emote = emote;
      a.emoteUntil = turnEnd;
      a.bubble = true;
    } else if (a.bubble) {
      a.emote = null;
      a.emoteUntil = now;
      a.bubble = false;
    }
  }
  m.speakerIndex = (m.speakerIndex + 1) % m.participants.length;
  m.nextTurnAt = turnEnd;
}

function sendToFloor(state: BrainState, agent: AgentState, now: number, rand: () => number): void {
  if (!findSurface(state, agent.surfaceKey)) {
    startFallBelow(state, agent, now);
    agent.action = 'meeting';
    return;
  }
  stopAtCurrent(state, agent, now);
  const path = routeSteps(routesFor(state, agent, now), FLOOR_KEY);
  const steps: PathStep[] =
    path && path.length > 0
      ? path
      : [{ kind: 'fall', from: agent.surfaceKey, to: FLOOR_KEY, takeoffX: agent.x, landX: agent.x }];
  startTravel(state, agent, steps, 'meeting', FLOOR_KEY, now, rand);
}

/** Gather all roaming agents onto the floor at the bottom, talk with emote bubbles for 10–15 s, then disperse. */
export function startMeeting(state: BrainState, now: number, rand: () => number): BrainState {
  const next = cloneState(state);
  const participants = AGENT_IDS.filter((id) => next.agents[id].roam);
  if (participants.length === 0) return next;
  next.userIdle = false;
  const talkDurMs = Math.round(range(rand, MEETING_MIN_TALK_MS, MEETING_MAX_TALK_MS));

  if (next.reducedMotion) {
    const slots: Partial<Record<AgentId, number>> = {};
    let sum = 0;
    for (const id of participants) {
      slots[id] = next.agents[id].x;
      sum += next.agents[id].x;
      next.agents[id].move = null;
      next.agents[id].action = 'idle';
    }
    next.meeting = {
      phase: 'talk',
      centerX: sum / participants.length,
      startedAt: now,
      talkStartAt: now,
      endAt: now + talkDurMs,
      talkDurMs,
      participants,
      slots,
      speakerIndex: 0,
      nextTurnAt: now,
    };
    assignMeetingSpeaker(next, now, rand);
    return next;
  }

  const sw = next.spriteWidth;
  const floor = getFloor(next);
  const limit = surfaceMaxX(floor, sw);
  const floorY = surfaceTopY(floor, sw);
  const ordered = [...participants].sort((a, b) => agentPos(next.agents[a], now).x - agentPos(next.agents[b], now).x);
  const n = ordered.length;
  const step = n <= 1 ? 0 : Math.min(sw * 1.15, (limit * 0.85) / (n - 1));
  const half = ((n - 1) / 2) * step;
  const lo = Math.min(limit / 2, Math.max(half, limit * 0.2));
  const hi = Math.max(limit / 2, Math.min(limit - half, limit * 0.8));
  const centerX = Math.round(lo + rand() * Math.max(0, hi - lo));

  const slots: Partial<Record<AgentId, number>> = {};
  ordered.forEach((id, i) => {
    slots[id] = Math.round(clamp(centerX + (i - (n - 1) / 2) * step, 0, limit));
    const a = next.agents[id];
    a.chasePartner = null;
    a.chaseRole = null;
    a.bubble = false;
    a.emote = null;
    a.emoteUntil = now;
    a.landJump = null;
    if (isAirborne(a)) {
      // Let the current hop/fall finish; then the gather logic takes it down to the floor.
      a.path = a.path.slice(0, 1);
      a.arrive = 'meeting';
      a.goalKey = FLOOR_KEY;
      a.action = 'meeting';
    } else if (a.surfaceKey === AWAY_KEY) {
      const cur = agentPos(a, now);
      a.x = cur.x;
      a.y = floorY;
      a.move = null;
      a.surfaceKey = FLOOR_KEY;
      a.exitPhase = null;
      a.awaySide = null;
      clearTravel(a);
      a.action = 'meeting';
      a.actionUntil = now;
    } else {
      stopAtCurrent(next, a, now);
      clearTravel(a);
      a.action = 'meeting';
      a.actionUntil = now;
    }
  });

  next.meeting = {
    phase: 'gather',
    centerX,
    startedAt: now,
    talkStartAt: Infinity,
    endAt: Infinity,
    talkDurMs,
    participants: ordered,
    slots,
    speakerIndex: 0,
    nextTurnAt: Infinity,
  };
  advanceMeeting(next, now, rand);
  return next;
}

function faceCenter(a: AgentState, centerX: number, i: number): void {
  a.facing = a.x < centerX ? 1 : a.x > centerX ? -1 : i % 2 === 0 ? 1 : -1;
}

function advanceMeeting(state: BrainState, now: number, rand: () => number): void {
  const m = state.meeting;
  if (!m) return;
  const sw = state.spriteWidth;
  const floor = getFloor(state);
  const limit = surfaceMaxX(floor, sw);
  const floorY = surfaceTopY(floor, sw);

  if (m.phase === 'gather') {
    const timedOut = now - m.startedAt >= MEETING_GATHER_TIMEOUT_MS;
    let allArrived = true;
    m.participants.forEach((id, i) => {
      const a = state.agents[id];
      const slotX = clamp(m.slots[id] ?? a.x, 0, limit);
      if (timedOut) {
        a.x = slotX;
        a.y = floorY;
        a.surfaceKey = FLOOR_KEY;
        a.surfaceRelX = relXOnSurface(floor, slotX, sw);
        a.move = null;
        clearTravel(a);
        a.action = 'meeting';
        return;
      }
      if (a.travel && now >= a.actionUntil) advanceTravel(state, a, now, rand);
      if (a.travel || a.move) {
        allArrived = false;
        return;
      }
      if (a.surfaceKey !== FLOOR_KEY) {
        allArrived = false;
        sendToFloor(state, a, now, rand);
        return;
      }
      if (Math.abs(a.x - slotX) > 0.5) {
        allArrived = false;
        const mv = walkMove(a.x, floorY, slotX, agentWalkSpeed(state, a) * MEETING_GATHER_MULTIPLIER, now);
        a.y = floorY;
        a.action = 'meeting';
        if (mv) {
          a.move = mv;
          a.facing = slotX < a.x ? -1 : 1;
          a.actionUntil = now + mv.durationMs;
        } else {
          a.x = slotX;
          a.actionUntil = now;
        }
        return;
      }
      a.x = slotX;
      a.y = floorY;
      a.action = 'meeting';
      a.actionUntil = Infinity;
      faceCenter(a, m.centerX, i);
    });

    if (allArrived || timedOut) {
      m.phase = 'talk';
      m.talkStartAt = now;
      m.endAt = now + m.talkDurMs;
      m.participants.forEach((id, i) => {
        const a = state.agents[id];
        a.actionUntil = Infinity;
        faceCenter(a, m.centerX, i);
      });
      assignMeetingSpeaker(state, now, rand);
    }
    return;
  }

  if (now >= m.endAt) {
    const participants = [...m.participants];
    state.meeting = null;
    state.nextMeetingAt = scheduleNextMeeting(now, rand);
    for (const id of participants) {
      const a = state.agents[id];
      a.bubble = false;
      if (a.emoteUntil <= now) a.emote = null;
      if (state.reducedMotion) {
        a.action = 'idle';
        a.actionUntil = Infinity;
      } else {
        pickNextAction(state, a, now, rand, false);
      }
    }
    return;
  }
  if (now >= m.nextTurnAt) assignMeetingSpeaker(state, now, rand);
}

// ---------------------------------------------------------------------------------------------------------------
// Step
// ---------------------------------------------------------------------------------------------------------------

function applyUserIdleInternal(state: BrainState, now: number): void {
  const floor = getFloor(state);
  const sw = state.spriteWidth;
  const floorY = surfaceTopY(floor, sw);
  state.userIdle = true;
  state.meeting = null;

  for (const id of AGENT_IDS) {
    const a = state.agents[id];
    if (!state.reducedMotion) {
      if (a.surfaceKey === AWAY_KEY) {
        a.x = Math.round(clamp(a.x, 0, surfaceMaxX(floor, sw)));
        a.y = floorY;
        a.surfaceKey = FLOOR_KEY;
        a.surfaceRelX = relXOnSurface(floor, a.x, sw);
        a.move = null;
      } else {
        stopAtCurrent(state, a, now);
      }
      a.action = 'sit';
    } else {
      a.move = null;
      a.action = 'idle';
    }
    clearTravel(a);
    a.actionUntil = Infinity;
    a.exitPhase = null;
    a.awaySide = null;
    a.landJump = null;
    a.chasePartner = null;
    a.chaseRole = null;
    a.mood = 'sleepy';
    a.moodUntil = Infinity;
    a.emote = 'zzz';
    a.emoteUntil = Infinity;
    a.bubble = false;
    a.blinking = false;
  }
}

/** Advance expirations, moves, travel, exits, meetings, friendships, blinks and actions to `now`. */
export function step(state: BrainState, now: number, rand: () => number): BrainState {
  const next = cloneState(state);

  if (next.reactionsEnabled && !next.userIdle && now - next.lastUserInputAt >= USER_IDLE_MS) {
    applyUserIdleInternal(next, now);
    return next;
  }

  for (const id of AGENT_IDS) {
    const a = next.agents[id];

    if (!next.userIdle && a.mood !== 'neutral' && now >= a.moodUntil) a.mood = 'neutral';
    if (!next.userIdle && a.emote !== null && now >= a.emoteUntil) {
      a.emote = null;
      a.bubble = false;
    }

    if (a.move && now >= a.move.startMs + a.move.durationMs) {
      a.x = a.move.toX;
      a.y = a.move.toY;
      a.move = null;
      const s = findSurface(next, a.surfaceKey);
      if (s) {
        // A walk to a fall take-off may end half over the edge; everything else rests on the surface.
        if (a.travel !== 'walk') a.x = clamp(a.x, surfaceMinX(s), surfaceMaxX(s, next.spriteWidth));
        a.y = surfaceTopY(s, next.spriteWidth);
        a.surfaceRelX = relXOnSurface(s, a.x, next.spriteWidth);
      }
    }

    if (!a.roam && a.action === 'jump' && now >= a.actionUntil) {
      a.action = 'idle';
      a.actionUntil = Infinity;
    }

    if (next.reducedMotion || a.mood !== 'neutral' || !a.roam || a.surfaceKey === AWAY_KEY) {
      a.blinking = false;
    } else if (a.blinking) {
      if (now >= a.blinkEndAt) {
        a.blinking = false;
        a.nextBlinkAt = nextBlinkTime(now, rand);
      }
    } else if (now >= a.nextBlinkAt) {
      a.blinking = true;
      a.blinkEndAt = now + BLINK_DURATION_MS;
    }
  }

  if (next.userIdle) return next;

  if (next.meeting) {
    advanceMeeting(next, now, rand);
    return next;
  }

  if (!next.reducedMotion && next.meetingsEnabled && now >= next.nextMeetingAt) {
    if (AGENT_IDS.filter((id) => next.agents[id].roam).length >= 2) return startMeeting(next, now, rand);
    next.nextMeetingAt = scheduleNextMeeting(now, rand);
  }

  if (next.reducedMotion) return next;

  checkFriendships(next, now);

  for (const id of AGENT_IDS) {
    const a = next.agents[id];
    if (!a.roam || now < a.actionUntil) continue;
    if (a.travel) {
      advanceTravel(next, a, now, rand);
    } else if (a.action === 'exit') {
      if (a.exitPhase === 'leaving') enterAwayPhase(next, a, now, rand);
      else reenterFromAway(next, a, now, rand);
    } else if (a.action === 'chase') {
      finishChase(next, a, now, rand);
    } else if (a.action === 'hop' || a.action === 'fall') {
      if (a.landJump) startJump(next, a, a.landJump, now);
      else pickNextAction(next, a, now, rand, true);
    } else {
      pickNextAction(next, a, now, rand, false);
    }
  }

  return next;
}

// ---------------------------------------------------------------------------------------------------------------
// Reactions
// ---------------------------------------------------------------------------------------------------------------

/** Climb to the agent's own surface (when reachable) and finish with `landJump`; otherwise react in place. */
function reactTowardOwn(
  state: BrainState,
  agent: AgentState,
  now: number,
  rand: () => number,
  landJump: JumpKind | null,
): void {
  if (state.reducedMotion || !agent.roam || state.meeting) return;
  if (isAirborne(agent)) {
    if (agent.travel && landJump) agent.landJump = landJump;
    return;
  }
  if (agent.surfaceKey === AWAY_KEY) {
    reenterFromAway(state, agent, now, rand);
    return;
  }
  const own = findOwnSurface(state, agent.id);
  if (own && agent.surfaceKey !== own.key) {
    const path = routeSteps(routesFor(state, agent, now), own.key);
    if (path && path.length > 0) {
      startTravel(state, agent, path, 'rest', own.key, now, rand, landJump);
      return;
    }
  }
  if (landJump) startJump(state, agent, landJump, now);
}

/** App error reaction: sad (or angry + stomp within 30 s); the agent climbs to its own surface when reachable. */
export function onError(
  state: BrainState,
  target: AgentId | null,
  now: number,
  rand: () => number,
): BrainState {
  const next = cloneState(state);
  const escalated = next.lastErrorAt !== null && now - next.lastErrorAt <= ERROR_ESCALATION_MS;
  const id: AgentId = target ?? (escalated && next.lastErrorAgent ? next.lastErrorAgent : pickRandomRoaming(next, rand));
  next.lastErrorAt = now;
  next.lastErrorAgent = id;
  next.userIdle = false;

  const a = next.agents[id];
  const dur = 7_000;
  a.blinking = false;
  a.bubble = false;
  a.mood = escalated ? 'angry' : 'sad';
  a.moodUntil = now + dur;
  a.emote = escalated ? 'anger' : 'sweat';
  a.emoteUntil = now + dur;

  const travelingToOwn = a.travel !== null && a.goalKey !== null && a.goalKey === findOwnSurface(next, id)?.key;
  if (travelingToOwn && !isAirborne(a)) {
    if (escalated) a.landJump = 'stomp';
  } else {
    reactTowardOwn(next, a, now, rand, escalated ? 'stomp' : null);
  }
  return next;
}

/** App success reaction: target excited (climbs to its own surface, double jump + sparkle), others happy. */
export function onSuccess(
  state: BrainState,
  target: AgentId | null,
  now: number,
  rand: () => number,
): BrainState {
  const next = cloneState(state);
  const id = target ?? pickRandomRoaming(next, rand);
  next.userIdle = false;
  for (const otherId of AGENT_IDS) {
    const a = next.agents[otherId];
    a.blinking = false;
    if (otherId === id) {
      a.mood = 'excited';
      a.moodUntil = now + 6_500;
      a.emote = 'sparkle';
      a.emoteUntil = now + 6_500;
      a.bubble = false;
      reactTowardOwn(next, a, now, rand, 'double');
    } else {
      a.mood = 'happy';
      a.moodUntil = now + 5_500;
    }
  }
  return next;
}

/** Navigating to a labeling module: its agent climbs to its own surface (screen title / sidebar link), excited. */
export function onNavigate(
  state: BrainState,
  moduleId: string,
  now: number,
  rand: () => number = () => 0.5,
): BrainState {
  if (!isAgentId(moduleId)) return state;
  const next = cloneState(state);
  const a = next.agents[moduleId];
  next.userIdle = false;
  a.mood = 'excited';
  a.moodUntil = now + 6_000;
  a.emote = 'sparkle';
  a.emoteUntil = now + 4_500;
  a.bubble = false;
  a.blinking = false;
  reactTowardOwn(next, a, now, rand, 'double');
  return next;
}

/** Direct pointer poke on an agent: happy + heart + hop; 4 pokes within 3 s -> angry + anger + stomp. */
export function onPoke(state: BrainState, id: AgentId, now: number): BrainState {
  const next = cloneState(state);
  next.lastUserInputAt = now;
  if (next.userIdle) {
    next.userIdle = false;
    for (const otherId of AGENT_IDS) {
      if (otherId === id) continue;
      const o = next.agents[otherId];
      o.mood = 'surprised';
      o.moodUntil = now + 1_800;
      o.emote = 'bang';
      o.emoteUntil = now + 1_800;
      o.action = 'idle';
      o.actionUntil = now + 2_200;
    }
  }

  const a = next.agents[id];
  const recent = a.pokeTimes.filter((t) => now - t <= POKE_WINDOW_MS);
  recent.push(now);
  a.pokeTimes = recent;
  a.blinking = false;
  a.bubble = false;

  const angry = recent.length >= POKE_ANGRY_COUNT;
  a.mood = angry ? 'angry' : 'happy';
  a.moodUntil = now + (angry ? 6_000 : 5_000);
  a.emote = angry ? 'anger' : 'heart';
  a.emoteUntil = now + (angry ? 6_000 : 2_500);
  if (!next.reducedMotion && !next.meeting) startJump(next, a, angry ? 'stomp' : 'hop', now);
  return next;
}

/** Force user-idle sleep state (all agents sit + zzz). */
export function onUserIdle(state: BrainState, now: number): BrainState {
  const next = cloneState(state);
  applyUserIdleInternal(next, now);
  return next;
}

/** First user input after idle wakes all agents (surprised + bang, then neutral). */
export function onUserActive(state: BrainState, now: number, rand: () => number): BrainState {
  if (!state.userIdle) return { ...state, lastUserInputAt: now };
  const next = cloneState(state);
  next.userIdle = false;
  next.lastUserInputAt = now;
  for (const id of AGENT_IDS) {
    const a = next.agents[id];
    a.mood = 'surprised';
    a.moodUntil = now + 1_800;
    a.emote = 'bang';
    a.emoteUntil = now + 1_800;
    a.bubble = false;
    a.blinking = false;
    a.action = 'idle';
    a.actionUntil = next.reducedMotion ? Infinity : now + 1_800 + Math.round(rand() * 1_200);
  }
  return next;
}

/** Explicitly set an agent's mood for `durationMs` (mood test buttons and debug hook). */
export function setMood(
  state: BrainState,
  id: AgentId,
  mood: Mood,
  durationMs: number,
  now: number,
): BrainState {
  const next = cloneState(state);
  const a = next.agents[id];
  next.userIdle = false;
  const until = mood === 'neutral' ? now : now + Math.max(0, durationMs);
  a.mood = mood;
  a.moodUntil = until;
  a.emote = MOOD_EMOTES[mood];
  a.emoteUntil = until;
  a.bubble = false;
  a.blinking = false;

  if (!next.reducedMotion && a.roam && !next.meeting && a.surfaceKey !== AWAY_KEY && !isAirborne(a)) {
    if (mood === 'excited') startJump(next, a, 'double', now);
    else if (mood === 'angry') startJump(next, a, 'stomp', now);
    else if (mood === 'happy') startJump(next, a, 'hop', now);
    else if (mood === 'sleepy') {
      stopAtCurrent(next, a, now);
      clearTravel(a);
      a.action = 'sit';
      a.actionUntil = until;
    }
  }
  return next;
}

// ---------------------------------------------------------------------------------------------------------------
// Surfaces, configuration and scheduling
// ---------------------------------------------------------------------------------------------------------------

/**
 * Update viewport dimensions and visible DOM surfaces (scroll, resize, hashchange, or pre-plan refresh).
 * - A grounded agent whose surface moved keeps its relative x on it and snaps (no transition) to the new y.
 * - An agent whose surface disappeared free-falls onto the surface below (the floor otherwise).
 * - An agent in the air toward a moved surface is retargeted from its current point on the parabola.
 * - Plans made on the old geometry are dropped and re-planned at the next decision.
 */
export function syncSurfaces(
  state: BrainState,
  rawSurfaces: readonly Surface[],
  worldWidth: number,
  worldHeight: number,
  spriteWidth: number,
  now: number,
  rtl: boolean = state.rtl,
): BrainState {
  const next = cloneState(state);
  const oldSurfaces = new Map(state.surfaces.map((s) => [s.key, s]));
  const oldSpriteWidth = state.spriteWidth;

  next.worldWidth = Math.max(0, Math.round(worldWidth));
  next.worldHeight = Math.max(0, Math.round(worldHeight));
  next.spriteWidth = Math.max(1, Math.round(spriteWidth));
  next.rtl = rtl;
  next.surfaces = normalizeSurfaces(rawSurfaces, next.worldWidth, next.worldHeight);

  const sw = next.spriteWidth;
  const newMap = new Map(next.surfaces.map((s) => [s.key, s]));
  const floor = newMap.get(FLOOR_KEY)!;

  if (next.reducedMotion) {
    const roamMap = {} as Record<AgentId, boolean>;
    for (const id of AGENT_IDS) roamMap[id] = next.agents[id].roam;
    const pos = reducedMotionPositions(next.worldWidth, next.worldHeight, sw, next.rtl, roamMap);
    for (const id of AGENT_IDS) {
      const a = next.agents[id];
      a.x = pos.x[id];
      a.y = pos.y;
      a.surfaceKey = FLOOR_KEY;
      a.surfaceRelX = relXOnSurface(floor, a.x, sw);
      a.move = null;
      clearTravel(a);
      a.action = 'idle';
    }
    return next;
  }

  const sameGeom = (o: Surface | undefined, s: Surface): boolean =>
    !!o && Math.abs(o.x0 - s.x0) < 1 && Math.abs(o.x1 - s.x1) < 1 && Math.abs(o.y - s.y) < 1;
  let changed = oldSpriteWidth !== sw || state.surfaces.length !== next.surfaces.length;
  if (!changed) {
    for (const s of next.surfaces) {
      if (!sameGeom(oldSurfaces.get(s.key), s)) {
        changed = true;
        break;
      }
    }
  }

  const floorY = surfaceTopY(floor, sw);
  const floorMax = surfaceMaxX(floor, sw);

  for (const id of AGENT_IDS) {
    const a = next.agents[id];

    if (a.action === 'exit' || a.surfaceKey === AWAY_KEY) {
      if (a.exitPhase === 'away' && a.awaySide) {
        a.x = offscreenX(a.awaySide, next.worldWidth, sw);
        a.y = floorY;
      } else if (a.move && a.awaySide) {
        const cur = agentPos(a, now);
        const destX = offscreenX(a.awaySide, next.worldWidth, sw);
        const rem = Math.max(120, a.move.startMs + a.move.durationMs - now);
        a.x = cur.x;
        a.y = floorY;
        a.move = {
          fromX: a.x,
          fromY: floorY,
          toX: destX,
          toY: floorY,
          startMs: now,
          durationMs: rem,
          easing: 'linear',
          apexY: floorY,
          tUpMs: 0,
          g: 0,
        };
      }
      continue;
    }

    const s = newMap.get(a.surfaceKey);
    if (!s) {
      startFallBelow(next, a, now);
      if (isMeetingParticipant(next, id)) a.action = 'meeting';
      continue;
    }
    if (!changed) continue;

    const oldS = oldSurfaces.get(a.surfaceKey);
    const geomChanged = oldSpriteWidth !== sw || !sameGeom(oldS, s);

    if (isAirborne(a)) {
      if (a.path.length > 1) a.path = a.path.slice(0, 1);
      if (geomChanged && a.move) {
        const cur = positionAt(a.move, now);
        const toX = xFromRelOnSurface(s, a.surfaceRelX, sw);
        const toY = surfaceTopY(s, sw);
        const fallCand = fallMove(cur.x, cur.y, toX, toY, now, sw);
        const canFall =
          fallCand !== null &&
          Math.abs(toX - cur.x) <= agentWalkSpeed(next, a) * (fallCand.durationMs / 1000) + 0.5;
        const mv = canFall ? fallCand : hopMove(cur.x, cur.y, toX, toY, now, sw);
        a.x = cur.x;
        a.y = cur.y;
        a.move = mv;
        a.actionUntil = now + mv.durationMs;
      }
      continue;
    }

    if (a.travel) {
      clearTravel(a);
      a.landJump = null;
      if (a.action !== 'meeting') a.action = 'idle';
      a.actionUntil = now + 260;
    }
    if (!geomChanged) continue;

    const curPos = agentPos(a, now);
    const rel = oldS ? relXOnSurface(oldS, curPos.x, oldSpriteWidth) : a.surfaceRelX;
    a.surfaceRelX = rel;
    a.x = clamp(xFromRelOnSurface(s, rel, sw), surfaceMinX(s), surfaceMaxX(s, sw));
    a.y = surfaceTopY(s, sw);
    a.move = null;
    if (a.action === 'walk' || a.action === 'run' || a.action === 'chase') {
      a.action = 'idle';
      a.actionUntil = now + 260;
      a.chasePartner = null;
      a.chaseRole = null;
    } else if (a.action === 'meeting') {
      a.actionUntil = now;
    }
  }

  if (next.meeting) {
    next.meeting.centerX = clamp(next.meeting.centerX, 0, floorMax);
    for (const id of next.meeting.participants) {
      const slot = next.meeting.slots[id];
      if (slot !== undefined) next.meeting.slots[id] = clamp(slot, 0, floorMax);
    }
  }
  return next;
}

/** Sync live settings (speed, meetings, reactions, reducedMotion, rtl, per-agent roam) into the brain. */
export function updateConfig(
  state: BrainState,
  patch: {
    speed?: number;
    meetingsEnabled?: boolean;
    reactionsEnabled?: boolean;
    reducedMotion?: boolean;
    rtl?: boolean;
    roam?: Partial<Record<AgentId, boolean>>;
  },
  now: number,
  rand: () => number,
): BrainState {
  const next = cloneState(state);
  const prevSpeed = next.speed;
  const prevReduced = next.reducedMotion;
  const prevRtl = next.rtl;
  const floor = getFloor(next);

  if (patch.speed !== undefined) next.speed = patch.speed;
  if (patch.meetingsEnabled !== undefined) next.meetingsEnabled = patch.meetingsEnabled;
  if (patch.reactionsEnabled !== undefined) next.reactionsEnabled = patch.reactionsEnabled;
  if (patch.reducedMotion !== undefined) next.reducedMotion = patch.reducedMotion;
  if (patch.rtl !== undefined) next.rtl = patch.rtl;

  let roamChanged = false;
  if (patch.roam) {
    for (const id of AGENT_IDS) {
      const r = patch.roam[id];
      const a = next.agents[id];
      if (r === undefined || r === a.roam) continue;
      roamChanged = true;
      a.roam = r;
      if (!r) {
        stopAtCurrent(next, a, now);
        clearTravel(a);
        a.action = 'idle';
        a.actionUntil = Infinity;
        a.bubble = false;
        if (next.meeting) {
          next.meeting.participants = next.meeting.participants.filter((p) => p !== id);
          if (next.meeting.participants.length === 0) next.meeting = null;
        }
      } else if (!next.reducedMotion && !next.userIdle) {
        a.action = 'idle';
        a.actionUntil = now + 400;
        a.nextBlinkAt = nextBlinkTime(now, rand);
      }
    }
  }

  if (next.reducedMotion && (!prevReduced || next.rtl !== prevRtl || roamChanged)) {
    const roamMap = {} as Record<AgentId, boolean>;
    for (const id of AGENT_IDS) roamMap[id] = next.agents[id].roam;
    const pos = reducedMotionPositions(next.worldWidth, next.worldHeight, next.spriteWidth, next.rtl, roamMap);
    for (const id of AGENT_IDS) {
      const a = next.agents[id];
      a.x = pos.x[id];
      a.y = pos.y;
      a.surfaceKey = FLOOR_KEY;
      a.surfaceRelX = relXOnSurface(floor, a.x, next.spriteWidth);
      a.move = null;
      clearTravel(a);
      a.action = 'idle';
      a.actionUntil = Infinity;
      a.blinking = false;
      a.exitPhase = null;
      a.awaySide = null;
    }
    if (next.meeting && next.meeting.phase === 'gather') next.meeting = null;
    return next;
  }

  if (!next.reducedMotion && prevReduced) {
    for (const id of AGENT_IDS) {
      const a = next.agents[id];
      if (a.roam) {
        a.action = 'idle';
        a.actionUntil = now + Math.round(300 + rand() * 1_500);
        a.nextBlinkAt = nextBlinkTime(now, rand);
      }
    }
    return next;
  }

  // Speed changes rescale walks only; hops and falls follow gravity.
  if (!next.reducedMotion && next.speed !== prevSpeed && prevSpeed > 0) {
    const ratio = prevSpeed / next.speed;
    for (const id of AGENT_IDS) {
      const a = next.agents[id];
      if (!a.move || a.move.easing !== 'linear') continue;
      const cur = agentPos(a, now);
      const rem = Math.max(0, a.move.startMs + a.move.durationMs - now);
      const nextDur = Math.max(120, Math.round(rem * ratio));
      a.x = cur.x;
      a.y = cur.y;
      a.move = { ...a.move, fromX: cur.x, fromY: cur.y, startMs: now, durationMs: nextDur, apexY: cur.y };
      if (a.action === 'walk' || a.action === 'run' || a.travel === 'walk' || (a.action === 'exit' && a.exitPhase === 'leaving')) {
        a.actionUntil = now + nextDur;
      }
    }
  }
  return next;
}

/** Whether a roaming agent is due to plan a new move at `now` (used to refresh DOM surfaces before planning). */
export function needsSurfacePlan(state: BrainState, now: number): boolean {
  if (state.reducedMotion || state.userIdle || state.meeting) return false;
  if (state.meetingsEnabled && now >= state.nextMeetingAt) return true;
  for (const id of AGENT_IDS) {
    const a = state.agents[id];
    if (a.roam && a.travel === null && now >= a.actionUntil) return true;
  }
  return false;
}

/** Earliest timestamp when `step()` should next run, or null if nothing is scheduled. */
export function nextWakeAt(state: BrainState, now: number): number | null {
  let earliest = Infinity;
  const consider = (t: number) => {
    if (Number.isFinite(t) && t < earliest) earliest = t;
  };

  if (state.reactionsEnabled && !state.userIdle) consider(state.lastUserInputAt + USER_IDLE_MS);

  if (state.meeting) {
    if (state.meeting.phase === 'gather') consider(state.meeting.startedAt + MEETING_GATHER_TIMEOUT_MS);
    else {
      consider(state.meeting.nextTurnAt);
      consider(state.meeting.endAt);
    }
  } else if (!state.reducedMotion && state.meetingsEnabled && !state.userIdle) {
    if (AGENT_IDS.filter((id) => state.agents[id].roam).length >= 2) consider(state.nextMeetingAt);
  }

  for (const id of AGENT_IDS) {
    const a = state.agents[id];
    if (!state.userIdle && a.mood !== 'neutral') consider(a.moodUntil);
    if (!state.userIdle && a.emote !== null) consider(a.emoteUntil);
    if (!a.roam) {
      if (a.action === 'jump') consider(a.actionUntil);
      continue;
    }
    if (!state.reducedMotion && !state.userIdle) {
      consider(a.actionUntil);
      if (a.move) consider(a.move.startMs + a.move.durationMs);
      if (a.mood === 'neutral' && a.surfaceKey !== AWAY_KEY) consider(a.blinking ? a.blinkEndAt : a.nextBlinkAt);
    }
  }

  // Crossing wakeup for calm pairs walking on the SAME surface so friendship hearts fire as they overlap.
  if (!state.reducedMotion && !state.meeting && !state.userIdle) {
    const calm = AGENT_IDS.map((id) => state.agents[id]).filter(isGroundedCalm);
    const vel = (a: AgentState): number =>
      a.move && a.move.durationMs > 0 ? (a.move.toX - a.move.fromX) / a.move.durationMs : 0;
    for (let i = 0; i < calm.length; i++) {
      const a = calm[i];
      const vA = vel(a);
      const xA = agentPos(a, now).x;
      const endA = a.move ? a.move.startMs + a.move.durationMs : a.actionUntil;
      for (let j = i + 1; j < calm.length; j++) {
        const b = calm[j];
        if (a.surfaceKey !== b.surfaceKey) continue;
        const vB = vel(b);
        if (Math.abs(vA - vB) < 1e-6) continue;
        const xB = agentPos(b, now).x;
        const endB = b.move ? b.move.startMs + b.move.durationMs : b.actionUntil;
        const tCross = now + (xB - xA) / (vA - vB);
        if (tCross > now && tCross <= Math.min(endA, endB)) {
          const last = state.friendCooldowns[pairKey(a.id, b.id)] ?? -Infinity;
          if (tCross - last >= FRIEND_COOLDOWN_MS) consider(Math.ceil(tCross));
        }
      }
    }
  }

  return Number.isFinite(earliest) ? Math.max(now, earliest) : null;
}
