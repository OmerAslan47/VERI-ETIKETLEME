import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  agentX,
  createBrain,
  maxX,
  nextWakeAt,
  onError,
  onNavigate,
  onPoke,
  onSuccess,
  onUserActive,
  onUserIdle,
  positionAt,
  resize,
  setMood,
  startMeeting,
  step,
  USER_IDLE_MS,
} from './brain.ts';
import { AGENT_IDS } from './sprites.ts';

function seededRand(seed = 42): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('positionAt linearly interpolates and clamps move endpoints', () => {
  const mv = { fromX: 100, toX: 300, startMs: 1000, durationMs: 2000 };
  assert.equal(positionAt(mv, 500), 100);
  assert.equal(positionAt(mv, 1000), 100);
  assert.equal(positionAt(mv, 2000), 200);
  assert.equal(positionAt(mv, 3000), 300);
  assert.equal(positionAt(mv, 5000), 300);
});

test('reduced motion never moves any agent across steps, events and meetings', () => {
  const rand = seededRand(7);
  let state = createBrain({
    floorWidth: 700,
    spriteWidth: 48,
    reducedMotion: true,
    now: 0,
    rand,
  });

  const initialX = Object.fromEntries(AGENT_IDS.map((id) => [id, state.agents[id].x]));
  let now = 0;

  state = onNavigate(state, 'audio', (now += 100));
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
      assert.equal(a.x, initialX[id], `${id} x changed in reduced motion`);
      assert.equal(a.action, 'idle', `${id} action should remain idle in reduced motion`);
    }
  }
});

test('x always stays within [0, floorWidth - spriteWidth] across long simulation and resizes', () => {
  const rand = seededRand(123);
  let state = createBrain({
    floorWidth: 600,
    spriteWidth: 48,
    speed: 1.5,
    now: 0,
    rand,
  });

  let now = 0;
  for (let i = 0; i < 120; i++) {
    const wake = nextWakeAt(state, now);
    now = wake !== null && wake > now ? Math.min(wake, now + 2_000) : now + 1_000;
    // Keep user active so they keep roaming rather than sleeping.
    state.lastUserInputAt = now;
    state = step(state, now, rand);

    const limit = maxX(state);
    for (const id of AGENT_IDS) {
      const a = state.agents[id];
      const cur = agentX(a, now);
      assert.ok(cur >= 0 && cur <= limit, `${id} x=${cur} outside [0, ${limit}]`);
      if (a.move) {
        assert.ok(a.move.fromX >= 0 && a.move.fromX <= limit);
        assert.ok(a.move.toX >= 0 && a.move.toX <= limit);
      }
    }

    if (i === 40) state = resize(state, 320, 64, now);
    if (i === 80) state = resize(state, 40, 64, now); // floor narrower than sprite -> maxX = 0
    if (i === 95) state = resize(state, 800, 48, now);
  }
});

test('meeting brings every roaming agent within 3 sprite widths of the gathering point, talks, then disperses', () => {
  const rand = seededRand(99);
  const spriteWidth = 48;
  let state = createBrain({
    floorWidth: 800,
    spriteWidth,
    roam: { 'text-multimodal': false },
    now: 0,
    rand,
  });

  // Scatter roaming agents to extremes before calling the meeting.
  state.agents['image-2d'].x = 0;
  state.agents['audio'].x = 750;
  state.agents['pointcloud-3d'].x = 20;
  state.agents['video'].x = 730;
  const nonRoamingStart = state.agents['text-multimodal'].x;

  state = startMeeting(state, 1_000, rand);
  assert.ok(state.meeting);
  const centerX = state.meeting.centerX;
  const talkStart = state.meeting.talkStartAt;
  const endAt = state.meeting.endAt;

  // Advance to arrival.
  state = step(state, talkStart, rand);
  assert.equal(state.meeting?.phase, 'talk');

  const roamingIds = AGENT_IDS.filter((id) => id !== 'text-multimodal');
  for (const id of roamingIds) {
    const a = state.agents[id];
    assert.equal(a.move, null);
    assert.ok(
      Math.abs(a.x - centerX) <= 3 * spriteWidth,
      `${id} at ${a.x} is too far from gathering point ${centerX} (limit ${3 * spriteWidth})`,
    );
  }
  // Non-roaming agent stayed out of the meeting.
  assert.equal(state.agents['text-multimodal'].x, nonRoamingStart);

  // During talk, at least one participant shows a speech bubble emote.
  assert.ok(roamingIds.some((id) => state.agents[id].bubble && state.agents[id].emote !== null));

  // After meeting ends, meeting clears and participants disperse.
  state = step(state, endAt, rand);
  assert.equal(state.meeting, null);
});

test('error makes target sad first, then angry + stomp if another error arrives within 30 s', () => {
  const rand = seededRand(5);
  let state = createBrain({ floorWidth: 600, spriteWidth: 48, now: 1_000, rand });

  state = onError(state, 'audio', 2_000, rand);
  assert.equal(state.agents.audio.mood, 'sad');
  assert.equal(state.agents.audio.emote, 'sweat');

  // Second error within 30 s escalates to angry + anger + stomp.
  state = onError(state, 'audio', 15_000, rand);
  assert.equal(state.agents.audio.mood, 'angry');
  assert.equal(state.agents.audio.emote, 'anger');
  assert.equal(state.agents.audio.action, 'jump');
  assert.equal(state.agents.audio.jumpKind, 'stomp');

  // An error more than 30 s later starts at sad again.
  state = onError(state, 'audio', 50_000, rand);
  assert.equal(state.agents.audio.mood, 'sad');
  assert.equal(state.agents.audio.emote, 'sweat');
});

test('success makes target excited with double jump + sparkle and others happy', () => {
  const rand = seededRand(11);
  let state = createBrain({ floorWidth: 600, spriteWidth: 48, now: 0, rand });

  state = onSuccess(state, 'image-2d', 1_000, rand);
  assert.equal(state.agents['image-2d'].mood, 'excited');
  assert.equal(state.agents['image-2d'].emote, 'sparkle');
  assert.equal(state.agents['image-2d'].action, 'jump');
  assert.equal(state.agents['image-2d'].jumpKind, 'double');

  for (const id of AGENT_IDS) {
    if (id !== 'image-2d') assert.equal(state.agents[id].mood, 'happy');
  }
});

test('poking makes agent happy + heart + hop; 4 pokes within 3 s make it angry', () => {
  const rand = seededRand(13);
  let state = createBrain({ floorWidth: 600, spriteWidth: 48, now: 0, rand });

  state = onPoke(state, 'video', 1_000);
  assert.equal(state.agents.video.mood, 'happy');
  assert.equal(state.agents.video.emote, 'heart');
  assert.equal(state.agents.video.action, 'jump');
  assert.equal(state.agents.video.jumpKind, 'hop');

  state = onPoke(state, 'video', 1_500);
  state = onPoke(state, 'video', 2_000);
  assert.equal(state.agents.video.mood, 'happy');

  // 4th poke within 3 s -> angry + anger + stomp.
  state = onPoke(state, 'video', 2_800);
  assert.equal(state.agents.video.mood, 'angry');
  assert.equal(state.agents.video.emote, 'anger');
  assert.equal(state.agents.video.jumpKind, 'stomp');
});

test('user idle for 90 s makes all agents sleepy (sit + zzz); input wakes them surprised then neutral', () => {
  const rand = seededRand(17);
  let state = createBrain({ floorWidth: 600, spriteWidth: 48, now: 0, rand });

  // Advance past 90 s without user input.
  state = step(state, USER_IDLE_MS, rand);
  assert.equal(state.userIdle, true);
  for (const id of AGENT_IDS) {
    assert.equal(state.agents[id].mood, 'sleepy');
    assert.equal(state.agents[id].action, 'sit');
    assert.equal(state.agents[id].emote, 'zzz');
  }

  // First input wakes everyone surprised + bang.
  state = onUserActive(state, USER_IDLE_MS + 5_000, rand);
  assert.equal(state.userIdle, false);
  for (const id of AGENT_IDS) {
    assert.equal(state.agents[id].mood, 'surprised');
    assert.equal(state.agents[id].emote, 'bang');
  }

  // Surprised mood expires back to neutral.
  state = step(state, USER_IDLE_MS + 7_500, rand);
  for (const id of AGENT_IDS) {
    assert.equal(state.agents[id].mood, 'neutral');
    assert.equal(state.agents[id].emote, null);
  }

  // Explicit onUserIdle also puts everyone to sleep.
  state = onUserIdle(state, USER_IDLE_MS + 10_000);
  assert.equal(state.userIdle, true);
  assert.equal(state.agents['image-2d'].mood, 'sleepy');
});

test('moods set via setMood or events expire back to neutral after their timeout', () => {
  const rand = seededRand(21);
  let state = createBrain({ floorWidth: 600, spriteWidth: 48, now: 0, rand });

  state = setMood(state, 'pointcloud-3d', 'surprised', 6_000, 1_000);
  assert.equal(state.agents['pointcloud-3d'].mood, 'surprised');
  assert.equal(state.agents['pointcloud-3d'].emote, 'bang');

  // Still active at 6.5 s.
  state = step(state, 6_500, rand);
  assert.equal(state.agents['pointcloud-3d'].mood, 'surprised');

  // Expired at 7.1 s.
  state = step(state, 7_100, rand);
  assert.equal(state.agents['pointcloud-3d'].mood, 'neutral');
  assert.equal(state.agents['pointcloud-3d'].emote, null);
});

test('overlapping calm agents become friends with heart emote (at most once per pair per minute)', () => {
  const rand = seededRand(31);
  let state = createBrain({ floorWidth: 600, spriteWidth: 48, now: 100_000, rand });

  // Place image-2d and audio overlapping on the floor, others far apart.
  state.agents['image-2d'].x = 200;
  state.agents['image-2d'].actionUntil = 110_000;
  state.agents.audio.x = 220;
  state.agents.audio.actionUntil = 110_000;
  state.agents['pointcloud-3d'].x = 0;
  state.agents['pointcloud-3d'].actionUntil = 110_000;
  state.agents.video.x = 400;
  state.agents.video.actionUntil = 110_000;
  state.agents['text-multimodal'].x = 520;
  state.agents['text-multimodal'].actionUntil = 110_000;

  state = step(state, 100_500, rand);
  assert.equal(state.agents['image-2d'].emote, 'heart');
  assert.equal(state.agents.audio.emote, 'heart');
  assert.equal(state.friends['image-2d'], 'audio');
  assert.equal(state.friends.audio, 'image-2d');

  // After heart expires (2 s), overlapping again within 60 s must not re-trigger.
  state = step(state, 102_600, rand);
  assert.equal(state.agents['image-2d'].emote, null);
  assert.equal(state.agents.audio.emote, null);
});

