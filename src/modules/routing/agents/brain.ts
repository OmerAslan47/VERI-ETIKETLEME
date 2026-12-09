// Pure, DOM-free, timer-free 2-D behavior state machine for the five routing agent avatars.
// Agents roam across text/UI surfaces ("perches") and the window floor; time (`now` ms) and `rand` are parameters.

import { AGENT_IDS, type AgentId, type Emote, type Mood } from './sprites.ts';
import { AWAY_KEY, FLOOR_KEY, makeFloorSurface, type Surface, type SurfaceKind } from './surfaces.ts';

export { AWAY_KEY, FLOOR_KEY, type Surface, type SurfaceKind };

export type SurfaceTag = 'floor' | 'text' | 'own' | 'away';
export type Action = 'idle' | 'walk' | 'run' | 'jump' | 'hop' | 'fall' | 'exit' | 'sit' | 'chase' | 'meeting';
export type JumpKind = 'normal' | 'hop' | 'double' | 'stomp' | 'leap';
export type MoveEasing = 'linear' | 'hop' | 'fall';

export interface Move {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  startMs: number;
  durationMs: number;
  easing: MoveEasing;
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
export const HOP_SPEED = 260; // px/s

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

/** Linear (x, y) interpolation for an in-progress CSS transition move. */
export function positionAt(move: Move, now: number): { x: number; y: number } {
  if (move.durationMs <= 0 || now >= move.startMs + move.durationMs) {
    return { x: move.toX, y: move.toY };
  }
  if (now <= move.startMs) {
    return { x: move.fromX, y: move.fromY };
  }
  const t = (now - move.startMs) / move.durationMs;
  return {
    x: move.fromX + (move.toX - move.fromX) * t,
    y: move.fromY + (move.toY - move.fromY) * t,
  };
}

/** Current (x, y) of an agent at time `now`. */
export function agentPos(agent: AgentState, now: number): { x: number; y: number } {
  return agent.move ? positionAt(agent.move, now) : { x: agent.x, y: agent.y };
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

function walkSpeedPxPerSec(state: BrainState, agent: AgentState): number {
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

function makeMove2D(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  speedPxPerSec: number,
  now: number,
  easing: MoveEasing,
): Move | null {
  const dist = Math.hypot(toX - fromX, toY - fromY);
  if (dist < 0.5 || speedPxPerSec <= 0) return null;
  const durationMs = Math.max(120, Math.round((dist / speedPxPerSec) * 1000));
  return { fromX, fromY, toX, toY, startMs: now, durationMs, easing };
}

function makeHopMove(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  speedSetting: number,
  now: number,
): Move | null {
  const dist = Math.hypot(toX - fromX, toY - fromY);
  if (dist < 0.5) return null;
  const v = HOP_SPEED * Math.max(0.5, speedSetting);
  const durationMs = clamp(Math.round((dist / v) * 1000), 320, 1_100);
  return { fromX, fromY, toX, toY, startMs: now, durationMs, easing: 'hop' };
}

function makeFallMove(fromX: number, fromY: number, toX: number, toY: number, now: number): Move | null {
  const dist = Math.hypot(toX - fromX, toY - fromY);
  if (dist < 0.5) return null;
  const dy = Math.abs(toY - fromY);
  const durationMs = clamp(Math.round(Math.sqrt(Math.max(1, dy)) * 22), 180, 520);
  return { fromX, fromY, toX, toY, startMs: now, durationMs, easing: 'fall' };
}

function offscreenX(side: 'left' | 'right', worldWidth: number, spriteWidth: number): number {
  return side === 'left' ? -spriteWidth - 8 : worldWidth + 8;
}

function stopAtCurrent(state: BrainState, agent: AgentState, now: number): void {
  const pos = agentPos(agent, now);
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
    (agent.mood === 'neutral' || agent.mood === 'happy') &&
    (agent.action === 'idle' || agent.action === 'walk' || agent.action === 'run')
  );
}

function isCalmForChase(agent: AgentState): boolean {
  return (
    agent.roam &&
    agent.surfaceKey !== AWAY_KEY &&
    (agent.mood === 'neutral' || agent.mood === 'happy') &&
    (agent.action === 'idle' || agent.action === 'walk')
  );
}

/** Find an agent's preferred own surface (preferring the active screen title over sidebar nav link). */
export function findOwnSurface(state: Pick<BrainState, 'surfaces'>, id: AgentId): Surface | null {
  const owned = state.surfaces.filter((s) => s.kind === 'text' && s.owner === id);
  if (owned.length === 0) return null;
  const title = owned.find((s) => !s.key.startsWith('nav:'));
  return title ?? owned[0];
}

/**
 * Choose a destination category when planning:
 * own surfaces ~30%, other text surfaces ~40%, floor ~20%, exit ~10% (no exit during a meeting or mood reaction).
 */
export function chooseTarget(
  state: BrainState,
  agent: AgentState,
  rand: () => number,
): { kind: 'surface'; surface: Surface } | { kind: 'exit' } {
  const floor = getFloor(state);
  const own = state.surfaces.filter((s) => s.kind === 'text' && s.owner === agent.id);
  const otherText = state.surfaces.filter((s) => s.kind === 'text' && s.owner !== agent.id);
  const canExit = !state.meeting && agent.mood === 'neutral';

  const wOwn = own.length > 0 ? 30 : 0;
  const wText = otherText.length > 0 ? 40 : 0;
  const wFloor = 20;
  const wExit = canExit ? 10 : 0;
  const total = wOwn + wText + wFloor + wExit;
  const roll = rand() * total;

  if (roll < wOwn) return { kind: 'surface', surface: pickOne(own, rand) };
  if (roll < wOwn + wText) return { kind: 'surface', surface: pickOne(otherText, rand) };
  if (roll < wOwn + wText + wFloor) return { kind: 'surface', surface: floor };
  return { kind: 'exit' };
}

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

function startJump(state: BrainState, agent: AgentState, kind: JumpKind, now: number): void {
  stopAtCurrent(state, agent, now);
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

function startHopToSurface(
  state: BrainState,
  agent: AgentState,
  target: Surface,
  now: number,
  rand: () => number,
  landJump: JumpKind | null = null,
): void {
  const cur = agentPos(agent, now);
  const minX = surfaceMinX(target);
  const maxX = surfaceMaxX(target, state.spriteWidth);
  const toX = Math.round(range(rand, minX, maxX));
  const toY = surfaceTopY(target, state.spriteWidth);

  const mv = makeHopMove(cur.x, cur.y, toX, toY, state.speed, now);
  agent.x = cur.x;
  agent.y = cur.y;
  agent.surfaceKey = target.key;
  agent.surfaceRelX = relXOnSurface(target, toX, state.spriteWidth);
  agent.exitPhase = null;
  agent.awaySide = null;
  agent.chasePartner = null;
  agent.chaseRole = null;

  if (!mv) {
    agent.x = toX;
    agent.y = toY;
    agent.move = null;
    if (landJump) {
      startJump(state, agent, landJump, now);
    } else {
      agent.action = 'idle';
      agent.actionUntil = now + Math.round(range(rand, 1_500, 3_000));
    }
    return;
  }

  agent.move = mv;
  agent.facing = toX < cur.x ? -1 : 1;
  agent.action = 'hop';
  agent.jumpKind = 'leap';
  agent.jumpSeq += 1;
  agent.landJump = landJump;
  agent.actionUntil = now + mv.durationMs;
}

function startFallToFloor(state: BrainState, agent: AgentState, now: number): void {
  const floor = getFloor(state);
  const cur = agentPos(agent, now);
  const toX = Math.round(clamp(cur.x, surfaceMinX(floor), surfaceMaxX(floor, state.spriteWidth)));
  const toY = surfaceTopY(floor, state.spriteWidth);

  const mv = makeFallMove(cur.x, cur.y, toX, toY, now);
  agent.x = cur.x;
  agent.y = cur.y;
  agent.surfaceKey = FLOOR_KEY;
  agent.surfaceRelX = relXOnSurface(floor, toX, state.spriteWidth);
  agent.exitPhase = null;
  agent.awaySide = null;
  agent.landJump = null;
  agent.chasePartner = null;
  agent.chaseRole = null;

  if (!mv) {
    agent.x = toX;
    agent.y = toY;
    agent.move = null;
    agent.action = 'idle';
    agent.actionUntil = now + 400;
    return;
  }

  agent.move = mv;
  agent.action = 'fall';
  agent.actionUntil = now + mv.durationMs;
}

function startExit(state: BrainState, agent: AgentState, now: number, rand: () => number): void {
  const cur = agentPos(agent, now);
  let side: 'left' | 'right';
  if (cur.x < state.worldWidth * 0.35) side = 'left';
  else if (cur.x > state.worldWidth * 0.65) side = 'right';
  else side = rand() < 0.5 ? 'left' : 'right';

  const offX = offscreenX(side, state.worldWidth, state.spriteWidth);
  const speed = walkSpeedPxPerSec(state, agent) * RUN_MULTIPLIER * 1.15;
  const mv = makeMove2D(cur.x, cur.y, offX, cur.y, speed, now, 'linear');

  agent.x = cur.x;
  agent.y = cur.y;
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

function reenterFromAway(state: BrainState, agent: AgentState, now: number, rand: () => number): void {
  const side: 'left' | 'right' = agent.awaySide ?? (rand() < 0.5 ? 'left' : 'right');
  const floor = getFloor(state);
  const startX = offscreenX(side, state.worldWidth, state.spriteWidth);

  // Pick floor or a visible surface (own/text/floor without re-exiting).
  const own = state.surfaces.filter((s) => s.kind === 'text' && s.owner === agent.id);
  const otherText = state.surfaces.filter((s) => s.kind === 'text' && s.owner !== agent.id);
  const roll = rand();
  let target: Surface;
  if (roll < 0.35 && own.length > 0) target = pickOne(own, rand);
  else if (roll < 0.7 && otherText.length > 0) target = pickOne(otherText, rand);
  else target = floor;

  agent.exitPhase = null;
  agent.awaySide = null;

  if (target.kind === 'floor') {
    const minX = surfaceMinX(floor);
    const maxX = surfaceMaxX(floor, state.spriteWidth);
    const inset = Math.min(200, Math.max(40, (maxX - minX) * 0.35));
    const toX =
      side === 'left'
        ? Math.round(clamp(range(rand, minX + 16, minX + inset), minX, maxX))
        : Math.round(clamp(range(rand, maxX - inset, maxX - 16), minX, maxX));
    const floorY = surfaceTopY(floor, state.spriteWidth);
    const speed = walkSpeedPxPerSec(state, agent) * 1.15;
    const mv = makeMove2D(startX, floorY, toX, floorY, speed, now, 'linear');

    agent.x = startX;
    agent.y = floorY;
    agent.surfaceKey = FLOOR_KEY;
    agent.surfaceRelX = relXOnSurface(floor, toX, state.spriteWidth);
    agent.facing = side === 'left' ? 1 : -1;
    agent.action = 'walk';
    agent.move = mv;
    agent.actionUntil = now + (mv?.durationMs ?? 400);
  } else {
    agent.x = startX;
    agent.y = surfaceTopY(floor, state.spriteWidth);
    startHopToSurface(state, agent, target, now, rand);
  }
}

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

  const spaceRight = maxX - curR;
  const spaceLeft = curR - minX;
  const dir: 1 | -1 = spaceRight >= spaceLeft ? 1 : -1;
  const runSpeed = walkSpeedPxPerSec(state, runner) * RUN_MULTIPLIER;
  const chaseSpeed = walkSpeedPxPerSec(state, chaser) * RUN_MULTIPLIER;
  const targetDist = range(rand, 100, 240);
  const runTo = Math.round(clamp(curR + dir * targetDist, minX, maxX));
  const chaseTo = Math.round(
    clamp(runTo - dir * Math.min(state.spriteWidth * 1.05, Math.abs(runTo - curC)), minX, maxX),
  );

  const rMove = makeMove2D(curR, y, runTo, y, runSpeed, now, 'linear');
  const cMove = makeMove2D(curC, y, chaseTo, y, chaseSpeed, now, 'linear');
  if (!rMove && !cMove) {
    runner.action = 'idle';
    runner.actionUntil = now + 2_000;
    return;
  }

  const endAt = now + Math.max(rMove?.durationMs ?? 0, cMove?.durationMs ?? 0, 1_000);

  runner.x = curR;
  runner.y = y;
  runner.move = rMove;
  runner.surfaceRelX = relXOnSurface(surface, runTo, state.spriteWidth);
  runner.facing = runTo < curR ? -1 : 1;
  runner.action = 'chase';
  runner.actionUntil = endAt;
  runner.chasePartner = chaser.id;
  runner.chaseRole = 'runner';
  runner.bubble = false;

  chaser.x = curC;
  chaser.y = y;
  chaser.move = cMove;
  chaser.surfaceRelX = relXOnSurface(surface, chaseTo, state.spriteWidth);
  chaser.facing = chaseTo < curC ? -1 : 1;
  chaser.action = 'chase';
  chaser.actionUntil = endAt;
  chaser.chasePartner = runner.id;
  chaser.chaseRole = 'chaser';
  chaser.bubble = false;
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
  const span = maxX - minX;
  if (span < 8) return false;

  const curX = clamp(agent.x, minX, maxX);
  const durSec = isRun ? range(rand, 2.0, 4.0) : range(rand, 3.0, 6.0);
  const speed = walkSpeedPxPerSec(state, agent) * (isRun ? RUN_MULTIPLIER : 1);

  let dir: 1 | -1;
  if (curX <= minX + state.spriteWidth * 0.4) dir = 1;
  else if (curX >= maxX - state.spriteWidth * 0.4) dir = -1;
  else dir = rand() < 0.5 ? 1 : -1;

  const toX = Math.round(clamp(curX + dir * speed * durSec, minX, maxX));
  const mv = makeMove2D(curX, y, toX, y, speed, now, 'linear');
  if (!mv) return false;

  agent.x = curX;
  agent.y = y;
  agent.surfaceKey = surface.key;
  agent.surfaceRelX = relXOnSurface(surface, toX, state.spriteWidth);
  agent.action = isRun ? 'run' : 'walk';
  agent.facing = dir;
  agent.move = mv;
  agent.actionUntil = now + mv.durationMs;

  // Friend chase on the same surface when starting a run.
  if (isRun) {
    const friendId = state.friends[agent.id];
    if (friendId && rand() < 0.6) {
      const friend = state.agents[friendId];
      if (friend && friend.surfaceKey === surface.key && isCalmForChase(friend)) {
        const curF = clamp(agentPos(friend, now).x, minX, maxX);
        const chaseTo = Math.round(clamp(toX - dir * state.spriteWidth, minX, maxX));
        const fSpeed = walkSpeedPxPerSec(state, friend) * RUN_MULTIPLIER;
        const fMove = makeMove2D(curF, y, chaseTo, y, fSpeed, now, 'linear');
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

  // If the current surface is somehow missing, fall back to floor.
  const curSurface = findSurface(state, agent.surfaceKey);
  if (!curSurface) {
    startFallToFloor(state, agent, now);
    return;
  }

  // Just landed from a hop or fall: stroll on the new perch briefly so agents actively walk on top of text.
  if (justLanded) {
    const r = rand();
    if (r < 0.65 && walkOrRunOnSurface(state, agent, curSurface, false, now, rand)) return;
    if (r < 0.85) {
      agent.action = 'idle';
      if (rand() < 0.5) agent.facing = agent.facing === 1 ? -1 : 1;
      agent.actionUntil = now + Math.round(range(rand, 2_000, 4_000));
      return;
    }
    startJump(state, agent, 'normal', now);
    return;
  }

  // Decide between local on-surface behavior (~38%) and planning a new destination target (~62%).
  const modeRoll = rand() * 100;
  if (modeRoll < 62) {
    const target = chooseTarget(state, agent, rand);
    if (target.kind === 'exit') {
      startExit(state, agent, now, rand);
      return;
    }
    if (target.surface.key !== curSurface.key) {
      startHopToSurface(state, agent, target.surface, now, rand);
      return;
    }
    // Chose the same surface: walk or run along it.
    if (walkOrRunOnSurface(state, agent, curSurface, rand() < 0.3, now, rand)) return;
  }

  // Local on-surface action: walk, run, idle, jump, sit, or same-surface chase.
  const localRoll = rand() * 100;
  if (localRoll < 32) {
    if (walkOrRunOnSurface(state, agent, curSurface, false, now, rand)) return;
  } else if (localRoll < 46) {
    if (walkOrRunOnSurface(state, agent, curSurface, true, now, rand)) return;
  } else if (localRoll < 56) {
    startJump(state, agent, 'normal', now);
    return;
  } else if (localRoll < 64) {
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
  } else if (localRoll < 72 && curSurface.x1 - curSurface.x0 > state.spriteWidth * 2.5) {
    const candidates = AGENT_IDS.map((id) => state.agents[id]).filter(
      (other) => other.id !== agent.id && other.surfaceKey === curSurface.key && isCalmForChase(other),
    );
    if (candidates.length > 0) {
      startChasePair(state, agent, pickOne(candidates, rand), curSurface, now, rand);
      return;
    }
  }

  // Default: idle, stand and look around.
  agent.action = 'idle';
  if (rand() < 0.5) agent.facing = agent.facing === 1 ? -1 : 1;
  agent.actionUntil = now + Math.round(range(rand, 3_000, 5_200));
}

function finishChase(state: BrainState, agent: AgentState, now: number, rand: () => number): void {
  const partner = agent.chasePartner ? state.agents[agent.chasePartner] : null;
  stopAtCurrent(state, agent, now);
  agent.action = 'idle';
  agent.actionUntil = now + Math.round(range(rand, 2_200, 3_800));
  agent.mood = 'happy';
  agent.moodUntil = now + 5_000;
  agent.emote = 'sparkle';
  agent.emoteUntil = now + 3_000;
  agent.chasePartner = null;
  agent.chaseRole = null;

  if (partner && partner.chasePartner === agent.id) {
    stopAtCurrent(state, partner, now);
    partner.action = 'idle';
    partner.actionUntil = now + Math.round(range(rand, 2_200, 3_800));
    partner.mood = 'happy';
    partner.moodUntil = now + 5_000;
    partner.emote = 'sparkle';
    partner.emoteUntil = now + 3_000;
    partner.chasePartner = null;
    partner.chaseRole = null;
    agent.facing = partner.x >= agent.x ? 1 : -1;
    partner.facing = agent.x >= partner.x ? 1 : -1;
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
      if (greeted.has(b.id)) continue;
      if (a.surfaceKey !== b.surfaceKey) continue;

      const key = pairKey(a.id, b.id);
      const last = state.friendCooldowns[key] ?? -Infinity;
      if (now - last < FRIEND_COOLDOWN_MS) continue;

      const posB = agentPos(b, now);
      if (Math.abs(posA.x - posB.x) < state.spriteWidth) {
        state.friendCooldowns[key] = now;
        state.friends[a.id] = b.id;
        state.friends[b.id] = a.id;

        stopAtCurrent(state, a, now);
        stopAtCurrent(state, b, now);
        a.facing = posB.x >= posA.x ? 1 : -1;
        b.facing = posA.x >= posB.x ? 1 : -1;
        a.action = 'idle';
        b.action = 'idle';
        a.actionUntil = now + FRIEND_HEART_MS;
        b.actionUntil = now + FRIEND_HEART_MS;
        a.mood = 'happy';
        b.mood = 'happy';
        a.moodUntil = Math.max(a.moodUntil, now + 3_500);
        b.moodUntil = Math.max(b.moodUntil, now + 3_500);
        a.emote = 'heart';
        b.emote = 'heart';
        a.emoteUntil = now + FRIEND_HEART_MS;
        b.emoteUntil = now + FRIEND_HEART_MS;
        a.bubble = false;
        b.bubble = false;

        greeted.add(a.id);
        greeted.add(b.id);
        break;
      }
    }
  }
}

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

/** Gather all roaming agents onto the floor at the bottom, talk with emote bubbles for 10–15 s, then disperse. */
export function startMeeting(state: BrainState, now: number, rand: () => number): BrainState {
  const next = cloneState(state);
  const participants = AGENT_IDS.filter((id) => next.agents[id].roam);
  if (participants.length === 0) return next;

  next.userIdle = false;

  if (next.reducedMotion) {
    const talkDur = Math.round(range(rand, MEETING_MIN_TALK_MS, MEETING_MAX_TALK_MS));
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
      endAt: now + talkDur,
      participants,
      slots,
      speakerIndex: 0,
      nextTurnAt: now,
    };
    assignMeetingSpeaker(next, now, rand);
    return next;
  }

  const floor = getFloor(next);
  const limit = surfaceMaxX(floor, next.spriteWidth);
  const floorY = surfaceTopY(floor, next.spriteWidth);

  const ordered = [...participants].sort((a, b) => agentPos(next.agents[a], now).x - agentPos(next.agents[b], now).x);
  const n = ordered.length;
  const step = n <= 1 ? 0 : Math.min(next.spriteWidth * 1.15, (limit * 0.85) / (n - 1));
  const half = ((n - 1) / 2) * step;

  const lo = Math.min(limit / 2, Math.max(half, limit * 0.2));
  const hi = Math.max(limit / 2, Math.min(limit - half, limit * 0.8));
  const centerX = Math.round(lo + rand() * Math.max(0, hi - lo));

  const slots: Partial<Record<AgentId, number>> = {};
  let maxDur = 0;

  ordered.forEach((id, i) => {
    const a = next.agents[id];
    const cur = agentPos(a, now);
    const slotX = Math.round(clamp(centerX + (i - (n - 1) / 2) * step, 0, limit));
    slots[id] = slotX;

    const onFloor = a.surfaceKey === FLOOR_KEY && Math.abs(cur.y - floorY) < 2;
    const mv = onFloor
      ? makeMove2D(cur.x, floorY, slotX, floorY, walkSpeedPxPerSec(next, a) * MEETING_GATHER_MULTIPLIER, now, 'linear')
      : makeHopMove(cur.x, cur.y, slotX, floorY, next.speed, now);

    a.x = cur.x;
    a.y = cur.y;
    a.surfaceKey = FLOOR_KEY;
    a.surfaceRelX = relXOnSurface(floor, slotX, next.spriteWidth);
    a.move = mv;
    a.action = 'meeting';
    a.exitPhase = null;
    a.awaySide = null;
    a.landJump = null;
    a.chasePartner = null;
    a.chaseRole = null;
    a.bubble = false;
    a.emote = null;
    a.emoteUntil = now;

    if (mv) {
      a.facing = slotX < cur.x ? -1 : 1;
      if (mv.easing === 'hop') a.jumpSeq += 1;
      if (mv.durationMs > maxDur) maxDur = mv.durationMs;
    } else {
      a.x = slotX;
      a.y = floorY;
      a.facing = slotX < centerX ? 1 : slotX > centerX ? -1 : i % 2 === 0 ? 1 : -1;
    }
  });

  const talkStartAt = now + maxDur;
  const talkDur = Math.round(range(rand, MEETING_MIN_TALK_MS, MEETING_MAX_TALK_MS));
  const endAt = talkStartAt + talkDur;

  for (const id of ordered) {
    next.agents[id].actionUntil = endAt;
  }

  next.meeting = {
    phase: maxDur === 0 ? 'talk' : 'gather',
    centerX,
    startedAt: now,
    talkStartAt,
    endAt,
    participants: ordered,
    slots,
    speakerIndex: 0,
    nextTurnAt: talkStartAt,
  };

  if (maxDur === 0) {
    assignMeetingSpeaker(next, now, rand);
  }
  return next;
}

function advanceMeeting(state: BrainState, now: number, rand: () => number): void {
  const m = state.meeting;
  if (!m) return;
  const floor = getFloor(state);
  const limit = surfaceMaxX(floor, state.spriteWidth);
  const floorY = surfaceTopY(floor, state.spriteWidth);

  if (m.phase === 'gather') {
    if (now >= m.talkStartAt) {
      m.phase = 'talk';
      m.participants.forEach((id, i) => {
        const a = state.agents[id];
        const slotX = clamp(m.slots[id] ?? a.x, 0, limit);
        a.x = slotX;
        a.y = floorY;
        a.surfaceKey = FLOOR_KEY;
        a.surfaceRelX = relXOnSurface(floor, slotX, state.spriteWidth);
        a.move = null;
        a.facing = slotX < m.centerX ? 1 : slotX > m.centerX ? -1 : i % 2 === 0 ? 1 : -1;
      });
      assignMeetingSpeaker(state, now, rand);
    } else {
      m.participants.forEach((id, i) => {
        const a = state.agents[id];
        if (!a.move) {
          a.facing = a.x < m.centerX ? 1 : a.x > m.centerX ? -1 : i % 2 === 0 ? 1 : -1;
        }
      });
    }
    return;
  }

  if (m.phase === 'talk') {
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
    if (now >= m.nextTurnAt) {
      assignMeetingSpeaker(state, now, rand);
    }
  }
}

function applyUserIdleInternal(state: BrainState, now: number): void {
  const floor = getFloor(state);
  const floorMax = surfaceMaxX(floor, state.spriteWidth);
  const floorY = surfaceTopY(floor, state.spriteWidth);
  state.userIdle = true;
  state.meeting = null;

  for (const id of AGENT_IDS) {
    const a = state.agents[id];
    if (!state.reducedMotion) {
      if (a.surfaceKey === AWAY_KEY) {
        a.x = Math.round(clamp(a.x, 0, floorMax));
        a.y = floorY;
        a.surfaceKey = FLOOR_KEY;
        a.surfaceRelX = relXOnSurface(floor, a.x, state.spriteWidth);
        a.move = null;
      } else {
        stopAtCurrent(state, a, now);
      }
      a.action = 'sit';
    } else {
      a.move = null;
      a.action = 'idle';
    }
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

/** Advance expirations, moves, exits, meetings, friendships, blinks and actions to `now`. */
export function step(state: BrainState, now: number, rand: () => number): BrainState {
  const next = cloneState(state);

  // 1. User idle sleep after 90 s without input.
  if (next.reactionsEnabled && !next.userIdle && now - next.lastUserInputAt >= USER_IDLE_MS) {
    applyUserIdleInternal(next, now);
    return next;
  }

  // 2. Expire moods, emotes, blinks and completed moves.
  for (const id of AGENT_IDS) {
    const a = next.agents[id];

    if (!next.userIdle && a.mood !== 'neutral' && now >= a.moodUntil) {
      a.mood = 'neutral';
    }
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
        a.x = clamp(a.x, surfaceMinX(s), surfaceMaxX(s, next.spriteWidth));
        a.y = surfaceTopY(s, next.spriteWidth);
        a.surfaceRelX = relXOnSurface(s, a.x, next.spriteWidth);
      }
    } else if (!next.reducedMotion && a.move) {
      const pos = positionAt(a.move, now);
      a.x = pos.x;
      a.y = pos.y;
    }

    if (!a.roam && a.action === 'jump' && now >= a.actionUntil) {
      a.action = 'idle';
      a.actionUntil = Infinity;
    }

    // Random blink (~150 ms every 2–6 s) in neutral calm mood (skipped in reduced motion).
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

  // 3. Advance active meeting, or trigger scheduled meeting.
  if (next.meeting) {
    advanceMeeting(next, now, rand);
    return next;
  }

  if (!next.reducedMotion && next.meetingsEnabled && now >= next.nextMeetingAt) {
    const roamingCount = AGENT_IDS.filter((id) => next.agents[id].roam).length;
    if (roamingCount >= 2) {
      return startMeeting(next, now, rand);
    }
    next.nextMeetingAt = scheduleNextMeeting(now, rand);
  }

  if (next.reducedMotion) return next;

  // 4. Same-surface friendship overlap greetings.
  checkFriendships(next, now);

  // 5. Decisions for roaming agents whose current action finished.
  for (const id of AGENT_IDS) {
    const a = next.agents[id];
    if (!a.roam) continue;
    if (now >= a.actionUntil) {
      if (a.action === 'exit') {
        if (a.exitPhase === 'leaving') enterAwayPhase(next, a, now, rand);
        else reenterFromAway(next, a, now, rand);
      } else if (a.action === 'chase') {
        finishChase(next, a, now, rand);
      } else if (a.action === 'hop' || a.action === 'fall') {
        if (a.landJump) {
          startJump(next, a, a.landJump, now);
        } else {
          pickNextAction(next, a, now, rand, true);
        }
      } else {
        pickNextAction(next, a, now, rand, false);
      }
    }
  }

  return next;
}

/** App error reaction: target hops onto its own surface when visible, becomes sad or angry + stomps within 30 s. */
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

  if (escalated) {
    a.mood = 'angry';
    a.moodUntil = now + dur;
    a.emote = 'anger';
    a.emoteUntil = now + dur;
  } else {
    a.mood = 'sad';
    a.moodUntil = now + dur;
    a.emote = 'sweat';
    a.emoteUntil = now + dur;
  }

  if (!next.reducedMotion && a.roam && !next.meeting) {
    const own = findOwnSurface(next, id);
    if (own && a.surfaceKey !== own.key) {
      startHopToSurface(next, a, own, now, rand, escalated ? 'stomp' : null);
    } else if (a.surfaceKey === AWAY_KEY) {
      startHopToSurface(next, a, own ?? getFloor(next), now, rand, escalated ? 'stomp' : null);
    } else if (escalated) {
      startJump(next, a, 'stomp', now);
    }
  }

  return next;
}

/** App success reaction: target hops onto its own surface when visible + excited (double jump + sparkle), others happy. */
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
      if (!next.reducedMotion && a.roam && !next.meeting) {
        const own = findOwnSurface(next, id);
        if (own && a.surfaceKey !== own.key) {
          startHopToSurface(next, a, own, now, rand, 'double');
        } else if (a.surfaceKey === AWAY_KEY) {
          startHopToSurface(next, a, own ?? getFloor(next), now, rand, 'double');
        } else {
          startJump(next, a, 'double', now);
        }
      }
    } else {
      a.mood = 'happy';
      a.moodUntil = now + 5_500;
    }
  }
  return next;
}

/** Navigating to a labeling module: its agent hops onto its own surface (title/nav) or runs to middle, excited. */
export function onNavigate(state: BrainState, moduleId: string, now: number, rand: () => number = () => 0.5): BrainState {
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

  if (next.reducedMotion || !a.roam || next.meeting) return next;

  const own = findOwnSurface(next, moduleId);
  if (own) {
    if (a.surfaceKey !== own.key) {
      startHopToSurface(next, a, own, now, rand, 'double');
    } else {
      startJump(next, a, 'double', now);
    }
    return next;
  }

  // Fallback when no own surface is visible: run toward middle of floor.
  const floor = getFloor(next);
  const cur = agentPos(a, now);
  const midX = Math.round(surfaceMaxX(floor, next.spriteWidth) / 2);
  const floorY = surfaceTopY(floor, next.spriteWidth);
  const mv =
    a.surfaceKey === FLOOR_KEY
      ? makeMove2D(cur.x, floorY, midX, floorY, walkSpeedPxPerSec(next, a) * RUN_MULTIPLIER, now, 'linear')
      : makeHopMove(cur.x, cur.y, midX, floorY, next.speed, now);

  a.surfaceKey = FLOOR_KEY;
  a.surfaceRelX = relXOnSurface(floor, midX, next.spriteWidth);
  a.exitPhase = null;
  a.awaySide = null;
  if (mv && Math.abs(midX - cur.x) >= 12) {
    a.x = cur.x;
    a.y = cur.y;
    a.move = mv;
    a.facing = midX < cur.x ? -1 : 1;
    a.action = mv.easing === 'hop' ? 'hop' : 'run';
    if (mv.easing === 'hop') a.jumpSeq += 1;
    a.actionUntil = now + mv.durationMs;
  } else {
    startJump(next, a, 'double', now);
  }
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

  if (recent.length >= POKE_ANGRY_COUNT) {
    a.mood = 'angry';
    a.moodUntil = now + 6_000;
    a.emote = 'anger';
    a.emoteUntil = now + 6_000;
    if (!next.reducedMotion && !next.meeting && a.surfaceKey !== AWAY_KEY) {
      startJump(next, a, 'stomp', now);
    }
  } else {
    a.mood = 'happy';
    a.moodUntil = now + 5_000;
    a.emote = 'heart';
    a.emoteUntil = now + 2_500;
    if (!next.reducedMotion && !next.meeting && a.surfaceKey !== AWAY_KEY) {
      startJump(next, a, 'hop', now);
    }
  }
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
  if (!state.userIdle) {
    return { ...state, lastUserInputAt: now };
  }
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

  if (!next.reducedMotion && a.roam && !next.meeting && a.surfaceKey !== AWAY_KEY) {
    if (mood === 'excited') startJump(next, a, 'double', now);
    else if (mood === 'angry') startJump(next, a, 'stomp', now);
    else if (mood === 'happy') startJump(next, a, 'hop', now);
    else if (mood === 'sleepy') {
      stopAtCurrent(next, a, now);
      a.action = 'sit';
      a.actionUntil = until;
    }
  }
  return next;
}

/**
 * Update viewport dimensions and visible DOM surfaces (scroll, resize, hashchange, or pre-plan refresh).
 * - If an agent's surface moved (scroll/resize): keep its relative x on that surface and snap (no transition) to new y.
 * - If an agent's surface disappeared: fall quickly to the floor.
 * - If an agent's surface is unchanged: leave active transitions undisturbed.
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

  const newMap = new Map(next.surfaces.map((s) => [s.key, s]));
  const floor = newMap.get(FLOOR_KEY)!;

  if (next.reducedMotion) {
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
      a.action = 'idle';
    }
    return next;
  }

  const floorY = surfaceTopY(floor, next.spriteWidth);
  const floorMax = surfaceMaxX(floor, next.spriteWidth);

  for (const id of AGENT_IDS) {
    const a = next.agents[id];

    // Away / exiting agents stay clipped off-screen cleanly.
    if (a.action === 'exit' || a.surfaceKey === AWAY_KEY) {
      a.y = clamp(a.y, 0, floorY);
      if (a.exitPhase === 'away' && a.awaySide) {
        a.x = offscreenX(a.awaySide, next.worldWidth, next.spriteWidth);
        a.y = floorY;
      } else if (a.move && a.awaySide) {
        const cur = agentPos(a, now);
        const destX = offscreenX(a.awaySide, next.worldWidth, next.spriteWidth);
        const rem = Math.max(120, a.move.startMs + a.move.durationMs - now);
        a.x = cur.x;
        a.y = clamp(cur.y, 0, floorY);
        a.move = { fromX: a.x, fromY: a.y, toX: destX, toY: a.y, startMs: now, durationMs: rem, easing: 'linear' };
      }
      continue;
    }

    const s = newMap.get(a.surfaceKey);
    if (!s) {
      // Surface scrolled out or disappeared -> fall to the floor!
      startFallToFloor(next, a, now);
      continue;
    }

    const oldS = oldSurfaces.get(a.surfaceKey);
    const geomChanged =
      !oldS ||
      Math.abs(oldS.x0 - s.x0) >= 1 ||
      Math.abs(oldS.x1 - s.x1) >= 1 ||
      Math.abs(oldS.y - s.y) >= 1 ||
      oldSpriteWidth !== next.spriteWidth;

    if (!geomChanged) continue;

    const minX = surfaceMinX(s);
    const maxS = surfaceMaxX(s, next.spriteWidth);
    const newY = surfaceTopY(s, next.spriteWidth);

    // Mid-air hop/fall/meeting-descent: retarget landing coordinates on the moved surface.
    if (a.move && (a.action === 'hop' || a.action === 'fall' || (a.action === 'meeting' && a.move.easing === 'hop'))) {
      const cur = agentPos(a, now);
      const toX = xFromRelOnSurface(s, a.surfaceRelX, next.spriteWidth);
      const rem = Math.max(80, a.move.startMs + a.move.durationMs - now);
      a.x = cur.x;
      a.y = cur.y;
      a.move = { fromX: cur.x, fromY: cur.y, toX, toY: newY, startMs: now, durationMs: rem, easing: a.move.easing };
      continue;
    }

    // Grounded on this surface: preserve relative x and snap (move = null, no transition) to the new y.
    const curPos = agentPos(a, now);
    const rel = oldS ? relXOnSurface(oldS, curPos.x, oldSpriteWidth) : a.surfaceRelX;
    a.surfaceRelX = rel;
    a.x = clamp(xFromRelOnSurface(s, rel, next.spriteWidth), minX, maxS);
    a.y = newY;
    a.move = null;
    if (a.action === 'walk' || a.action === 'run' || a.action === 'chase') {
      a.action = 'idle';
      a.actionUntil = now + 260;
      a.chasePartner = null;
      a.chaseRole = null;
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
      if (r !== undefined && r !== next.agents[id].roam) {
        roamChanged = true;
        next.agents[id].roam = r;
        if (!r) {
          stopAtCurrent(next, next.agents[id], now);
          next.agents[id].action = 'idle';
          next.agents[id].actionUntil = Infinity;
          next.agents[id].bubble = false;
          if (next.meeting) {
            next.meeting.participants = next.meeting.participants.filter((p) => p !== id);
            if (next.meeting.participants.length === 0) next.meeting = null;
          }
        } else if (!next.reducedMotion && !next.userIdle) {
          next.agents[id].action = 'idle';
          next.agents[id].actionUntil = now + 400;
          next.agents[id].nextBlinkAt = nextBlinkTime(now, rand);
        }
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
      a.action = 'idle';
      a.actionUntil = Infinity;
      a.blinking = false;
      a.exitPhase = null;
      a.awaySide = null;
    }
    if (next.meeting && next.meeting.phase === 'gather') {
      next.meeting = null;
    }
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

  if (!next.reducedMotion && next.speed !== prevSpeed && prevSpeed > 0) {
    const ratio = prevSpeed / next.speed;
    for (const id of AGENT_IDS) {
      const a = next.agents[id];
      if (a.move) {
        const cur = agentPos(a, now);
        const rem = Math.max(0, a.move.startMs + a.move.durationMs - now);
        const nextDur = Math.max(120, Math.round(rem * ratio));
        a.x = cur.x;
        a.y = cur.y;
        a.move = {
          fromX: cur.x,
          fromY: cur.y,
          toX: a.move.toX,
          toY: a.move.toY,
          startMs: now,
          durationMs: nextDur,
          easing: a.move.easing,
        };
        if (a.action === 'walk' || a.action === 'run' || a.action === 'hop' || (a.action === 'exit' && a.exitPhase === 'leaving')) {
          a.actionUntil = now + nextDur;
        }
      }
    }
  }

  return next;
}

/** Whether any roaming agent is due to plan a move/decision at or before `now` (used to refresh DOM surfaces). */
export function needsSurfacePlan(state: BrainState, now: number): boolean {
  if (state.reducedMotion || state.userIdle || state.meeting) return false;
  if (state.meetingsEnabled && now >= state.nextMeetingAt) return true;
  for (const id of AGENT_IDS) {
    const a = state.agents[id];
    if (a.roam && now >= a.actionUntil) return true;
  }
  return false;
}

/** Return the earliest timestamp when `step()` should next run, or null if nothing is scheduled. */
export function nextWakeAt(state: BrainState, now: number): number | null {
  let earliest = Infinity;
  const consider = (t: number) => {
    if (Number.isFinite(t) && t < earliest) earliest = t;
  };

  if (state.reactionsEnabled && !state.userIdle) {
    consider(state.lastUserInputAt + USER_IDLE_MS);
  }

  if (state.meeting) {
    if (state.meeting.phase === 'gather') consider(state.meeting.talkStartAt);
    else {
      consider(state.meeting.nextTurnAt);
      consider(state.meeting.endAt);
    }
  } else if (!state.reducedMotion && state.meetingsEnabled && !state.userIdle) {
    const roamingCount = AGENT_IDS.filter((id) => state.agents[id].roam).length;
    if (roamingCount >= 2) consider(state.nextMeetingAt);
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
      if (a.mood === 'neutral' && a.surfaceKey !== AWAY_KEY) {
        consider(a.blinking ? a.blinkEndAt : a.nextBlinkAt);
      }
    }
  }

  // Analytical crossing wakeup for calm pairs on the SAME surface so friendship hearts fire right as they overlap.
  if (!state.reducedMotion && !state.meeting && !state.userIdle) {
    const calm = AGENT_IDS.map((id) => state.agents[id]).filter(isGroundedCalm);
    for (let i = 0; i < calm.length; i++) {
      const a = calm[i];
      const vA = a.move && a.move.durationMs > 0 ? (a.move.toX - a.move.fromX) / a.move.durationMs : 0;
      const xA = agentPos(a, now).x;
      const endA = a.move ? a.move.startMs + a.move.durationMs : a.actionUntil;
      for (let j = i + 1; j < calm.length; j++) {
        const b = calm[j];
        if (a.surfaceKey !== b.surfaceKey) continue;
        const vB = b.move && b.move.durationMs > 0 ? (b.move.toX - b.move.fromX) / b.move.durationMs : 0;
        if (Math.abs(vA - vB) < 1e-6) continue;
        const xB = agentPos(b, now).x;
        const endB = b.move ? b.move.startMs + b.move.durationMs : b.actionUntil;
        const tCross = now + (xB - xA) / (vA - vB);
        if (tCross > now && tCross <= Math.min(endA, endB)) {
          const last = state.friendCooldowns[pairKey(a.id, b.id)] ?? -Infinity;
          if (tCross - last >= FRIEND_COOLDOWN_MS) {
            consider(Math.ceil(tCross));
          }
        }
      }
    }
  }

  return Number.isFinite(earliest) ? Math.max(now, earliest) : null;
}
