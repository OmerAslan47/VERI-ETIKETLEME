import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  agentWalkSpeed,
  AWAY_KEY,
  chooseTarget,
  computeRoutes,
  createBrain,
  EXIT_MAX_AWAY_MS,
  EXIT_MIN_AWAY_MS,
  fallMove,
  FLOOR_KEY,
  hopLanding,
  hopMove,
  MAX_HOP_DX_SPRITES,
  MAX_HOP_RISE_SPRITES,
  nextWakeAt,
  onError,
  onNavigate,
  onPoke,
  onSuccess,
  onUserActive,
  onUserIdle,
  planTravelTo,
  positionAt,
  routeSteps,
  setMood,
  startMeeting,
  step,
  surfaceMaxX,
  surfaceMinX,
  surfaceTopY,
  syncSurfaces,
  USER_IDLE_MS,
  walkOffEnd,
  type BrainState,
  type Move,
  type PathStep,
  type Surface,
} from './brain.ts';
import { AGENT_IDS, type AgentId } from './sprites.ts';

const SW = 24;
const W = 800;
const H = 560;
const FLOOR_TOP = H - SW;

function seededRand(seed = 42): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

// Sidebar-like staircase of links: each 70–80 px above the previous one, the top one (own area) 400 px above the floor.
const STAIRS: Surface[] = [
  { key: 'nav:s1', x0: 12, x1: 240, y: 480, owner: null, kind: 'text' },
  { key: 'nav:s2', x0: 12, x1: 240, y: 410, owner: null, kind: 'text' },
  { key: 'nav:s3', x0: 12, x1: 240, y: 340, owner: null, kind: 'text' },
  { key: 'nav:s4', x0: 12, x1: 240, y: 270, owner: null, kind: 'text' },
  { key: 'nav:s5', x0: 12, x1: 240, y: 200, owner: null, kind: 'text' },
  { key: 'nav:image-2d', x0: 12, x1: 240, y: 160, owner: 'image-2d', kind: 'text' },
];
// Main-area cards climbing to the audio agent's screen title.
const MAIN: Surface[] = [
  { key: 'card:1', x0: 300, x1: 700, y: 500, owner: null, kind: 'text' },
  { key: 'card:2', x0: 320, x1: 640, y: 430, owner: null, kind: 'text' },
  { key: 'title:audio', x0: 300, x1: 600, y: 360, owner: 'audio', kind: 'text' },
];
// High in the main area, far from every other perch: unreachable.
const FAR: Surface = { key: 'title:far', x0: 520, x1: 760, y: 90, owner: null, kind: 'text' };

function only(ids: readonly AgentId[]): Partial<Record<AgentId, boolean>> {
  return Object.fromEntries(AGENT_IDS.map((id) => [id, ids.includes(id)]));
}

function place(state: BrainState, id: AgentId, key: string, x: number): void {
  const s = state.surfaces.find((t) => t.key === key)!;
  const a = state.agents[id];
  a.surfaceKey = key;
  a.x = x;
  a.y = surfaceTopY(s, state.spriteWidth);
  a.move = null;
  a.action = 'idle';
}

function moveSig(m: Move | null): string {
  return m ? `${m.startMs}|${m.easing}|${m.fromX}|${m.fromY}|${m.toX}|${m.toY}` : '';
}

/** Event-driven simulation: step at every wake time; `onMove` sees every new move right after it starts. */
function simulate(
  start: BrainState,
  startNow: number,
  rand: () => number,
  done: (s: BrainState, now: number) => boolean,
  onMove: (s: BrainState, id: AgentId, m: Move) => void = () => {},
  maxIter = 4_000,
): { state: BrainState; now: number; finished: boolean } {
  let state = start;
  let now = startNow;
  const seen = Object.fromEntries(AGENT_IDS.map((id) => [id, moveSig(state.agents[id].move)])) as Record<AgentId, string>;
  for (let i = 0; i < maxIter; i++) {
    if (done(state, now)) return { state, now, finished: true };
    const wake = nextWakeAt(state, now);
    now = wake !== null ? Math.max(wake, now) : now + 500;
    state.lastUserInputAt = now;
    state = step(state, now, rand);
    for (const id of AGENT_IDS) {
      const sig = moveSig(state.agents[id].move);
      if (sig && sig !== seen[id]) onMove(state, id, state.agents[id].move!);
      seen[id] = sig;
    }
  }
  return { state, now, finished: done(state, now) };
}

function assertHopWithinLimits(m: Move, label: string): void {
  assert.ok(Math.abs(m.toX - m.fromX) <= MAX_HOP_DX_SPRITES * SW + 0.5, `${label}: hop dx ${m.toX - m.fromX}`);
  assert.ok(m.fromY - m.toY <= MAX_HOP_RISE_SPRITES * SW + 0.5, `${label}: hop rise ${m.fromY - m.toY}`);
}

function assertStepWithinLimits(state: BrainState, s: PathStep): void {
  const from = state.surfaces.find((t) => t.key === s.from)!;
  const to = state.surfaces.find((t) => t.key === s.to)!;
  assert.ok(from && to, `step ${s.from} -> ${s.to} uses known surfaces`);
  assert.ok(s.landX >= surfaceMinX(to) - 0.01 && s.landX <= surfaceMaxX(to, SW) + 0.01, `landX on ${s.to}`);
  if (s.kind === 'hop') {
    assert.ok(Math.abs(s.landX - s.takeoffX) <= MAX_HOP_DX_SPRITES * SW + 1e-6, `dx ${s.from}->${s.to}`);
    assert.ok(from.y - to.y <= MAX_HOP_RISE_SPRITES * SW + 1e-6, `rise ${s.from}->${s.to}`);
  } else {
    assert.ok(to.y > from.y, `fall ${s.from}->${s.to} goes down`);
  }
}

test('hop parabola: apex, t_up/t_down and positionAt match the closed form within 0.5 px', () => {
  const g = 60 * SW; // px/s²
  const m = hopMove(100, 400, 200, 300, 1_000, SW);
  const apexY = 300 - 0.75 * SW;
  const tUp = Math.sqrt((2 * (400 - apexY)) / g);
  const tDown = Math.sqrt((2 * (300 - apexY)) / g);
  const T = tUp + tDown;

  assert.ok(Math.abs(m.apexY - apexY) < 1e-9);
  assert.ok(Math.abs(m.tUpMs - tUp * 1000) < 1e-6);
  assert.ok(Math.abs(m.durationMs - T * 1000) < 1e-6);
  assert.equal(m.easing, 'hop');

  const closed = (t: number) => {
    const x = 100 + (100 * t) / T;
    const y = t <= tUp ? 400 - g * tUp * t + 0.5 * g * t * t : apexY + 0.5 * g * (t - tUp) ** 2;
    return { x, y };
  };
  for (const t of [0, 0.1 * T, 0.25 * T, tUp, 0.6 * T, 0.8 * T, 0.95 * T, T]) {
    const p = positionAt(m, 1_000 + t * 1000);
    const c = closed(t);
    assert.ok(Math.abs(p.x - c.x) <= 0.5, `x at t=${t.toFixed(3)}: ${p.x} vs ${c.x}`);
    assert.ok(Math.abs(p.y - c.y) <= 0.5, `y at t=${t.toFixed(3)}: ${p.y} vs ${c.y}`);
  }
  assert.ok(Math.abs(positionAt(m, 1_000 + tUp * 1000).y - apexY) <= 0.5, 'apex reached at t_up');

  const f = fallMove(50, 100, 60, 300, 0, SW)!;
  const Tf = Math.sqrt((2 * 200) / g);
  assert.ok(Math.abs(f.durationMs - Tf * 1000) < 1e-6);
  for (const t of [0, 0.3 * Tf, 0.7 * Tf, Tf]) {
    const p = positionAt(f, t * 1000);
    assert.ok(Math.abs(p.y - (100 + 0.5 * g * t * t)) <= 0.5, `fall y at ${t}`);
    assert.ok(Math.abs(p.x - (50 + (10 * t) / Tf)) <= 0.5, `fall x at ${t}`);
  }
  assert.equal(fallMove(0, 100, 0, 100, 0, SW), null);
});

test('hop edges obey 5 widths horizontally and 3.5 heights up; any drop is allowed', () => {
  const state = createBrain({ worldWidth: W, worldHeight: H, spriteWidth: SW, now: 0, rand: seededRand(1) });
  const a: Surface = { key: 'a', x0: 100, x1: 200, y: 300, owner: null, kind: 'text' };
  const near: Surface = { key: 'near', x0: 296, x1: 400, y: 216, owner: null, kind: 'text' }; // gap 120, rise 84
  const far: Surface = { key: 'far', x0: 297, x1: 400, y: 300, owner: null, kind: 'text' }; // gap 121
  const high: Surface = { key: 'high', x0: 120, x1: 220, y: 215, owner: null, kind: 'text' }; // rise 85
  const deep: Surface = { key: 'deep', x0: 120, x1: 220, y: 540, owner: null, kind: 'text' }; // 240 below

  assert.deepEqual(hopLanding(state, a, near, 150), { takeoffX: 176, landX: 296 });
  assert.equal(hopLanding(state, a, far, 150), null);
  assert.equal(hopLanding(state, a, high, 150), null);
  assert.deepEqual(hopLanding(state, a, deep, 150), { takeoffX: 150, landX: 150 }); // straight down
});

test('a target in the sidebar 400 px above the floor is reached by climbing hop by hop within limits', () => {
  const rand = seededRand(2026);
  let state = createBrain({
    worldWidth: W,
    worldHeight: H,
    spriteWidth: SW,
    surfaces: STAIRS,
    roam: only(['image-2d']),
    meetingsEnabled: false,
    now: 0,
    rand,
  });
  place(state, 'image-2d', FLOOR_KEY, 100);

  state = planTravelTo(state, 'image-2d', 'nav:image-2d', 0, rand);
  const plan = state.agents['image-2d'].path;
  assert.equal(state.agents['image-2d'].goalKey, 'nav:image-2d');
  assert.ok(plan.length >= 4, `expected several hops, got ${plan.length}`);
  assert.ok(plan.length <= 12);
  for (const s of plan) assertStepWithinLimits(state, s);

  const hops: Move[] = [];
  let minPathSeen = plan.length;
  const res = simulate(
    state,
    0,
    rand,
    (s) => {
      const a = s.agents['image-2d'];
      if (a.path.length < minPathSeen) minPathSeen = a.path.length;
      return a.surfaceKey === 'nav:image-2d' && a.travel === null;
    },
    (_s, id, m) => {
      if (id === 'image-2d' && m.easing === 'hop') hops.push(m);
      if (id === 'image-2d') assert.notEqual(m.easing, 'fall', 'climbing up should not fall');
    },
  );
  assert.ok(res.finished, 'agent reached its own sidebar link');
  assert.ok(hops.length >= 4, `hops used: ${hops.length}`);
  assert.equal(minPathSeen, 0, 'path count decremented down to 0 on arrival');
  hops.forEach((m, i) => assertHopWithinLimits(m, `hop ${i}`));
  assert.equal(res.state.agents['image-2d'].y, 160 - SW);
});

test('long free roaming: every hop and fall respects the limits and lands on a surface', () => {
  const rand = seededRand(123);
  let state = createBrain({
    worldWidth: W,
    worldHeight: H,
    spriteWidth: SW,
    surfaces: [...STAIRS, ...MAIN, FAR],
    speed: 1.4,
    now: 0,
    rand,
  });
  let hops = 0;
  let falls = 0;
  let perchedOnText = false;
  const res = simulate(
    state,
    0,
    rand,
    (_s, now) => now > 240_000,
    (s, id, m) => {
      const a = s.agents[id];
      if (a.surfaceKey === AWAY_KEY) return;
      const surf = s.surfaces.find((t) => t.key === a.surfaceKey);
      assert.ok(surf, `${id} on unknown surface ${a.surfaceKey}`);
      const minX = surfaceMinX(surf);
      const maxX = surfaceMaxX(surf, SW);
      if (m.easing === 'linear') {
        assert.ok(m.toX >= minX - SW / 2 - 0.5 && m.toX <= maxX + SW / 2 + 0.5, `${id} walk toX ${m.toX} on ${surf.key}`);
        return;
      }
      assert.ok(m.toX >= minX - 0.5 && m.toX <= maxX + 0.5, `${id} lands at x ${m.toX} outside ${surf.key}`);
      assert.equal(m.toY, surfaceTopY(surf, SW), `${id} lands on top of ${surf.key}`);
      if (m.easing === 'hop') {
        hops++;
        assertHopWithinLimits(m, `${id} -> ${surf.key}`);
      } else {
        falls++;
        const drift = agentWalkSpeed(s, a) * (m.durationMs / 1000);
        assert.ok(Math.abs(m.toX - m.fromX) <= drift + 0.5, `${id} fall drift ${m.toX - m.fromX} > ${drift}`);
        assert.ok(m.toY > m.fromY);
      }
      if (surf.kind === 'text') perchedOnText = true;
    },
    20_000,
  );
  state = res.state;
  assert.ok(hops > 10, `hops observed: ${hops}`);
  assert.ok(falls > 0 || hops > 20, `falls observed: ${falls}`);
  assert.ok(perchedOnText);
  for (const id of AGENT_IDS) assert.notEqual(state.agents[id].surfaceKey, 'title:far', `${id} reached the unreachable title`);
});

test('an unreachable target is replaced by another reachable target', () => {
  const rand = seededRand(9);
  let state = createBrain({
    worldWidth: W,
    worldHeight: H,
    spriteWidth: SW,
    surfaces: [...STAIRS, FAR],
    roam: only(['image-2d']),
    now: 0,
    rand,
  });
  place(state, 'image-2d', FLOOR_KEY, 100);
  const a0 = state.agents['image-2d'];
  assert.equal(routeSteps(computeRoutes(state, FLOOR_KEY, 100, agentWalkSpeed(state, a0)), 'title:far'), null);

  state = planTravelTo(state, 'image-2d', 'title:far', 0, rand);
  const a = state.agents['image-2d'];
  assert.notEqual(a.goalKey, 'title:far');
  assert.ok(a.travel !== null || a.action !== 'idle', 'agent started another plan');
  for (const s of a.path) assertStepWithinLimits(state, s);
});

test('walking off the end of a surface falls onto the surface below', () => {
  const rand = seededRand(4);
  const shelf: Surface = { key: 'shelf', x0: 300, x1: 420, y: 300, owner: null, kind: 'text' };
  const below: Surface = { key: 'below', x0: 280, x1: 520, y: 420, owner: null, kind: 'text' };
  let state = createBrain({
    worldWidth: W,
    worldHeight: H,
    spriteWidth: SW,
    surfaces: [shelf, below],
    roam: only(['audio']),
    meetingsEnabled: false,
    now: 0,
    rand,
  });
  place(state, 'audio', 'shelf', 340);

  state = walkOffEnd(state, 'audio', 'right', 1_000, rand);
  const a = state.agents.audio;
  assert.equal(a.path.length, 1);
  assert.equal(a.path[0].kind, 'fall');
  assert.equal(a.path[0].to, 'below');
  assert.equal(a.travel, 'walk');

  let fall: Move | null = null;
  const res = simulate(
    state,
    1_000,
    rand,
    (s) => s.agents.audio.surfaceKey === 'below' && s.agents.audio.move === null && s.agents.audio.travel === null,
    (_s, id, m) => {
      if (id === 'audio' && m.easing === 'fall') fall = m;
    },
  );
  assert.ok(res.finished);
  const f = fall as Move | null;
  assert.ok(f, 'a free fall happened');
  const edgeX = 420 - SW + SW / 2;
  assert.equal(f.fromX, edgeX);
  assert.equal(f.fromY, 300 - SW);
  assert.equal(f.toY, 420 - SW);
  assert.ok(Math.abs(f.durationMs - Math.sqrt((2 * 120) / (60 * SW)) * 1000) < 1e-6);
  assert.equal(res.state.agents.audio.y, 420 - SW);
});

test('agent falls onto the surface below when its surface disappears', () => {
  const rand = seededRand(88);
  const shelf: Surface = { key: 'shelf', x0: 300, x1: 420, y: 300, owner: null, kind: 'text' };
  const below: Surface = { key: 'below', x0: 280, x1: 520, y: 420, owner: null, kind: 'text' };
  let state = createBrain({ worldWidth: W, worldHeight: H, spriteWidth: SW, surfaces: [shelf, below], now: 0, rand });
  place(state, 'audio', 'shelf', 340);

  state = syncSurfaces(state, [below], W, H, SW, 1_000);
  const a = state.agents.audio;
  assert.equal(a.action, 'fall');
  assert.equal(a.surfaceKey, 'below');
  assert.ok(a.move);
  assert.equal(a.move.easing, 'fall');
  assert.equal(a.move.toY, 420 - SW);
  assert.ok(Math.abs(a.move.durationMs - Math.sqrt((2 * 120) / (60 * SW)) * 1000) < 1e-6);

  state = syncSurfaces(state, [], W, H, SW, 1_100); // the lower surface scrolls away too: fall to the floor
  assert.equal(state.agents.audio.surfaceKey, FLOOR_KEY);
  assert.equal(state.agents.audio.move?.toY, FLOOR_TOP);
});

test('scroll keeps the relative x on a visible surface and snaps y with no transition', () => {
  const rand = seededRand(55);
  const initial: Surface[] = [{ key: 'card:1', x0: 300, x1: 500, y: 280, owner: null, kind: 'text' }];
  let state = createBrain({ worldWidth: W, worldHeight: H, spriteWidth: SW, surfaces: initial, now: 0, rand });
  const v = state.agents.video;
  v.surfaceKey = 'card:1';
  v.x = 388; // span 300..476 -> rel 0.5
  v.y = 256;
  v.move = { fromX: 388, fromY: 256, toX: 460, toY: 256, startMs: 0, durationMs: 4000, easing: 'linear', apexY: 256, tUpMs: 0, g: 0 };
  v.action = 'walk';

  const scrolled: Surface[] = [{ key: 'card:1', x0: 280, x1: 420, y: 180, owner: null, kind: 'text' }];
  state = syncSurfaces(state, scrolled, W, H, SW, 0);
  const a = state.agents.video;
  assert.equal(a.move, null);
  assert.equal(a.y, 180 - SW);
  assert.equal(a.x, 280 + Math.round(0.5 * (420 - SW - 280)));
});

test('a meeting brings every roaming agent down to the floor near the gathering point', () => {
  const rand = seededRand(99);
  let state = createBrain({
    worldWidth: W,
    worldHeight: H,
    spriteWidth: SW,
    surfaces: [...STAIRS, ...MAIN],
    roam: { 'text-multimodal': false },
    now: 0,
    rand,
  });
  place(state, 'image-2d', 'nav:s3', 100);
  place(state, 'audio', 'card:2', 400);
  const pc = state.agents['pointcloud-3d'];
  pc.surfaceKey = AWAY_KEY;
  pc.action = 'exit';
  pc.exitPhase = 'away';
  pc.awaySide = 'left';
  pc.x = -32;
  pc.y = FLOOR_TOP;
  place(state, 'video', FLOOR_KEY, 760);
  const nonRoamingX = state.agents['text-multimodal'].x;

  state = startMeeting(state, 1_000, rand);
  assert.equal(state.meeting?.phase, 'gather');
  const res = simulate(
    state,
    1_000,
    rand,
    (s) => s.meeting?.phase === 'talk',
    (_s, id, m) => {
      if (m.easing !== 'linear') {
        assert.ok(m.toY >= m.fromY - 0.5, `${id} went up while gathering`);
        if (m.easing === 'hop') assertHopWithinLimits(m, `${id} gather hop`);
      }
    },
  );
  assert.ok(res.finished, 'meeting reached the talk phase');
  state = res.state;
  const centerX = state.meeting!.centerX;
  for (const id of AGENT_IDS.filter((x) => x !== 'text-multimodal')) {
    const a = state.agents[id];
    assert.equal(a.surfaceKey, FLOOR_KEY);
    assert.equal(a.move, null);
    assert.equal(a.y, FLOOR_TOP);
    assert.ok(Math.abs(a.x - centerX) <= 3 * SW, `${id} at ${a.x}, center ${centerX}`);
  }
  assert.equal(state.agents['text-multimodal'].x, nonRoamingX);
  state = step(state, state.meeting!.endAt, rand);
  assert.equal(state.meeting, null);
});

test('reduced motion never moves any agent across steps, events, surfaces and meetings', () => {
  const rand = seededRand(7);
  let state = createBrain({
    worldWidth: W,
    worldHeight: H,
    spriteWidth: SW,
    surfaces: [...STAIRS, ...MAIN],
    reducedMotion: true,
    now: 0,
    rand,
  });
  const initial = Object.fromEntries(AGENT_IDS.map((id) => [id, { x: state.agents[id].x, y: state.agents[id].y }]));
  let now = 0;
  state = onNavigate(state, 'audio', (now += 100), rand);
  state = onPoke(state, 'image-2d', (now += 100));
  state = onError(state, 'video', (now += 100), rand);
  state = onError(state, 'video', (now += 500), rand);
  state = onSuccess(state, 'image-2d', (now += 100), rand);
  state = planTravelTo(state, 'image-2d', 'nav:image-2d', (now += 100), rand);
  state = startMeeting(state, (now += 100), rand);
  for (let i = 0; i < 40; i++) {
    now += 1_500;
    state = step(state, now, rand);
    for (const id of AGENT_IDS) {
      const a = state.agents[id];
      assert.equal(a.move, null, `${id} moved`);
      assert.equal(a.x, initial[id].x);
      assert.equal(a.y, initial[id].y);
      assert.equal(a.action, 'idle');
      assert.equal(a.path.length, 0);
    }
  }
});

test('own-surface preference (~30/40/20/10) over reachable targets, no exit during a mood or meeting', () => {
  const rand = seededRand(2026);
  const surfaces: Surface[] = [
    { key: 'nav:image-2d', x0: 12, x1: 240, y: 500, owner: 'image-2d', kind: 'text' },
    { key: 'p:1', x0: 300, x1: 500, y: 500, owner: null, kind: 'text' },
  ];
  const state = createBrain({ worldWidth: W, worldHeight: H, spriteWidth: SW, surfaces, now: 0, rand });
  place(state, 'image-2d', FLOOR_KEY, 100);
  const agent = state.agents['image-2d'];
  const counts = { own: 0, text: 0, floor: 0, exit: 0 };
  const N = 4_000;
  for (let i = 0; i < N; i++) {
    const c = chooseTarget(state, agent, rand);
    if (c.kind === 'exit') counts.exit++;
    else if (c.surface.kind === 'floor') counts.floor++;
    else if (c.surface.owner === agent.id) counts.own++;
    else counts.text++;
  }
  assert.ok(Math.abs(counts.own / N - 0.3) < 0.03, `own ${counts.own / N}`);
  assert.ok(Math.abs(counts.text / N - 0.4) < 0.03, `text ${counts.text / N}`);
  assert.ok(Math.abs(counts.floor / N - 0.2) < 0.03, `floor ${counts.floor / N}`);
  assert.ok(Math.abs(counts.exit / N - 0.1) < 0.025, `exit ${counts.exit / N}`);

  const moody = setMood(state, 'image-2d', 'sad', 6_000, 100);
  for (let i = 0; i < 300; i++) assert.notEqual(chooseTarget(moody, moody.agents['image-2d'], rand).kind, 'exit');
  const meeting = startMeeting(state, 100, rand);
  for (let i = 0; i < 300; i++) assert.notEqual(chooseTarget(meeting, meeting.agents['image-2d'], rand).kind, 'exit');
});

test('exit walks off the window edge along the floor, stays away 3–8 s and walks back in', () => {
  const rand = seededRand(77);
  let state = createBrain({ worldWidth: W, worldHeight: H, spriteWidth: SW, surfaces: STAIRS, meetingsEnabled: false, now: 0, rand });
  let exitedId: AgentId | null = null;
  const res = simulate(
    state,
    0,
    rand,
    (s) => {
      exitedId = AGENT_IDS.find((id) => s.agents[id].exitPhase === 'leaving') ?? null;
      return exitedId !== null;
    },
    () => {},
    20_000,
  );
  assert.ok(res.finished && exitedId, 'an agent started to exit');
  state = res.state;
  const id = exitedId as AgentId;
  const leaving = state.agents[id];
  assert.equal(leaving.surfaceKey, AWAY_KEY);
  assert.ok(leaving.move);
  assert.equal(leaving.move.easing, 'linear');
  assert.equal(leaving.move.fromY, FLOOR_TOP);
  assert.equal(leaving.move.toY, FLOOR_TOP);
  assert.ok(leaving.move.toX < 0 || leaving.move.toX > W);

  const awayAt = leaving.actionUntil;
  state.lastUserInputAt = awayAt;
  state = step(state, awayAt, rand);
  const away = state.agents[id];
  assert.equal(away.exitPhase, 'away');
  const awayDur = away.actionUntil - awayAt;
  assert.ok(awayDur >= EXIT_MIN_AWAY_MS && awayDur <= EXIT_MAX_AWAY_MS, `away ${awayDur}`);

  const backAt = away.actionUntil;
  state.lastUserInputAt = backAt;
  state = step(state, backAt, rand);
  const back = state.agents[id];
  assert.equal(back.surfaceKey, FLOOR_KEY);
  assert.ok(back.move);
  assert.equal(back.move.easing, 'linear');
  assert.equal(back.move.fromY, FLOOR_TOP);
  assert.ok(back.move.fromX < 0 || back.move.fromX > W - SW);
  assert.ok(back.move.toX >= 0 && back.move.toX <= W - SW);
});

test('error: sad and climbing to its own surface; a second error within 30 s makes it angry and stomp', () => {
  const rand = seededRand(5);
  let state = createBrain({ worldWidth: W, worldHeight: H, spriteWidth: SW, surfaces: STAIRS, roam: only(['image-2d']), now: 1_000, rand });
  place(state, 'image-2d', FLOOR_KEY, 100);

  state = onError(state, 'image-2d', 2_000, rand);
  let a = state.agents['image-2d'];
  assert.equal(a.mood, 'sad');
  assert.equal(a.emote, 'sweat');
  assert.equal(a.goalKey, 'nav:image-2d');
  assert.ok(a.path.length >= 4);
  for (const s of a.path) assertStepWithinLimits(state, s);

  state = onError(state, 'image-2d', 2_001, rand);
  a = state.agents['image-2d'];
  assert.equal(a.mood, 'angry');
  assert.equal(a.emote, 'anger');
  assert.ok(a.landJump === 'stomp' || (a.action === 'jump' && a.jumpKind === 'stomp'));

  state = onError(state, 'image-2d', 50_000, rand);
  assert.equal(state.agents['image-2d'].mood, 'sad');
  assert.equal(state.agents['image-2d'].emote, 'sweat');
});

test('success: excited target climbs to its own surface and double-jumps there; others are happy', () => {
  const rand = seededRand(11);
  let state = createBrain({
    worldWidth: W,
    worldHeight: H,
    spriteWidth: SW,
    surfaces: STAIRS,
    roam: only(['image-2d']),
    meetingsEnabled: false,
    now: 0,
    rand,
  });
  place(state, 'image-2d', FLOOR_KEY, 100);
  state = onSuccess(state, 'image-2d', 1_000, rand);
  const a = state.agents['image-2d'];
  assert.equal(a.mood, 'excited');
  assert.equal(a.emote, 'sparkle');
  assert.equal(a.goalKey, 'nav:image-2d');
  assert.equal(a.landJump, 'double');
  for (const id of AGENT_IDS) if (id !== 'image-2d') assert.equal(state.agents[id].mood, 'happy');

  const res = simulate(state, 1_000, rand, (s) => s.agents['image-2d'].action === 'jump');
  assert.ok(res.finished);
  assert.equal(res.state.agents['image-2d'].jumpKind, 'double');
  assert.equal(res.state.agents['image-2d'].surfaceKey, 'nav:image-2d');
});

test('poking makes an agent happy + heart + hop; 4 pokes within 3 s make it angry', () => {
  const rand = seededRand(13);
  let state = createBrain({ worldWidth: W, worldHeight: H, spriteWidth: SW, now: 0, rand });
  state = onPoke(state, 'video', 1_000);
  assert.equal(state.agents.video.mood, 'happy');
  assert.equal(state.agents.video.emote, 'heart');
  assert.equal(state.agents.video.action, 'jump');
  assert.equal(state.agents.video.jumpKind, 'hop');
  state = onPoke(state, 'video', 1_500);
  state = onPoke(state, 'video', 2_000);
  assert.equal(state.agents.video.mood, 'happy');
  state = onPoke(state, 'video', 2_800);
  assert.equal(state.agents.video.mood, 'angry');
  assert.equal(state.agents.video.emote, 'anger');
  assert.equal(state.agents.video.jumpKind, 'stomp');
});

test('user idle for 90 s makes all agents sleepy; input wakes them surprised then neutral', () => {
  const rand = seededRand(17);
  let state = createBrain({ worldWidth: W, worldHeight: H, spriteWidth: SW, now: 0, rand });
  state = step(state, USER_IDLE_MS, rand);
  assert.equal(state.userIdle, true);
  for (const id of AGENT_IDS) {
    assert.equal(state.agents[id].mood, 'sleepy');
    assert.equal(state.agents[id].action, 'sit');
    assert.equal(state.agents[id].emote, 'zzz');
  }
  state = onUserActive(state, USER_IDLE_MS + 5_000, rand);
  for (const id of AGENT_IDS) assert.equal(state.agents[id].mood, 'surprised');
  state = step(state, USER_IDLE_MS + 7_500, rand);
  for (const id of AGENT_IDS) {
    assert.equal(state.agents[id].mood, 'neutral');
    assert.equal(state.agents[id].emote, null);
  }
  state = onUserIdle(state, USER_IDLE_MS + 10_000);
  assert.equal(state.agents['image-2d'].mood, 'sleepy');
});

test('moods expire and friendship triggers only for calm agents overlapping on the same surface', () => {
  const rand = seededRand(31);
  let state = createBrain({ worldWidth: W, worldHeight: H, spriteWidth: SW, surfaces: MAIN, now: 100_000, rand });
  place(state, 'image-2d', 'card:1', 350);
  place(state, 'audio', 'card:2', 350);
  place(state, 'pointcloud-3d', FLOOR_KEY, 0);
  place(state, 'video', FLOOR_KEY, 500);
  place(state, 'text-multimodal', FLOOR_KEY, 700);
  for (const id of AGENT_IDS) state.agents[id].actionUntil = 120_000;

  state = step(state, 100_500, rand);
  assert.equal(state.agents['image-2d'].emote, null);
  assert.equal(state.agents.audio.emote, null);

  place(state, 'audio', 'card:1', 365);
  state.agents.audio.actionUntil = 120_000;
  state = step(state, 100_600, rand);
  assert.equal(state.agents['image-2d'].emote, 'heart');
  assert.equal(state.agents.audio.emote, 'heart');

  state = setMood(state, 'pointcloud-3d', 'surprised', 6_000, 101_000);
  state = step(state, 107_100, rand);
  assert.equal(state.agents['pointcloud-3d'].mood, 'neutral');
  assert.equal(state.agents['pointcloud-3d'].emote, null);
});
