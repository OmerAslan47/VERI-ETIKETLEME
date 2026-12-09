import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  agentPos,
  AWAY_KEY,
  chooseTarget,
  createBrain,
  EXIT_MAX_AWAY_MS,
  EXIT_MIN_AWAY_MS,
  FLOOR_KEY,
  nextWakeAt,
  onError,
  onNavigate,
  onPoke,
  onSuccess,
  onUserActive,
  onUserIdle,
  positionAt,
  setMood,
  startMeeting,
  step,
  surfaceMaxX,
  surfaceMinX,
  surfaceTag,
  surfaceTopY,
  syncSurfaces,
  USER_IDLE_MS,
  type Surface,
} from './brain.ts';
import { AGENT_IDS } from './sprites.ts';

function seededRand(seed = 42): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function sampleSurfaces(): Surface[] {
  return [
    { key: 'nav:image-2d', x0: 12, x1: 240, y: 100, owner: 'image-2d', kind: 'text' },
    { key: 'nav:audio', x0: 12, x1: 240, y: 150, owner: 'audio', kind: 'text' },
    { key: 'title:image-2d', x0: 300, x1: 680, y: 80, owner: 'image-2d', kind: 'text' },
    { key: 'card:1', x0: 300, x1: 720, y: 200, owner: null, kind: 'text' },
    { key: 'card:2', x0: 300, x1: 720, y: 340, owner: null, kind: 'text' },
    { key: 'btn:1', x0: 320, x1: 480, y: 440, owner: null, kind: 'text' },
  ];
}

test('positionAt linearly interpolates (x, y) and clamps move endpoints', () => {
  const mv = { fromX: 100, fromY: 400, toX: 300, toY: 200, startMs: 1000, durationMs: 2000, easing: 'hop' as const };
  assert.deepEqual(positionAt(mv, 500), { x: 100, y: 400 });
  assert.deepEqual(positionAt(mv, 1000), { x: 100, y: 400 });
  assert.deepEqual(positionAt(mv, 2000), { x: 200, y: 300 });
  assert.deepEqual(positionAt(mv, 3000), { x: 300, y: 200 });
  assert.deepEqual(positionAt(mv, 5000), { x: 300, y: 200 });
});

test('reduced motion never moves any agent across steps, events, surfaces and meetings', () => {
  const rand = seededRand(7);
  let state = createBrain({
    worldWidth: 800,
    worldHeight: 560,
    spriteWidth: 32,
    surfaces: sampleSurfaces(),
    reducedMotion: true,
    now: 0,
    rand,
  });

  const initialPos = Object.fromEntries(AGENT_IDS.map((id) => [id, { x: state.agents[id].x, y: state.agents[id].y }]));
  let now = 0;

  state = onNavigate(state, 'audio', (now += 100), rand);
  state = onPoke(state, 'image-2d', (now += 100));
  state = onError(state, 'video', (now += 100), rand);
  state = onError(state, 'video', (now += 500), rand);
  state = onSuccess(state, 'pointcloud-3d', (now += 100), rand);
  state = startMeeting(state, (now += 100), rand);

  for (let i = 0; i < 40; i++) {
    now += 1_500;
    state = step(state, now, rand);
    for (const id of AGENT_IDS) {
      const a = state.agents[id];
      assert.equal(a.move, null, `${id} should have no move in reduced motion`);
      assert.equal(a.x, initialPos[id].x, `${id} x changed in reduced motion`);
      assert.equal(a.y, initialPos[id].y, `${id} y changed in reduced motion`);
      assert.equal(a.action, 'idle', `${id} action should remain idle in reduced motion`);
    }
  }
});

test('targets always land inside a surface, and off-screen targets occur only during exit', () => {
  const rand = seededRand(123);
  const spriteWidth = 32;
  let state = createBrain({
    worldWidth: 800,
    worldHeight: 560,
    spriteWidth,
    surfaces: sampleSurfaces(),
    speed: 1.4,
    now: 0,
    rand,
  });

  let now = 0;
  let sawTextPerch = false;
  let sawOwnPerch = false;
  let sawExit = false;

  for (let i = 0; i < 240; i++) {
    const wake = nextWakeAt(state, now);
    now = wake !== null && wake > now ? Math.min(wake, now + 1_500) : now + 1_000;
    state.lastUserInputAt = now;
    state = step(state, now, rand);

    for (const id of AGENT_IDS) {
      const a = state.agents[id];
      const tag = surfaceTag(state, a);
      if (tag === 'text') sawTextPerch = true;
      if (tag === 'own') sawOwnPerch = true;
      if (a.action === 'exit') {
        sawExit = true;
        assert.equal(tag, 'away');
        continue;
      }

      const surf = state.surfaces.find((s) => s.key === a.surfaceKey);
      assert.ok(surf, `${id} surfaceKey=${a.surfaceKey} missing for action=${a.action}`);
      const minX = surfaceMinX(surf);
      const maxX = surfaceMaxX(surf, spriteWidth);
      const topY = surfaceTopY(surf, spriteWidth);

      if (a.move) {
        assert.ok(
          a.move.toX >= minX && a.move.toX <= maxX,
          `${id} move.toX=${a.move.toX} outside [${minX}, ${maxX}] on ${surf.key}`,
        );
        assert.equal(a.move.toY, topY, `${id} move.toY=${a.move.toY} != surface topY ${topY}`);
      } else {
        assert.ok(a.x >= minX && a.x <= maxX, `${id} x=${a.x} outside [${minX}, ${maxX}] on ${surf.key}`);
        assert.equal(a.y, topY, `${id} y=${a.y} != surface topY ${topY}`);
      }
    }
  }

  assert.ok(sawTextPerch, 'agents should perch on text surfaces');
  assert.ok(sawOwnPerch, 'agents should perch on their own surfaces');
  assert.ok(sawExit, 'agents should occasionally exit off-screen');
});

test('own-surface preference (~30% own, ~40% other text, ~20% floor, ~10% exit) and no exit during mood/meeting', () => {
  const rand = seededRand(2026);
  const state = createBrain({
    worldWidth: 800,
    worldHeight: 560,
    spriteWidth: 32,
    surfaces: sampleSurfaces(),
    now: 0,
    rand,
  });

  const agent = state.agents['image-2d'];
  const counts = { own: 0, text: 0, floor: 0, exit: 0 };
  const N = 4_000;
  for (let i = 0; i < N; i++) {
    const choice = chooseTarget(state, agent, rand);
    if (choice.kind === 'exit') counts.exit++;
    else if (choice.surface.kind === 'floor') counts.floor++;
    else if (choice.surface.owner === agent.id) counts.own++;
    else counts.text++;
  }

  assert.ok(Math.abs(counts.own / N - 0.3) < 0.03, `own ratio=${counts.own / N}`);
  assert.ok(Math.abs(counts.text / N - 0.4) < 0.03, `text ratio=${counts.text / N}`);
  assert.ok(Math.abs(counts.floor / N - 0.2) < 0.03, `floor ratio=${counts.floor / N}`);
  assert.ok(Math.abs(counts.exit / N - 0.1) < 0.025, `exit ratio=${counts.exit / N}`);

  // Mood reaction suppresses exit completely.
  const moody = setMood(state, 'image-2d', 'sad', 6_000, 100);
  for (let i = 0; i < 500; i++) {
    assert.notEqual(chooseTarget(moody, moody.agents['image-2d'], rand).kind, 'exit');
  }

  // Active meeting suppresses exit completely.
  const inMeeting = startMeeting(state, 100, rand);
  for (let i = 0; i < 500; i++) {
    assert.notEqual(chooseTarget(inMeeting, inMeeting.agents['image-2d'], rand).kind, 'exit');
  }
});

test('exit leaves window edge, stays away 3-8 s, and re-enters onto floor or a visible surface', () => {
  const rand = seededRand(77);
  const spriteWidth = 32;
  let state = createBrain({
    worldWidth: 800,
    worldHeight: 560,
    spriteWidth,
    surfaces: sampleSurfaces(),
    now: 0,
    rand,
  });

  // Drive simulation until an agent starts exiting.
  let now = 0;
  let exitedId: (typeof AGENT_IDS)[number] | null = null;
  for (let i = 0; i < 400 && !exitedId; i++) {
    const wake = nextWakeAt(state, now);
    now = wake !== null && wake > now ? wake : now + 500;
    state.lastUserInputAt = now;
    state = step(state, now, rand);
    for (const id of AGENT_IDS) {
      if (state.agents[id].action === 'exit' && state.agents[id].exitPhase === 'leaving') {
        exitedId = id;
        break;
      }
    }
  }
  assert.ok(exitedId, 'expected an agent to initiate exit');
  const leaving = state.agents[exitedId];
  assert.equal(leaving.surfaceKey, AWAY_KEY);
  assert.ok(leaving.move && (leaving.move.toX < 0 || leaving.move.toX > state.worldWidth));

  // Advance to end of leaving -> enters 'away' phase for 3-8 s.
  const awayStart = leaving.actionUntil;
  state.lastUserInputAt = awayStart;
  state = step(state, awayStart, rand);
  const awayAgent = state.agents[exitedId];
  assert.equal(awayAgent.action, 'exit');
  assert.equal(awayAgent.exitPhase, 'away');
  assert.equal(awayAgent.move, null);
  const awayDur = awayAgent.actionUntil - awayStart;
  assert.ok(awayDur >= EXIT_MIN_AWAY_MS && awayDur <= EXIT_MAX_AWAY_MS, `awayDur=${awayDur}`);

  // Advance to end of away -> re-enters from an edge onto floor or a text surface.
  const reentryAt = awayAgent.actionUntil;
  state.lastUserInputAt = reentryAt;
  state = step(state, reentryAt, rand);
  const back = state.agents[exitedId];
  assert.notEqual(back.action, 'exit');
  assert.notEqual(back.surfaceKey, AWAY_KEY);
  const surf = state.surfaces.find((s) => s.key === back.surfaceKey);
  assert.ok(surf, 're-entered agent must target a valid surface');
  assert.ok(back.move);
  assert.ok(back.move.toX >= surfaceMinX(surf) && back.move.toX <= surfaceMaxX(surf, spriteWidth));
  assert.equal(back.move.toY, surfaceTopY(surf, spriteWidth));
});

test('agent falls to the floor when its surface disappears', () => {
  const rand = seededRand(88);
  const spriteWidth = 32;
  const surfaces = sampleSurfaces();
  let state = createBrain({
    worldWidth: 800,
    worldHeight: 560,
    spriteWidth,
    surfaces,
    now: 0,
    rand,
  });

  // Place audio perched on card:1 (y=200 -> agent y=168).
  state.agents.audio.surfaceKey = 'card:1';
  state.agents.audio.x = 420;
  state.agents.audio.y = 168;
  state.agents.audio.surfaceRelX = 0.3;
  state.agents.audio.move = null;
  state.agents.audio.action = 'idle';

  // Remove card:1 (e.g. scrolled out of view).
  const remaining = surfaces.filter((s) => s.key !== 'card:1');
  state = syncSurfaces(state, remaining, 800, 560, spriteWidth, 1_000);

  const a = state.agents.audio;
  assert.equal(a.action, 'fall');
  assert.equal(a.surfaceKey, FLOOR_KEY);
  assert.ok(a.move);
  assert.equal(a.move.easing, 'fall');
  assert.equal(a.move.toY, 560 - spriteWidth);

  // After fall finishes, agent rests on the floor.
  state = step(state, a.actionUntil, rand);
  assert.equal(state.agents.audio.y, 560 - spriteWidth);
  assert.equal(state.agents.audio.surfaceKey, FLOOR_KEY);
});

test('scroll preserves relative x on a visible surface and snaps y with no transition', () => {
  const rand = seededRand(55);
  const spriteWidth = 32;
  const initial: Surface[] = [{ key: 'card:1', x0: 300, x1: 500, y: 280, owner: null, kind: 'text' }];
  let state = createBrain({
    worldWidth: 800,
    worldHeight: 560,
    spriteWidth,
    surfaces: initial,
    now: 0,
    rand,
  });

  // Grounded midpoint: span = 500 - 32 - 300 = 168 -> x = 384 (rel = 0.5), y = 248.
  state.agents.video.surfaceKey = 'card:1';
  state.agents.video.x = 384;
  state.agents.video.y = 248;
  state.agents.video.surfaceRelX = 0.5;
  state.agents.video.move = { fromX: 384, fromY: 248, toX: 468, toY: 248, startMs: 0, durationMs: 4000, easing: 'linear' };
  state.agents.video.action = 'walk';

  // At t=0, scrolled up 100 px and card narrowed slightly (x0=280, x1=420, span=108 -> rel 0.5 = 334, y=180-32=148).
  const scrolled: Surface[] = [{ key: 'card:1', x0: 280, x1: 420, y: 180, owner: null, kind: 'text' }];
  state = syncSurfaces(state, scrolled, 800, 560, spriteWidth, 0);

  const v = state.agents.video;
  assert.equal(v.surfaceKey, 'card:1');
  assert.equal(v.move, null, 'scroll must snap with no CSS transition');
  assert.equal(v.y, 180 - spriteWidth);
  assert.equal(v.x, 280 + Math.round(0.5 * (420 - spriteWidth - 280)));
});

test('meeting gathers every roaming agent (including perched and away) onto the floor within 3 sprite widths', () => {
  const rand = seededRand(99);
  const spriteWidth = 32;
  let state = createBrain({
    worldWidth: 800,
    worldHeight: 560,
    spriteWidth,
    surfaces: sampleSurfaces(),
    roam: { 'text-multimodal': false },
    now: 0,
    rand,
  });

  // Scatter agents across text perches, floor extremes, and away off-screen.
  state.agents['image-2d'].surfaceKey = 'title:image-2d';
  state.agents['image-2d'].x = 310;
  state.agents['image-2d'].y = 48;
  state.agents.audio.surfaceKey = 'card:2';
  state.agents.audio.x = 680;
  state.agents.audio.y = 308;
  state.agents['pointcloud-3d'].surfaceKey = AWAY_KEY;
  state.agents['pointcloud-3d'].action = 'exit';
  state.agents['pointcloud-3d'].x = -40;
  state.agents.video.x = 760;
  state.agents.video.y = 528;
  const nonRoamingStart = state.agents['text-multimodal'].x;

  state = startMeeting(state, 1_000, rand);
  assert.ok(state.meeting);
  const centerX = state.meeting.centerX;
  const talkStart = state.meeting.talkStartAt;
  const endAt = state.meeting.endAt;

  state = step(state, talkStart, rand);
  assert.equal(state.meeting?.phase, 'talk');

  const roamingIds = AGENT_IDS.filter((id) => id !== 'text-multimodal');
  for (const id of roamingIds) {
    const a = state.agents[id];
    assert.equal(a.move, null);
    assert.equal(a.surfaceKey, FLOOR_KEY);
    assert.equal(a.y, 560 - spriteWidth);
    assert.ok(
      Math.abs(a.x - centerX) <= 3 * spriteWidth,
      `${id} at ${a.x} is too far from gathering point ${centerX} (limit ${3 * spriteWidth})`,
    );
  }
  assert.equal(state.agents['text-multimodal'].x, nonRoamingStart);
  assert.ok(roamingIds.some((id) => state.agents[id].bubble && state.agents[id].emote !== null));

  state = step(state, endAt, rand);
  assert.equal(state.meeting, null);
});

test('error hops target onto its own surface when visible, sad first then angry within 30 s', () => {
  const rand = seededRand(5);
  let state = createBrain({
    worldWidth: 800,
    worldHeight: 560,
    spriteWidth: 32,
    surfaces: sampleSurfaces(),
    now: 1_000,
    rand,
  });

  state = onError(state, 'image-2d', 2_000, rand);
  assert.equal(state.agents['image-2d'].mood, 'sad');
  assert.equal(state.agents['image-2d'].emote, 'sweat');
  // Prefers open screen title over sidebar nav link.
  assert.equal(state.agents['image-2d'].surfaceKey, 'title:image-2d');
  assert.equal(surfaceTag(state, state.agents['image-2d']), 'own');

  // Arrive on title, then second error within 30 s escalates to angry + stomp.
  state = step(state, state.agents['image-2d'].actionUntil, rand);
  state = onError(state, 'image-2d', 15_000, rand);
  assert.equal(state.agents['image-2d'].mood, 'angry');
  assert.equal(state.agents['image-2d'].emote, 'anger');
  assert.equal(state.agents['image-2d'].action, 'jump');
  assert.equal(state.agents['image-2d'].jumpKind, 'stomp');

  // More than 30 s later resets to sad.
  state = onError(state, 'image-2d', 50_000, rand);
  assert.equal(state.agents['image-2d'].mood, 'sad');
  assert.equal(state.agents['image-2d'].emote, 'sweat');
});

test('success makes target excited (and hops to own surface) and others happy', () => {
  const rand = seededRand(11);
  let state = createBrain({
    worldWidth: 800,
    worldHeight: 560,
    spriteWidth: 32,
    surfaces: sampleSurfaces(),
    now: 0,
    rand,
  });

  state = onSuccess(state, 'image-2d', 1_000, rand);
  assert.equal(state.agents['image-2d'].mood, 'excited');
  assert.equal(state.agents['image-2d'].emote, 'sparkle');
  assert.equal(state.agents['image-2d'].surfaceKey, 'title:image-2d');
  // Landing triggers the celebratory double jump.
  state = step(state, state.agents['image-2d'].actionUntil, rand);
  assert.equal(state.agents['image-2d'].action, 'jump');
  assert.equal(state.agents['image-2d'].jumpKind, 'double');

  for (const id of AGENT_IDS) {
    if (id !== 'image-2d') assert.equal(state.agents[id].mood, 'happy');
  }
});

test('poking makes agent happy + heart + hop; 4 pokes within 3 s make it angry', () => {
  const rand = seededRand(13);
  let state = createBrain({ worldWidth: 800, worldHeight: 560, spriteWidth: 32, now: 0, rand });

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
  let state = createBrain({ worldWidth: 800, worldHeight: 560, spriteWidth: 32, now: 0, rand });

  state = step(state, USER_IDLE_MS, rand);
  assert.equal(state.userIdle, true);
  for (const id of AGENT_IDS) {
    assert.equal(state.agents[id].mood, 'sleepy');
    assert.equal(state.agents[id].action, 'sit');
    assert.equal(state.agents[id].emote, 'zzz');
  }

  state = onUserActive(state, USER_IDLE_MS + 5_000, rand);
  assert.equal(state.userIdle, false);
  for (const id of AGENT_IDS) {
    assert.equal(state.agents[id].mood, 'surprised');
    assert.equal(state.agents[id].emote, 'bang');
  }

  state = step(state, USER_IDLE_MS + 7_500, rand);
  for (const id of AGENT_IDS) {
    assert.equal(state.agents[id].mood, 'neutral');
    assert.equal(state.agents[id].emote, null);
  }

  state = onUserIdle(state, USER_IDLE_MS + 10_000);
  assert.equal(state.userIdle, true);
  assert.equal(state.agents['image-2d'].mood, 'sleepy');
});

test('moods expire and friendship triggers only when two calm agents overlap on the same surface', () => {
  const rand = seededRand(31);
  let state = createBrain({
    worldWidth: 800,
    worldHeight: 560,
    spriteWidth: 32,
    surfaces: sampleSurfaces(),
    now: 100_000,
    rand,
  });

  // Same x=350, DIFFERENT surfaces -> must NOT greet.
  state.agents['image-2d'].surfaceKey = 'card:1';
  state.agents['image-2d'].x = 350;
  state.agents['image-2d'].y = 168;
  state.agents['image-2d'].actionUntil = 120_000;
  state.agents.audio.surfaceKey = 'card:2';
  state.agents.audio.x = 350;
  state.agents.audio.y = 308;
  state.agents.audio.actionUntil = 120_000;
  state.agents['pointcloud-3d'].x = 0;
  state.agents['pointcloud-3d'].actionUntil = 120_000;
  state.agents.video.x = 500;
  state.agents.video.actionUntil = 120_000;
  state.agents['text-multimodal'].x = 700;
  state.agents['text-multimodal'].actionUntil = 120_000;

  state = step(state, 100_500, rand);
  assert.equal(state.agents['image-2d'].emote, null);
  assert.equal(state.agents.audio.emote, null);

  // Move audio onto the SAME surface card:1 -> friendship hearts trigger!
  state.agents.audio.surfaceKey = 'card:1';
  state.agents.audio.y = 168;
  state.agents.audio.x = 365;
  state = step(state, 100_600, rand);
  assert.equal(state.agents['image-2d'].emote, 'heart');
  assert.equal(state.agents.audio.emote, 'heart');

  // Mood/heart expires cleanly.
  state = setMood(state, 'pointcloud-3d', 'surprised', 6_000, 101_000);
  state = step(state, 107_100, rand);
  assert.equal(state.agents['pointcloud-3d'].mood, 'neutral');
  assert.equal(state.agents['pointcloud-3d'].emote, null);
  assert.equal(state.agents['image-2d'].emote, null);
});
