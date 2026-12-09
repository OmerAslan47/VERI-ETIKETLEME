// Pure, DOM-free, timer-free behavior state machine for the five routing agent avatars.
// All time (`now` in ms) and randomness (`rand` in [0, 1)) are explicit parameters.

import { AGENT_IDS, type AgentId, type Emote, type Mood } from './sprites.ts';

export type Action = 'idle' | 'walk' | 'run' | 'jump' | 'sit' | 'chase' | 'meeting';
export type JumpKind = 'normal' | 'hop' | 'double' | 'stomp';

export interface Move {
  fromX: number;
  toX: number;
  startMs: number;
  durationMs: number;
}

export interface AgentState {
  id: AgentId;
  x: number;
  move: Move | null;
  facing: 1 | -1;
  action: Action;
  actionUntil: number;
  jumpKind: JumpKind;
  jumpSeq: number;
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
  floorWidth: number;
  spriteWidth: number;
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
  floorWidth: number;
  spriteWidth: number;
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

export const USER_IDLE_MS = 90_000;
export const ERROR_ESCALATION_MS = 30_000;
export const POKE_WINDOW_MS = 3_000;
export const POKE_ANGRY_COUNT = 4;
export const FRIEND_COOLDOWN_MS = 60_000;
export const FRIEND_HEART_MS = 2_000;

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

export function maxX(state: Pick<BrainState, 'floorWidth' | 'spriteWidth'>): number {
  return Math.max(0, state.floorWidth - state.spriteWidth);
}

/** Linear x interpolation for an in-progress CSS transition move. */
export function positionAt(move: Move, now: number): number {
  if (move.durationMs <= 0 || now >= move.startMs + move.durationMs) return move.toX;
  if (now <= move.startMs) return move.fromX;
  const t = (now - move.startMs) / move.durationMs;
  return move.fromX + (move.toX - move.fromX) * t;
}

/** Current clamped x of an agent at time `now`. */
export function agentX(agent: AgentState, now: number, limit?: number): number {
  const raw = agent.move ? positionAt(agent.move, now) : agent.x;
  return limit === undefined ? raw : clamp(raw, 0, limit);
}

export function isAgentId(value: string): value is AgentId {
  return (AGENT_IDS as readonly string[]).includes(value);
}

export function agentFromHash(hash: string): AgentId | null {
  const clean = hash.startsWith('#/') ? hash.slice(2) : hash.replace(/^#/, '');
  return isAgentId(clean) ? clean : null;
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
  floorWidth: number,
  spriteWidth: number,
  rtl: boolean,
  roamMap: Record<AgentId, boolean>,
): Record<AgentId, number> {
  const limit = Math.max(0, floorWidth - spriteWidth);
  const visible = AGENT_IDS.filter((id) => roamMap[id]);
  const n = visible.length;
  const gap = 6;
  const step = n <= 1 ? 0 : Math.min(spriteWidth + gap, Math.max(0, (limit - 16) / (n - 1)));
  const margin = Math.min(12, limit / 4);
  const out = {} as Record<AgentId, number>;
  for (const id of AGENT_IDS) out[id] = clamp(limit - margin, 0, limit);
  visible.forEach((id, i) => {
    const pos = rtl ? margin + i * step : limit - margin - (n - 1 - i) * step;
    out[id] = Math.round(clamp(pos, 0, limit));
  });
  return out;
}

function makeMove(fromX: number, toX: number, speedPxPerSec: number, now: number, limit: number): Move | null {
  const start = clamp(fromX, 0, limit);
  const dest = clamp(toX, 0, limit);
  const dist = Math.abs(dest - start);
  if (dist < 0.5 || speedPxPerSec <= 0) return null;
  const durationMs = Math.max(120, Math.round((dist / speedPxPerSec) * 1000));
  return { fromX: start, toX: dest, startMs: now, durationMs };
}

function stopAtCurrent(agent: AgentState, now: number, limit: number): void {
  agent.x = agentX(agent, now, limit);
  agent.move = null;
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
  const idx = Math.min(pool.length - 1, Math.floor(rand() * pool.length));
  return pool[idx];
}

function isCalmForGreeting(agent: AgentState): boolean {
  return (
    agent.roam &&
    (agent.mood === 'neutral' || agent.mood === 'happy') &&
    (agent.action === 'idle' || agent.action === 'walk' || agent.action === 'run')
  );
}

function isCalmForChase(agent: AgentState): boolean {
  return (
    agent.roam &&
    (agent.mood === 'neutral' || agent.mood === 'happy') &&
    (agent.action === 'idle' || agent.action === 'walk')
  );
}

/** Create the initial world state for all five routing agents. */
export function createBrain(opts: BrainOptions): BrainState {
  const floorWidth = Math.max(0, opts.floorWidth);
  const spriteWidth = Math.max(1, opts.spriteWidth);
  const limit = Math.max(0, floorWidth - spriteWidth);
  const reducedMotion = Boolean(opts.reducedMotion);
  const rtl = Boolean(opts.rtl);

  const roamMap = {} as Record<AgentId, boolean>;
  for (const id of AGENT_IDS) {
    roamMap[id] = opts.roam?.[id] ?? true;
  }

  const staticPos = reducedMotion ? reducedMotionPositions(floorWidth, spriteWidth, rtl, roamMap) : null;
  const agents = {} as Record<AgentId, AgentState>;

  AGENT_IDS.forEach((id, i) => {
    const spreadX = limit > 0 ? Math.round(((i + 0.5) / AGENT_IDS.length) * limit) : 0;
    const x = staticPos ? staticPos[id] : clamp(spreadX, 0, limit);
    // Stagger first decisions so agents come alive promptly after mount (and allow CSS transitions to attach).
    const initialHold = reducedMotion ? Infinity : Math.round(250 + i * 550 + opts.rand() * 450);
    agents[id] = {
      id,
      x,
      move: null,
      facing: i % 2 === 0 ? 1 : -1,
      action: 'idle',
      actionUntil: opts.now + initialHold,
      jumpKind: 'normal',
      jumpSeq: 0,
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
    floorWidth,
    spriteWidth,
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

function startJump(agent: AgentState, kind: JumpKind, now: number, limit: number): void {
  stopAtCurrent(agent, now, limit);
  agent.action = 'jump';
  agent.jumpKind = kind;
  agent.jumpSeq += 1;
  agent.chasePartner = null;
  agent.chaseRole = null;
  const dur = kind === 'double' ? 1050 : kind === 'stomp' ? 700 : kind === 'hop' ? 480 : 760;
  agent.actionUntil = now + dur;
}

function startChasePair(
  state: BrainState,
  runner: AgentState,
  chaser: AgentState,
  now: number,
  rand: () => number,
): void {
  const limit = maxX(state);
  const curR = agentX(runner, now, limit);
  const curC = agentX(chaser, now, limit);

  // Runner flees toward whichever side has more open floor.
  const spaceRight = limit - curR;
  const spaceLeft = curR;
  const dir: 1 | -1 = spaceRight >= spaceLeft ? 1 : -1;
  const runSpeed = walkSpeedPxPerSec(state, runner) * RUN_MULTIPLIER;
  const chaseSpeed = walkSpeedPxPerSec(state, chaser) * RUN_MULTIPLIER;
  const targetDist = range(rand, 120, 260);
  const runTo = clamp(curR + dir * targetDist, 0, limit);
  const chaseTo = clamp(runTo - dir * Math.min(state.spriteWidth * 1.05, Math.abs(runTo - curC)), 0, limit);

  const rMove = makeMove(curR, runTo, runSpeed, now, limit);
  const cMove = makeMove(curC, chaseTo, chaseSpeed, now, limit);
  if (!rMove && !cMove) {
    runner.action = 'idle';
    runner.actionUntil = now + 2000;
    return;
  }

  const endAt = now + Math.max(rMove?.durationMs ?? 0, cMove?.durationMs ?? 0, 1200);

  runner.x = curR;
  runner.move = rMove;
  runner.facing = runTo < curR ? -1 : 1;
  runner.action = 'chase';
  runner.actionUntil = endAt;
  runner.chasePartner = chaser.id;
  runner.chaseRole = 'runner';
  runner.bubble = false;

  chaser.x = curC;
  chaser.move = cMove;
  chaser.facing = chaseTo < curC ? -1 : 1;
  chaser.action = 'chase';
  chaser.actionUntil = endAt;
  chaser.chasePartner = runner.id;
  chaser.chaseRole = 'chaser';
  chaser.bubble = false;
}

function pickNextAction(state: BrainState, agent: AgentState, now: number, rand: () => number, biasWalk = false): void {
  const limit = maxX(state);
  stopAtCurrent(agent, now, limit);
  agent.chasePartner = null;
  agent.chaseRole = null;
  agent.bubble = false;

  if (state.reducedMotion || !agent.roam) {
    agent.action = 'idle';
    agent.actionUntil = Infinity;
    return;
  }

  // Weighted random choice: idle 28, walk 34, run 14, jump 10, sit 8, chase 6 (or biased toward walk after meeting).
  const roll = rand() * 100;
  let choice: 'idle' | 'walk' | 'run' | 'jump' | 'sit' | 'chase';
  if (biasWalk) {
    choice = roll < 75 ? 'walk' : roll < 90 ? 'run' : 'idle';
  } else if (roll < 28) {
    choice = 'idle';
  } else if (roll < 62) {
    choice = 'walk';
  } else if (roll < 76) {
    choice = 'run';
  } else if (roll < 86) {
    choice = 'jump';
  } else if (roll < 94) {
    choice = 'sit';
  } else {
    choice = 'chase';
  }

  if (choice === 'chase') {
    const candidates = AGENT_IDS.map((id) => state.agents[id]).filter(
      (other) => other.id !== agent.id && isCalmForChase(other),
    );
    if (candidates.length > 0 && limit > state.spriteWidth * 1.5) {
      const partner = candidates[Math.min(candidates.length - 1, Math.floor(rand() * candidates.length))];
      startChasePair(state, agent, partner, now, rand);
      return;
    }
    choice = 'walk';
  }

  if (choice === 'walk' || choice === 'run') {
    if (limit < 8) {
      choice = 'idle';
    } else {
      const isRun = choice === 'run';
      const durSec = isRun ? range(rand, 2.2, 4.2) : range(rand, 3.8, 6.5);
      const speed = walkSpeedPxPerSec(state, agent) * (isRun ? RUN_MULTIPLIER : 1);
      // Prefer moving away from edges so agents don't hug the wall.
      let dir: 1 | -1;
      if (agent.x <= state.spriteWidth * 0.5) dir = 1;
      else if (agent.x >= limit - state.spriteWidth * 0.5) dir = -1;
      else dir = rand() < 0.5 ? 1 : -1;

      const toX = clamp(agent.x + dir * speed * durSec, 0, limit);
      const mv = makeMove(agent.x, toX, speed, now, limit);
      if (!mv) {
        choice = 'idle';
      } else {
        agent.action = isRun ? 'run' : 'walk';
        agent.facing = dir;
        agent.move = mv;
        agent.actionUntil = now + mv.durationMs;

        // If this agent starts running and has a calm friend, the friend may chase it (vscode-pets style).
        if (isRun) {
          const friendId = state.friends[agent.id];
          if (friendId && rand() < 0.6) {
            const friend = state.agents[friendId];
            if (friend && isCalmForChase(friend)) {
              const curF = agentX(friend, now, limit);
              const chaseTo = clamp(toX - dir * state.spriteWidth, 0, limit);
              const fSpeed = walkSpeedPxPerSec(state, friend) * RUN_MULTIPLIER;
              const fMove = makeMove(curF, chaseTo, fSpeed, now, limit);
              if (fMove) {
                const endAt = now + Math.max(mv.durationMs, fMove.durationMs);
                agent.action = 'chase';
                agent.actionUntil = endAt;
                agent.chasePartner = friend.id;
                agent.chaseRole = 'runner';

                friend.x = curF;
                friend.move = fMove;
                friend.facing = chaseTo < curF ? -1 : 1;
                friend.action = 'chase';
                friend.actionUntil = endAt;
                friend.chasePartner = agent.id;
                friend.chaseRole = 'chaser';
              }
            }
          }
        }
        return;
      }
    }
  }

  if (choice === 'jump') {
    startJump(agent, 'normal', now, limit);
    return;
  }

  if (choice === 'sit') {
    const dur = Math.round(range(rand, 4_500, 7_000));
    agent.action = 'sit';
    agent.actionUntil = now + dur;
    if (agent.mood === 'neutral') {
      agent.mood = 'sleepy';
      agent.moodUntil = now + dur;
      agent.emote = 'zzz';
      agent.emoteUntil = now + dur;
    }
    return;
  }

  // Idle: stand and look around (occasionally flip facing).
  agent.action = 'idle';
  if (rand() < 0.5) agent.facing = agent.facing === 1 ? -1 : 1;
  agent.actionUntil = now + Math.round(range(rand, 3_800, 5_800));
}

function finishChase(state: BrainState, agent: AgentState, now: number, rand: () => number): void {
  const limit = maxX(state);
  const partner = agent.chasePartner ? state.agents[agent.chasePartner] : null;
  stopAtCurrent(agent, now, limit);
  agent.action = 'idle';
  agent.actionUntil = now + Math.round(range(rand, 2_500, 4_000));
  agent.mood = 'happy';
  agent.moodUntil = now + 5_000;
  agent.emote = 'sparkle';
  agent.emoteUntil = now + 3_000;
  agent.chasePartner = null;
  agent.chaseRole = null;

  if (partner && partner.chasePartner === agent.id) {
    stopAtCurrent(partner, now, limit);
    partner.action = 'idle';
    partner.actionUntil = now + Math.round(range(rand, 2_500, 4_000));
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
  const limit = maxX(state);
  const calm = AGENT_IDS.map((id) => state.agents[id]).filter(isCalmForGreeting);
  const greeted = new Set<AgentId>();

  for (let i = 0; i < calm.length; i++) {
    const a = calm[i];
    if (greeted.has(a.id)) continue;
    const xA = agentX(a, now, limit);

    for (let j = i + 1; j < calm.length; j++) {
      const b = calm[j];
      if (greeted.has(b.id)) continue;
      const key = pairKey(a.id, b.id);
      const last = state.friendCooldowns[key] ?? -Infinity;
      if (now - last < FRIEND_COOLDOWN_MS) continue;

      const xB = agentX(b, now, limit);
      if (Math.abs(xA - xB) < state.spriteWidth) {
        state.friendCooldowns[key] = now;
        state.friends[a.id] = b.id;
        state.friends[b.id] = a.id;

        stopAtCurrent(a, now, limit);
        stopAtCurrent(b, now, limit);
        a.facing = xB >= xA ? 1 : -1;
        b.facing = xA >= xB ? 1 : -1;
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
  const emote = MEETING_EMOTES[Math.min(MEETING_EMOTES.length - 1, Math.floor(rand() * MEETING_EMOTES.length))];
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

/** Gather all roaming agents to a meeting point, talk with emote bubbles for 10–15 s, then disperse. */
export function startMeeting(state: BrainState, now: number, rand: () => number): BrainState {
  const next = cloneState(state);
  const participants = AGENT_IDS.filter((id) => next.agents[id].roam);
  if (participants.length === 0) return next;

  next.userIdle = false;

  // Under reduced motion, never move x; only show meeting speech bubbles in place.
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

  const limit = maxX(next);
  // Sort by current x so agents take adjacent slots without tangling.
  const ordered = [...participants].sort((a, b) => agentX(next.agents[a], now, limit) - agentX(next.agents[b], now, limit));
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
    const curX = agentX(a, now, limit);
    const slotX = Math.round(clamp(centerX + (i - (n - 1) / 2) * step, 0, limit));
    slots[id] = slotX;

    const speed = walkSpeedPxPerSec(next, a) * MEETING_GATHER_MULTIPLIER;
    const mv = makeMove(curX, slotX, speed, now, limit);
    a.x = curX;
    a.move = mv;
    a.action = 'meeting';
    a.chasePartner = null;
    a.chaseRole = null;
    a.bubble = false;
    a.emote = null;
    a.emoteUntil = now;
    if (mv) {
      a.facing = slotX < curX ? -1 : 1;
      if (mv.durationMs > maxDur) maxDur = mv.durationMs;
    } else {
      a.x = slotX;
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
  const limit = maxX(state);

  if (m.phase === 'gather') {
    if (now >= m.talkStartAt) {
      m.phase = 'talk';
      m.participants.forEach((id, i) => {
        const a = state.agents[id];
        const slotX = clamp(m.slots[id] ?? a.x, 0, limit);
        a.x = slotX;
        a.move = null;
        a.facing = slotX < m.centerX ? 1 : slotX > m.centerX ? -1 : i % 2 === 0 ? 1 : -1;
      });
      assignMeetingSpeaker(state, now, rand);
    } else {
      // Participants who reached their spot early face the gathering center while waiting.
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
          pickNextAction(state, a, now, rand, true);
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
  const limit = maxX(state);
  state.userIdle = true;
  state.meeting = null;
  for (const id of AGENT_IDS) {
    const a = state.agents[id];
    if (!state.reducedMotion) {
      stopAtCurrent(a, now, limit);
      a.action = 'sit';
    } else {
      a.move = null;
      a.action = 'idle';
    }
    a.actionUntil = Infinity;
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

/** Advance expirations, moves, meetings, friendships, blinks and actions to `now`. */
export function step(state: BrainState, now: number, rand: () => number): BrainState {
  const next = cloneState(state);
  const limit = maxX(next);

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
      a.x = clamp(a.move.toX, 0, limit);
      a.move = null;
    } else if (!next.reducedMotion && a.move) {
      a.x = agentX(a, now, limit);
    }

    // Reset transient preview/poke jumps even for non-roaming agents.
    if (!a.roam && a.action === 'jump' && now >= a.actionUntil) {
      a.action = 'idle';
      a.actionUntil = Infinity;
    }

    // Random blink (~150 ms every 2–6 s) in neutral calm mood (skipped in reduced motion).
    if (next.reducedMotion || a.mood !== 'neutral' || !a.roam) {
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

  // 4. Friendship overlap greetings.
  checkFriendships(next, now);

  // 5. Decisions for roaming agents whose current action finished.
  for (const id of AGENT_IDS) {
    const a = next.agents[id];
    if (!a.roam) continue;
    if (now >= a.actionUntil) {
      if (a.action === 'chase') {
        finishChase(next, a, now, rand);
      } else {
        pickNextAction(next, a, now, rand);
      }
    }
  }

  return next;
}

/** App error reaction: target agent becomes sad, or angry + stomps if another error occurred within 30 s. */
export function onError(
  state: BrainState,
  target: AgentId | null,
  now: number,
  rand: () => number,
): BrainState {
  const next = cloneState(state);
  const limit = maxX(next);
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
    if (!next.reducedMotion && a.roam && !next.meeting) {
      startJump(a, 'stomp', now, limit);
    }
  } else {
    a.mood = 'sad';
    a.moodUntil = now + dur;
    a.emote = 'sweat';
    a.emoteUntil = now + dur;
  }

  return next;
}

/** App success reaction: target agent becomes excited (two jumps + sparkle), others become happy. */
export function onSuccess(
  state: BrainState,
  target: AgentId | null,
  now: number,
  rand: () => number,
): BrainState {
  const next = cloneState(state);
  const limit = maxX(next);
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
        startJump(a, 'double', now, limit);
      }
    } else {
      a.mood = 'happy';
      a.moodUntil = now + 5_500;
    }
  }
  return next;
}

/** Navigating to a labeling module: its agent runs toward the middle and becomes excited. */
export function onNavigate(state: BrainState, moduleId: string, now: number): BrainState {
  if (!isAgentId(moduleId)) return state;
  const next = cloneState(state);
  const limit = maxX(next);
  const a = next.agents[moduleId];
  next.userIdle = false;

  a.mood = 'excited';
  a.moodUntil = now + 6_000;
  a.emote = 'sparkle';
  a.emoteUntil = now + 4_500;
  a.bubble = false;
  a.blinking = false;

  if (next.reducedMotion || !a.roam || next.meeting) return next;

  const curX = agentX(a, now, limit);
  const midX = Math.round(limit / 2);
  const runSpeed = walkSpeedPxPerSec(next, a) * RUN_MULTIPLIER;
  const mv = makeMove(curX, midX, runSpeed, now, limit);
  if (mv && Math.abs(midX - curX) >= 12) {
    a.x = curX;
    a.move = mv;
    a.facing = midX < curX ? -1 : 1;
    a.action = 'run';
    a.actionUntil = now + mv.durationMs;
    a.chasePartner = null;
    a.chaseRole = null;
  } else {
    startJump(a, 'double', now, limit);
  }
  return next;
}

/** Direct pointer poke on an agent: happy + heart + hop; 4 pokes within 3 s → angry + anger + stomp. */
export function onPoke(state: BrainState, id: AgentId, now: number): BrainState {
  const next = cloneState(state);
  const limit = maxX(next);
  next.lastUserInputAt = now;
  if (next.userIdle) {
    // Waking by poke wakes everyone else gently too.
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
    if (!next.reducedMotion && !next.meeting) {
      startJump(a, 'stomp', now, limit);
    }
  } else {
    a.mood = 'happy';
    a.moodUntil = now + 5_000;
    a.emote = 'heart';
    a.emoteUntil = now + 2_500;
    if (!next.reducedMotion && !next.meeting) {
      startJump(a, 'hop', now, limit);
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

/** Explicitly set an agent's mood for `durationMs` (used by mood test buttons and debug hook). */
export function setMood(
  state: BrainState,
  id: AgentId,
  mood: Mood,
  durationMs: number,
  now: number,
): BrainState {
  const next = cloneState(state);
  const limit = maxX(next);
  const a = next.agents[id];
  next.userIdle = false;

  const until = mood === 'neutral' ? now : now + Math.max(0, durationMs);
  a.mood = mood;
  a.moodUntil = until;
  a.emote = MOOD_EMOTES[mood];
  a.emoteUntil = until;
  a.bubble = false;
  a.blinking = false;

  if (!next.reducedMotion && a.roam && !next.meeting) {
    if (mood === 'excited') startJump(a, 'double', now, limit);
    else if (mood === 'angry') startJump(a, 'stomp', now, limit);
    else if (mood === 'happy') startJump(a, 'hop', now, limit);
    else if (mood === 'sleepy') {
      stopAtCurrent(a, now, limit);
      a.action = 'sit';
      a.actionUntil = until;
    }
  }
  return next;
}

/** Update world dimensions, clamping all agent coordinates and active moves into bounds. */
export function resize(
  state: BrainState,
  floorWidth: number,
  spriteWidth: number,
  now: number,
  rtl: boolean = state.rtl,
): BrainState {
  const next = cloneState(state);
  next.floorWidth = Math.max(0, floorWidth);
  next.spriteWidth = Math.max(1, spriteWidth);
  next.rtl = rtl;
  const limit = maxX(next);

  if (next.reducedMotion) {
    const roamMap = {} as Record<AgentId, boolean>;
    for (const id of AGENT_IDS) roamMap[id] = next.agents[id].roam;
    const pos = reducedMotionPositions(next.floorWidth, next.spriteWidth, next.rtl, roamMap);
    for (const id of AGENT_IDS) {
      next.agents[id].x = pos[id];
      next.agents[id].move = null;
      next.agents[id].action = 'idle';
    }
    return next;
  }

  for (const id of AGENT_IDS) {
    const a = next.agents[id];
    const curX = clamp(agentX(a, now), 0, limit);
    a.x = curX;
    if (a.move) {
      const toX = clamp(a.move.toX, 0, limit);
      const remaining = Math.max(0, a.move.startMs + a.move.durationMs - now);
      if (Math.abs(toX - curX) < 0.5 || remaining <= 0) {
        a.x = toX;
        a.move = null;
      } else {
        a.move = { fromX: curX, toX, startMs: now, durationMs: remaining };
      }
    }
  }

  if (next.meeting) {
    next.meeting.centerX = clamp(next.meeting.centerX, 0, limit);
    for (const id of next.meeting.participants) {
      const s = next.meeting.slots[id];
      if (s !== undefined) next.meeting.slots[id] = clamp(s, 0, limit);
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
  const limit = maxX(next);
  const prevSpeed = next.speed;
  const prevReduced = next.reducedMotion;
  const prevRtl = next.rtl;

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
          stopAtCurrent(next.agents[id], now, limit);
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

  // Re-layout static row when entering reducedMotion or when rtl/roam changes in reducedMotion.
  if (next.reducedMotion && (!prevReduced || next.rtl !== prevRtl || roamChanged)) {
    const roamMap = {} as Record<AgentId, boolean>;
    for (const id of AGENT_IDS) roamMap[id] = next.agents[id].roam;
    const pos = reducedMotionPositions(next.floorWidth, next.spriteWidth, next.rtl, roamMap);
    for (const id of AGENT_IDS) {
      next.agents[id].x = pos[id];
      next.agents[id].move = null;
      next.agents[id].action = 'idle';
      next.agents[id].actionUntil = Infinity;
      next.agents[id].blinking = false;
    }
    if (next.meeting && next.meeting.phase === 'gather') {
      next.meeting = null;
    }
    return next;
  }

  // Leaving reducedMotion: wake agents into normal actions.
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

  // Speed changed: rescale active moves smoothly from current position.
  if (!next.reducedMotion && next.speed !== prevSpeed && prevSpeed > 0) {
    const ratio = prevSpeed / next.speed;
    for (const id of AGENT_IDS) {
      const a = next.agents[id];
      if (a.move) {
        const curX = agentX(a, now, limit);
        const rem = Math.max(0, a.move.startMs + a.move.durationMs - now);
        const nextDur = Math.max(120, Math.round(rem * ratio));
        a.x = curX;
        a.move = { fromX: curX, toX: a.move.toX, startMs: now, durationMs: nextDur };
        if (a.action === 'walk' || a.action === 'run') {
          a.actionUntil = now + nextDur;
        }
      }
    }
  }

  return next;
}

/** Return the earliest timestamp > `now` (or `now` if due) when `step()` should next run, or null if idle. */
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
      if (a.mood === 'neutral') {
        consider(a.blinking ? a.blinkEndAt : a.nextBlinkAt);
      }
    }
  }

  // Analytical crossing wakeup for calm roaming pairs so friendship hearts fire right as they overlap.
  if (!state.reducedMotion && !state.meeting && !state.userIdle) {
    const limit = maxX(state);
    const calm = AGENT_IDS.map((id) => state.agents[id]).filter(isCalmForGreeting);
    for (let i = 0; i < calm.length; i++) {
      const a = calm[i];
      const vA = a.move && a.move.durationMs > 0 ? (a.move.toX - a.move.fromX) / a.move.durationMs : 0;
      const xA = agentX(a, now, limit);
      const endA = a.move ? a.move.startMs + a.move.durationMs : a.actionUntil;
      for (let j = i + 1; j < calm.length; j++) {
        const b = calm[j];
        const vB = b.move && b.move.durationMs > 0 ? (b.move.toX - b.move.fromX) / b.move.durationMs : 0;
        if (Math.abs(vA - vB) < 1e-6) continue;
        const xB = agentX(b, now, limit);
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
