import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  boxAt as electronBoxAt,
  trackStateAt as electronTrackStateAt,
  visibleRange as electronVisibleRange,
} from '../../../electron/video-labels.js';
import { frameAtOrBefore as electronFrameAtOrBefore } from '../../../electron/video-export.js';
import {
  addKeyframeAt,
  boxAt,
  changeTrackId,
  changeTrackLabel,
  clampBox,
  clampFrame,
  clampSegment,
  clampVideoView,
  fitVideoView,
  frameAt,
  frameAtOrBefore,
  frameDuration,
  hitSegmentInLane,
  hitTrackBox,
  letterboxRect,
  mergeTracks,
  moveBox,
  nextKeyframeFrame,
  nextSampleFrame,
  nextTrackId,
  nextVideoId,
  packSegmentsByLabel,
  prevKeyframeFrame,
  reactionFrames,
  removeKeyframeAt,
  resizeBox,
  sampleFrames,
  seekTimeFor,
  setOutsideAt,
  setTrackActionAt,
  setTrackBoxAt,
  splitTrackAt,
  timecode,
  toggleLiveMark,
  toggleOccludedAt,
  trackActionsAt,
  trackColor,
  trackStateAt,
  videoTickStep,
  visibleEventsSlice,
  visibleKeyframesSlice,
  visibleRange,
  visibleSliceInLane,
  zoomVideoAround,
  type Box,
  type TrackLike,
} from './video-core.ts';

test('frameAt resolves exact CFR, VFR, epsilon tolerance, clamping, and calibrated offset', () => {
  const cfr = Float64Array.from({ length: 10 }, (_, i) => i * 0.04); // 25 fps
  assert.equal(frameAt(cfr, -0.5), 0);
  assert.equal(frameAt(cfr, 0), 0);
  assert.equal(frameAt(cfr, 0.02), 0);
  assert.equal(frameAt(cfr, 0.0399995), 1); // within +1e-6 tolerance
  assert.equal(frameAt(cfr, 0.04), 1);
  assert.equal(frameAt(cfr, 0.36), 9);
  assert.equal(frameAt(cfr, 99), 9);
  assert.equal(frameAt([], 1), 0);
  assert.equal(frameAt(cfr, Number.NaN), 0);

  // VFR: 10 fps then 30 fps
  const vfr = Float64Array.from([0, 0.1, 0.2, 0.233333, 0.266667, 0.3]);
  assert.equal(frameAt(vfr, 0.099), 0);
  assert.equal(frameAt(vfr, 0.15), 1);
  assert.equal(frameAt(vfr, 0.233333), 3);
  assert.equal(frameAt(vfr, 0.27), 4);

  // Non-zero start_time (0.5s) where Chromium presents frame 0 at mediaTime 0.0 -> offset = -0.5
  const shifted = Float64Array.from([0.5, 0.54, 0.58, 0.62]);
  const offset = 0.0 - shifted[0]; // -0.5
  assert.equal(frameAt(shifted, 0.0, offset), 0);
  assert.equal(frameAt(shifted, 0.04, offset), 1);
  assert.equal(frameAt(shifted, 0.08, offset), 2);
  assert.equal(frameAt(shifted, 0.12, offset), 3);
});

test('seekTimeFor and frameDuration handle CFR, VFR, last frame, and offset round-trip', () => {
  const vfr = Float64Array.from([0.5, 0.6, 0.7, 0.733333, 0.766667]);
  assert.ok(Math.abs(frameDuration(vfr, 0, 25) - 0.1) < 1e-9);
  assert.ok(Math.abs(frameDuration(vfr, 2, 25) - 0.033333) < 1e-6);
  assert.ok(Math.abs(frameDuration(vfr, 4, 25) - 0.04) < 1e-9);

  // Midpoints for interior frames, pts[last] + half frame for last frame
  assert.ok(Math.abs(seekTimeFor(vfr, 0, 25) - 0.55) < 1e-9);
  assert.ok(Math.abs(seekTimeFor(vfr, 2, 25) - 0.7166665) < 1e-9);
  assert.ok(Math.abs(seekTimeFor(vfr, 4, 25) - (0.766667 + 0.02)) < 1e-9);

  // Round-trip every frame through seekTimeFor -> frameAt with offset
  const offset = -0.5;
  for (let i = 0; i < vfr.length; i++) {
    const t = seekTimeFor(vfr, i, 25, offset);
    assert.equal(frameAt(vfr, t, offset), i);
  }
});

test('timecode formats sub-hour and multi-hour timestamps without rounding overflow', () => {
  assert.equal(timecode(0), '00:00.000');
  assert.equal(timecode(-3), '00:00.000');
  assert.equal(timecode(Number.NaN), '00:00.000');
  assert.equal(timecode(4.8), '00:04.800');
  assert.equal(timecode(4.9999), '00:05.000');
  assert.equal(timecode(65.125), '01:05.125');
  assert.equal(timecode(3661.5), '01:01:01.500');
});

test('clampFrame and clampSegment normalize reversed and out-of-range intervals', () => {
  assert.equal(clampFrame(-5, 100), 0);
  assert.equal(clampFrame(120, 100), 99);
  assert.equal(clampFrame(4.6, 100), 5);
  assert.equal(clampFrame(5, 0), 0);

  assert.deepEqual(clampSegment(20, 10, 100), { start: 10, end: 20 });
  assert.deepEqual(clampSegment(-5, 500, 100), { start: 0, end: 99 });
  assert.deepEqual(clampSegment(15, 15, 100), { start: 15, end: 15 });
  assert.equal(clampSegment(0, 10, 0), null);
  assert.equal(clampSegment(Number.NaN, 10, 100), null);
});

test('packSegmentsByLabel packs overlapping inclusive segments into extra rows and keeps non-overlapping together', () => {
  const segs = [
    { id: 's1', label: 'run', start: 0, end: 10 },
    { id: 's2', label: 'run', start: 10, end: 20 }, // overlaps at frame 10 (inclusive) -> lane 1
    { id: 's3', label: 'run', start: 11, end: 25 }, // 11 > 10 -> fits back in lane 0
    { id: 's4', label: 'run', start: 15, end: 18 }, // overlaps lane 0 (25) and lane 1 (20) -> lane 2
    { id: 's5', label: 'jump', start: 5, end: 8 },
  ];
  const groups = packSegmentsByLabel(segs, ['idle', 'run']);
  assert.deepEqual(
    groups.map((g) => g.label),
    ['idle', 'run', 'jump'],
  );
  // Empty label still has 1 empty lane
  assert.equal(groups[0].lanes.length, 1);
  assert.equal(groups[0].lanes[0].length, 0);

  // 'run' has 3 lanes
  assert.equal(groups[1].lanes.length, 3);
  assert.deepEqual(
    groups[1].lanes[0].map((s) => s.id),
    ['s1', 's3'],
  );
  assert.deepEqual(
    groups[1].lanes[1].map((s) => s.id),
    ['s2'],
  );
  assert.deepEqual(
    groups[1].lanes[2].map((s) => s.id),
    ['s4'],
  );
});

test('visibleSliceInLane and hitSegmentInLane stay exact and fast on 100k segments', () => {
  const N = 100_000;
  const segs = Array.from({ length: N }, (_, i) => ({
    id: `s${i + 1}`,
    label: 'walk',
    start: i * 10,
    end: i * 10 + 5,
  }));
  const groups = packSegmentsByLabel(segs);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].lanes.length, 1);
  const lane = groups[0].lanes[0];

  const [from, to] = visibleSliceInLane(lane, 500_000, 500_050);
  assert.equal(from, 50_000);
  assert.equal(to, 50_006);

  // Hit test at frame 500_002 (segment s50001 spans [500000, 500005])
  const view = { start: 500_000, pxPerFrame: 10 };
  const hit = hitSegmentInLane(lane, 25, view);
  assert.deepEqual(hit, { id: 's50001', part: 'body' });
  const hitStart = hitSegmentInLane(lane, 1, view);
  assert.deepEqual(hitStart, { id: 's50001', part: 'start' });
  const hitEnd = hitSegmentInLane(lane, 59, view);
  assert.deepEqual(hitEnd, { id: 's50001', part: 'end' });
});

test('visibleEventsSlice finds exact range of sorted events', () => {
  const events = [
    { id: 'e1', label: 'goal', frame: 10 },
    { id: 'e2', label: 'goal', frame: 20 },
    { id: 'e3', label: 'goal', frame: 20 },
    { id: 'e4', label: 'goal', frame: 50 },
  ];
  assert.deepEqual(visibleEventsSlice(events, 15, 30), [1, 3]);
  assert.deepEqual(visibleEventsSlice(events, 0, 5), [0, 0]);
  assert.deepEqual(visibleEventsSlice(events, 60, 100), [4, 4]);
});

test('live-mark state machine supports reaction shift, parallel segments, and boundary clamping', () => {
  assert.equal(reactionFrames(200, 25), 5);
  assert.equal(reactionFrames(0, 25), 0);
  assert.equal(reactionFrames(2000, 25), 25); // clamped to 1000 ms
  assert.equal(reactionFrames(-50, 25), 0);

  let active: Record<string, number> = {};

  // First press of 'walk' at frame 30 with reaction 5 -> starts at 25
  let res = toggleLiveMark(active, 'walk', 30, 100, 5);
  assert.equal(res.completed, null);
  assert.deepEqual(res.next, { walk: 25 });
  active = res.next;

  // Press another label 'talk' at frame 40 -> parallel segment starts at 35
  res = toggleLiveMark(active, 'talk', 40, 100, 5);
  assert.equal(res.completed, null);
  assert.deepEqual(res.next, { walk: 25, talk: 35 });
  active = res.next;

  // Second press of 'walk' at frame 60 -> completes [25, 55], 'talk' remains open
  res = toggleLiveMark(active, 'walk', 60, 100, 5);
  assert.deepEqual(res.completed, { label: 'walk', start: 25, end: 55 });
  assert.deepEqual(res.next, { talk: 35 });
  active = res.next;

  // Second press of 'talk' at frame 80 -> completes [35, 75]
  res = toggleLiveMark(active, 'talk', 80, 100, 5);
  assert.deepEqual(res.completed, { label: 'talk', start: 35, end: 75 });
  assert.deepEqual(res.next, {});

  // Pressing near frame 0 clamps start to 0
  res = toggleLiveMark({}, 'run', 2, 100, 5);
  assert.deepEqual(res.next, { run: 0 });
});

test('timeline viewport zoom, clamp, tick step, and id allocation', () => {
  const fit = fitVideoView(1000, 500);
  assert.equal(fit.start, 0);
  assert.equal(fit.pxPerFrame, 0.5);

  const zoomed = zoomVideoAround(fit, 4, 250, 1000, 500);
  // Anchor frame was 0 + 250 / 0.5 = 500; after 4x zoom (pxPerFrame = 2), 500 stays at x=250
  assert.equal(zoomed.pxPerFrame, 2);
  assert.ok(Math.abs(zoomed.start + 250 / zoomed.pxPerFrame - 500) < 1e-9);

  const clamped = clampVideoView({ start: -100, pxPerFrame: 0.01 }, 1000, 500);
  assert.equal(clamped.start, 0);
  assert.equal(clamped.pxPerFrame, 0.5);

  assert.equal(videoTickStep(10, 100), 10);
  assert.equal(videoTickStep(50, 100), 2);
  assert.equal(videoTickStep(200, 100), 1);

  assert.equal(nextVideoId('s', ['s1', 's3']), 's2');
  assert.equal(nextVideoId('e', []), 'e1');
});

test('parity: boxAt, trackStateAt, visibleRange match electron/video-labels.js on every frame and edge case', () => {
  const cases: { name: string; track: { keyframes: { frame: number; box: Box; outside: boolean; occluded: boolean }[] } }[] = [
    {
      name: '4-kf with outside gap, re-entry, open-ended persistence, occluded transition',
      track: {
        keyframes: [
          { frame: 10, box: [0, 10, 100, 110], outside: false, occluded: false },
          { frame: 20, box: [100, 110, 200, 210], outside: false, occluded: true },
          { frame: 30, box: [999, 999, 1000, 1000], outside: true, occluded: false },
          { frame: 40, box: [50, 60, 150, 160], outside: false, occluded: false },
        ],
      },
    },
    {
      name: 'closed track ending with outside',
      track: {
        keyframes: [
          { frame: 5, box: [10, 10, 20, 20], outside: false, occluded: false },
          { frame: 10, box: [30, 30, 40, 40], outside: false, occluded: false },
          { frame: 15, box: [30, 30, 40, 40], outside: true, occluded: false },
        ],
      },
    },
    {
      name: 'single visible keyframe',
      track: {
        keyframes: [{ frame: 3, box: [1, 2, 3, 4], outside: false, occluded: true }],
      },
    },
    {
      name: 'single outside keyframe (never visible)',
      track: {
        keyframes: [{ frame: 0, box: [0, 0, 10, 10], outside: true, occluded: false }],
      },
    },
    {
      name: 'empty keyframes',
      track: { keyframes: [] },
    },
    {
      name: 'consecutive outside keyframes then visible then outside',
      track: {
        keyframes: [
          { frame: 2, box: [0, 0, 10, 10], outside: true, occluded: false },
          { frame: 8, box: [5, 5, 25, 25], outside: true, occluded: false },
          { frame: 12, box: [10, 20, 50, 60], outside: false, occluded: false },
          { frame: 18, box: [20, 30, 60, 70], outside: false, occluded: true },
          { frame: 25, box: [20, 30, 60, 70], outside: true, occluded: false },
        ],
      },
    },
  ];

  for (const c of cases) {
    for (let f = -1; f <= 55; f++) {
      assert.deepEqual(trackStateAt(c.track, f), electronTrackStateAt(c.track, f), `${c.name} trackStateAt(${f})`);
      assert.deepEqual(boxAt(c.track, f), electronBoxAt(c.track, f), `${c.name} boxAt(${f})`);
    }
    assert.deepEqual(trackStateAt(c.track, Number.NaN), electronTrackStateAt(c.track, Number.NaN));
    assert.deepEqual(visibleRange(c.track), electronVisibleRange(c.track), `${c.name} visibleRange()`);
    for (const total of [0, 1, 10, 20, 50, 100]) {
      assert.deepEqual(
        visibleRange(c.track, total),
        electronVisibleRange(c.track, total),
        `${c.name} visibleRange(${total})`,
      );
    }
  }
});

test('track ops: add/remove keyframe, outside, occluded, move/resize box, prev/next keyframe', () => {
  const base: TrackLike = {
    id: 1,
    label: 'person',
    keyframes: [
      { frame: 0, box: [10, 20, 110, 220], outside: false, occluded: false },
      { frame: 50, box: [110, 70, 210, 270], outside: false, occluded: false },
    ],
  };

  // Add keyframe at frame 25 -> exact linear interpolation
  const with25 = addKeyframeAt(base, 25)!;
  assert.ok(with25);
  assert.deepEqual(
    with25.keyframes.map((k) => k.frame),
    [0, 25, 50],
  );
  assert.deepEqual(with25.keyframes[1].box, [60, 45, 160, 245]);
  assert.equal(addKeyframeAt(with25, 25), null); // duplicate refused

  // Remove keyframe at 25 works; removing last remaining keyframe is refused
  const removed25 = removeKeyframeAt(with25, 25)!;
  assert.deepEqual(
    removed25.keyframes.map((k) => k.frame),
    [0, 50],
  );
  const single = removeKeyframeAt(removed25, 50)!;
  assert.equal(single.keyframes.length, 1);
  assert.equal(removeKeyframeAt(single, 0), null); // cannot remove the only keyframe

  // Toggle occluded at non-keyframe 25 -> inserts keyframe with occluded: true, holds until 50
  const occ25 = toggleOccludedAt(base, 25)!;
  assert.equal(trackStateAt(occ25, 24)?.occluded, false);
  assert.equal(trackStateAt(occ25, 25)?.occluded, true);
  assert.equal(trackStateAt(occ25, 25)?.keyframe, true);
  assert.equal(trackStateAt(occ25, 49)?.occluded, true);
  assert.equal(trackStateAt(occ25, 50)?.occluded, false);

  // Set outside at frame 60 -> hidden at 60..80, visible up to 59
  const out60 = setOutsideAt(base, 60, true)!;
  assert.deepEqual(boxAt(out60, 59), [110, 70, 210, 270]);
  assert.equal(boxAt(out60, 60), null);
  assert.equal(boxAt(out60, 80), null);
  // Cannot toggle occluded while hidden at 65
  assert.equal(toggleOccludedAt(out60, 65), null);
  // Toggling outside back to false at 60 makes it visible again
  const back60 = setOutsideAt(out60, 60, false)!;
  assert.deepEqual(boxAt(back60, 60), [110, 70, 210, 270]);

  // setTrackBoxAt clamps to frame and enforces >= 2px minimum, creates/updates keyframe
  const moved30 = setTrackBoxAt(base, 30, [-50, -10, 200, 150], 100, 100)!;
  assert.deepEqual(boxAt(moved30, 30), [0, 0, 100, 100]);
  assert.equal(setTrackBoxAt(base, 30, [10, 10, 11.5, 20], 100, 100), null); // width < 2px

  // prev/next keyframe navigation
  assert.equal(prevKeyframeFrame(with25, 0), null);
  assert.equal(prevKeyframeFrame(with25, 25), 0);
  assert.equal(prevKeyframeFrame(with25, 40), 25);
  assert.equal(prevKeyframeFrame(with25, 60), 50);
  assert.equal(nextKeyframeFrame(with25, 0), 25);
  assert.equal(nextKeyframeFrame(with25, 25), 50);
  assert.equal(nextKeyframeFrame(with25, 50), null);
});

test('track ops: splitTrackAt preserves exact boxes/visibility on both halves and mergeTracks checks overlap', () => {
  const track1: TrackLike = {
    id: 1,
    label: 'car',
    keyframes: [
      { frame: 0, box: [0, 0, 100, 100], outside: false, occluded: false },
      { frame: 50, box: [100, 50, 200, 150], outside: false, occluded: true },
      { frame: 60, box: [100, 50, 200, 150], outside: true, occluded: false },
    ],
    actions: [{ id: 'a1', label: 'drive', start: 0, end: 55 }],
  };

  // Split at frame 30
  const split = splitTrackAt([track1], 1, 30, 100)!;
  assert.ok(split);
  assert.equal(split.first.id, 1);
  assert.equal(split.second.id, 2);
  assert.equal(split.tracks.length, 2);

  // Every single frame 0..99 must match original track1 across the disjoint union of first & second
  for (let f = 0; f < 100; f++) {
    const orig = trackStateAt(track1, f);
    const s1 = trackStateAt(split.first, f);
    const s2 = trackStateAt(split.second, f);
    if (f < 30) {
      assert.equal(s2, null, `second half must be hidden at ${f}`);
      assert.ok(s1 && orig);
      for (let k = 0; k < 4; k++) assert.ok(Math.abs(s1.box[k] - orig.box[k]) < 0.02, `first box[${k}] at ${f}`);
      assert.equal(s1.occluded, orig.occluded);
    } else {
      assert.equal(s1, null, `first half must be hidden at ${f}`);
      if (!orig) {
        assert.equal(s2, null, `second half must be hidden at ${f}`);
      } else {
        assert.ok(s2);
        for (let k = 0; k < 4; k++) assert.ok(Math.abs(s2.box[k] - orig.box[k]) < 0.02, `second box[${k}] at ${f}`);
        assert.equal(s2.occluded, orig.occluded);
      }
    }
  }

  // Cannot split at or before start or past end
  assert.equal(splitTrackAt([track1], 1, 0, 100), null);
  assert.equal(splitTrackAt([track1], 1, 60, 100), null);

  // Merge second half back into first half succeeds because visible ranges [0..29] and [30..59] do not overlap
  const merged = mergeTracks(split.tracks, 1, 2, 100);
  assert.equal(merged.ok, true);
  if (merged.ok) {
    assert.equal(merged.tracks.length, 1);
    assert.equal(merged.merged.id, 1);
    for (let f = 0; f < 100; f++) {
      const orig = trackStateAt(track1, f);
      const after = trackStateAt(merged.merged, f);
      if (!orig) assert.equal(after, null, `merged hidden at ${f}`);
      else {
        assert.ok(after);
        for (let k = 0; k < 4; k++) assert.ok(Math.abs(after.box[k] - orig.box[k]) < 0.02, `merged box[${k}] at ${f}`);
      }
    }
  }

  // Overlapping tracks refuse merge with TRACK_MERGE_OVERLAP
  const overlapping: TrackLike[] = [
    { id: 1, label: 'a', keyframes: [{ frame: 0, box: [0, 0, 10, 10], outside: false, occluded: false }] },
    { id: 2, label: 'b', keyframes: [{ frame: 20, box: [10, 10, 20, 20], outside: false, occluded: false }] },
  ];
  assert.deepEqual(mergeTracks(overlapping, 1, 2, 100), { ok: false, error: 'TRACK_MERGE_OVERLAP' });
  // Also refuses when totalFrames omitted (open-ended track 1 persists past frame 20)
  assert.deepEqual(mergeTracks(overlapping, 1, 2), { ok: false, error: 'TRACK_MERGE_OVERLAP' });
});

test('track ops: nextTrackId, changeTrackId duplicate check, changeTrackLabel, and geometry helpers', () => {
  assert.equal(nextTrackId([]), 1);
  assert.equal(nextTrackId([1, 2, 4]), 3);
  assert.equal(nextTrackId([2, 3]), 1);
  assert.notEqual(trackColor(1), trackColor(2));

  const tracks: TrackLike[] = [
    { id: 1, label: 'cat', keyframes: [{ frame: 0, box: [0, 0, 10, 10], outside: false, occluded: false }] },
    { id: 2, label: 'dog', keyframes: [{ frame: 5, box: [5, 5, 15, 15], outside: false, occluded: false }] },
  ];
  assert.deepEqual(changeTrackId(tracks, 1, 2), { ok: false, error: 'TRACK_DUPLICATE_ID' });
  assert.deepEqual(changeTrackId(tracks, 1, 0), { ok: false, error: 'TRACK_INVALID_ID' });
  const renamedId = changeTrackId(tracks, 1, 5);
  assert.equal(renamedId.ok, true);
  if (renamedId.ok) assert.deepEqual(renamedId.tracks.map((t) => t.id), [5, 2]);

  const relabeled = changeTrackLabel(tracks, 1, 'fox')!;
  assert.equal(relabeled[0].label, 'fox');
  assert.equal(changeTrackLabel(tracks, 1, '   '), null);

  // clampBox / moveBox / resizeBox
  assert.deepEqual(clampBox([50, 40, 10, 20], 100, 100), [10, 20, 50, 40]);
  assert.equal(clampBox([10, 10, 11, 50], 100, 100), null);
  assert.deepEqual(moveBox([10, 10, 30, 30], 90, -20, 100, 100), [80, 0, 100, 20]);
  assert.deepEqual(resizeBox([10, 10, 50, 50], 'nw', 49, 49, 100, 100), [48, 48, 50, 50]);
  assert.deepEqual(resizeBox([10, 10, 50, 50], 'se', 150, 120, 100, 100), [10, 10, 100, 100]);

  // letterboxRect: 16:9 inside 800x600 (horizontal bars) and 9:16 rotated inside 800x400 (vertical bars)
  const lbWide = letterboxRect(800, 600, 1600, 900)!;
  assert.equal(lbWide.width, 800);
  assert.equal(lbWide.height, 450);
  assert.equal(lbWide.x, 0);
  assert.equal(lbWide.y, 75);
  assert.equal(lbWide.scale, 0.5);

  const lbPortrait = letterboxRect(800, 400, 360, 640)!;
  assert.equal(lbPortrait.height, 400);
  assert.equal(lbPortrait.width, 225);
  assert.equal(lbPortrait.y, 0);
  assert.equal(lbPortrait.x, 287.5);

  // hitTrackBox: handle priority and nested box selection
  const boxes = [
    { id: 1, box: [0, 0, 200, 200] as Box, selected: false },
    { id: 2, box: [50, 50, 100, 100] as Box, selected: true },
  ];
  assert.deepEqual(hitTrackBox(boxes, 51, 51, 1), { id: 2, part: 'nw' });
  assert.deepEqual(hitTrackBox(boxes, 75, 75, 1), { id: 2, part: 'body' });
  assert.deepEqual(hitTrackBox(boxes, 150, 150, 1), { id: 1, part: 'body' });

  // visibleKeyframesSlice
  const kfs = [{ frame: 0 }, { frame: 10 }, { frame: 25 }, { frame: 50 }];
  assert.deepEqual(visibleKeyframesSlice(kfs, 10, 30), [1, 3]);
});

test('parity: frameAtOrBefore and sampleFrames(pts, 1) match electron/video-export.js AVA sampling', () => {
  const idx25 = Float64Array.from({ length: 150 }, (_, i) => i * 0.04); // 25 fps, 0..5.96 s
  const offset05 = Float64Array.from({ length: 100 }, (_, i) => 0.5 + i * 0.04); // 0.5..4.46 s
  const vfr = Float64Array.from([
    0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0,
    1.033333, 1.066667, 1.1, 1.5, 1.9999999995, 2.04, 2.5, 3.0,
  ]);
  const shortOff = Float64Array.from([0.2, 0.4, 0.6]); // no integer second inside

  const tables = [idx25, offset05, vfr, shortOff, new Float64Array(0)];
  const probeSecs = [-1, 0, 0.25, 0.5, 0.999999999, 1, 1.0000000005, 1.5, 2, 3, 4, 5, 6, 99];

  for (const pts of tables) {
    for (const sec of probeSecs) {
      assert.equal(frameAtOrBefore(pts, sec), electronFrameAtOrBefore(pts, sec), `frameAtOrBefore(${sec})`);
    }
    // Exact parity with AVA export's integer-second loop
    const avaExpected: number[] = [];
    if (pts.length > 0) {
      const firstSec = Math.max(0, Math.ceil(pts[0] - 1e-9));
      const lastSec = Math.floor(pts[pts.length - 1] + 1e-9);
      for (let t = firstSec; t <= lastSec; t++) {
        const f = electronFrameAtOrBefore(pts, t);
        if (f >= 0 && avaExpected[avaExpected.length - 1] !== f) avaExpected.push(f);
      }
    }
    assert.deepEqual(sampleFrames(pts, 1), avaExpected);
  }

  // Concrete checks on idx25 (25 fps -> 0, 25, 50, 75, 100, 125) and 0.5s start-offset (first sample at 1s -> 12, 37, 62, 87)
  assert.deepEqual(sampleFrames(idx25, 1), [0, 25, 50, 75, 100, 125]);
  assert.deepEqual(sampleFrames(idx25, 0.5).slice(0, 6), [0, 12, 25, 37, 50, 62]);
  assert.deepEqual(sampleFrames(offset05, 1), [12, 37, 62, 87]);
  assert.deepEqual(sampleFrames(offset05, 0.5).slice(0, 4), [0, 12, 25, 37]);
  assert.deepEqual(sampleFrames(shortOff, 1), []);
  assert.deepEqual(sampleFrames(idx25, 0), []);
});

test('nextSampleFrame steps strictly forward/backward through sample frames and clamps to video', () => {
  const idx25 = Float64Array.from({ length: 100 }, (_, i) => i * 0.04); // samples [0, 25, 50, 75]
  assert.equal(nextSampleFrame(idx25, 0, 1, 1), 25);
  assert.equal(nextSampleFrame(idx25, 10, 1, 1), 25);
  assert.equal(nextSampleFrame(idx25, 25, 1, 1), 50);
  assert.equal(nextSampleFrame(idx25, 50, 1, 1), 75);
  assert.equal(nextSampleFrame(idx25, 75, 1, 1), 99); // clamped to last frame
  assert.equal(nextSampleFrame(idx25, 99, 1, 1), 99);

  assert.equal(nextSampleFrame(idx25, 99, -1, 1), 75);
  assert.equal(nextSampleFrame(idx25, 75, -1, 1), 50);
  assert.equal(nextSampleFrame(idx25, 40, -1, 1), 25);
  assert.equal(nextSampleFrame(idx25, 25, -1, 1), 0);
  assert.equal(nextSampleFrame(idx25, 0, -1, 1), 0);

  // 0.5 s start-offset file: first sample is at 1 s (frame 12)
  const offset05 = Float64Array.from({ length: 100 }, (_, i) => 0.5 + i * 0.04);
  assert.equal(nextSampleFrame(offset05, 0, 1, 1), 12);
  assert.equal(nextSampleFrame(offset05, 12, 1, 1), 37);
  assert.equal(nextSampleFrame(offset05, 12, -1, 1), 0);
  assert.equal(nextSampleFrame(offset05, 87, 1, 1), 99);

  // Empty or no samples
  assert.equal(nextSampleFrame([], 0, 1, 1), 0);
  const shortOff = Float64Array.from([0.2, 0.4, 0.6]);
  assert.equal(nextSampleFrame(shortOff, 1, 1, 1), 2);
  assert.equal(nextSampleFrame(shortOff, 1, -1, 1), 0);
});

test('setTrackActionAt handles add, extend right/left, join both, no-op, trim, split, drop, and sorting', () => {
  const base: TrackLike = {
    id: 1,
    label: 'insan',
    keyframes: [{ frame: 0, box: [10, 10, 100, 200], outside: false, occluded: false }],
    actions: [],
  };

  // Tick seconds 2, 3, 4, 5 at 25 fps (frames 50, 75, 100, 125; stepFrames = 25)
  let tr = setTrackActionAt(base, 'yurume', 50, true, 25, 150);
  assert.deepEqual(tr.actions, [{ id: 'a1', label: 'yurume', start: 50, end: 50 }]);

  // No-op when already covered
  assert.equal(setTrackActionAt(tr, 'yurume', 50, true, 25, 150), tr);

  // Extend right across stepFrames
  tr = setTrackActionAt(tr, 'yurume', 75, true, 25, 150);
  assert.deepEqual(tr.actions, [{ id: 'a1', label: 'yurume', start: 50, end: 75 }]);
  tr = setTrackActionAt(tr, 'yurume', 100, true, 25, 150);
  tr = setTrackActionAt(tr, 'yurume', 125, true, 25, 150);
  assert.deepEqual(tr.actions, [{ id: 'a1', label: 'yurume', start: 50, end: 125 }]);

  // Untick interior frame 100 (second 4) -> splits into [50, 99] and [101, 125] with new id a2
  tr = setTrackActionAt(tr, 'yurume', 100, false, 25, 150);
  assert.deepEqual(tr.actions, [
    { id: 'a1', label: 'yurume', start: 50, end: 99 },
    { id: 'a2', label: 'yurume', start: 101, end: 125 },
  ]);
  assert.deepEqual(trackActionsAt(tr, 50), ['yurume']);
  assert.deepEqual(trackActionsAt(tr, 75), ['yurume']);
  assert.deepEqual(trackActionsAt(tr, 100), []);
  assert.deepEqual(trackActionsAt(tr, 125), ['yurume']);

  // Re-tick frame 100 -> both left [50, 99] and right [101, 125] are within stepFrames -> joins into one
  tr = setTrackActionAt(tr, 'yurume', 100, true, 25, 150);
  assert.deepEqual(tr.actions, [{ id: 'a1', label: 'yurume', start: 50, end: 125 }]);

  // Extend left: tick frame 25 extends [50, 125] to [25, 125]
  tr = setTrackActionAt(tr, 'yurume', 25, true, 25, 150);
  assert.deepEqual(tr.actions, [{ id: 'a1', label: 'yurume', start: 25, end: 125 }]);

  // Trim start and trim end
  tr = setTrackActionAt(tr, 'yurume', 25, false, 25, 150);
  assert.deepEqual(tr.actions, [{ id: 'a1', label: 'yurume', start: 26, end: 125 }]);
  tr = setTrackActionAt(tr, 'yurume', 125, false, 25, 150);
  assert.deepEqual(tr.actions, [{ id: 'a1', label: 'yurume', start: 26, end: 124 }]);

  // Far frame (> stepFrames away) creates a separate action; multi-label stays independent & sorted
  tr = setTrackActionAt(tr, 'konusma', 10, true, 25, 150);
  assert.deepEqual(tr.actions, [
    { id: 'a2', label: 'konusma', start: 10, end: 10 },
    { id: 'a1', label: 'yurume', start: 26, end: 124 },
  ]);

  // Dropping single-frame action removes it completely
  tr = setTrackActionAt(tr, 'konusma', 10, false, 25, 150);
  assert.deepEqual(tr.actions, [{ id: 'a1', label: 'yurume', start: 26, end: 124 }]);
  // No-op when unticking uncovered frame or out-of-range frame
  assert.equal(setTrackActionAt(tr, 'konusma', 10, false, 25, 150), tr);
  assert.equal(setTrackActionAt(tr, 'yurume', 150, true, 25, 150), tr);
  assert.equal(setTrackActionAt(tr, 'yurume', -1, true, 25, 150), tr);
});
