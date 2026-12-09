import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildSurfaces,
  firstLineRect,
  FLOOR_KEY,
  MAX_SURFACES,
  textLineTop,
  type RawSurfaceCandidate,
  type RectLike,
} from './surfaces.ts';

test('firstLineRect merges same-line rects within ±2 px, ignores empty rects and stops before line 2', () => {
  const rects: RectLike[] = [
    { left: 0, right: 0, top: 0, width: 0, height: 0 }, // empty -> skip
    { left: 24, right: 42, top: 100, width: 18, height: 22 }, // icon span on line 1
    { left: 52, right: 98, top: 101.5, width: 46, height: 22 }, // text on line 1 (within ±2 px)
    { left: 24, right: 140, top: 124, width: 116, height: 22 }, // wrapped line 2 -> ignored
  ];

  const merged = firstLineRect(rects);
  assert.deepEqual(merged, { left: 24, right: 98, top: 100, height: 22 });

  assert.equal(firstLineRect([]), null);
  assert.equal(firstLineRect([{ left: 10, right: 10, top: 50, width: 0, height: 20 }]), null);
});

test('textLineTop offsets line top by round(0.28 * fontSize)', () => {
  assert.equal(textLineTop(100, 15), 104); // round(4.2) = 4
  assert.equal(textLineTop(100, 30), 108); // round(8.4) = 8
  assert.equal(textLineTop(100, 20), 106); // round(5.6) = 6
});

test('buildSurfaces uses 1-sprite minimum width (short words count) and filters invalid rects', () => {
  const spriteSize = 24;
  const candidates: RawSurfaceCandidate[] = [
    { key: 'ok', left: 300, right: 500, top: 80, height: 22, owner: null },
    { key: 'short-word', left: 40, right: 64, top: 104, height: 22, owner: 'audio' }, // width 24 == 1 sprite width -> kept!
    { key: 'too-narrow', left: 100, right: 120, top: 120, height: 20, owner: null }, // width 20 < 24 -> skipped
    { key: 'too-high', left: 300, right: 500, top: 18, height: 24, owner: 'image-2d' }, // top 18 < 24 -> skipped
    { key: 'zero-h', left: 300, right: 500, top: 140, height: 0, owner: null },
    { key: 'off-right', left: 820, right: 980, top: 140, height: 20, owner: null },
    { key: 'off-bottom', left: 300, right: 500, top: 565, height: 20, owner: null },
    { key: 'clipped-wide', left: -10, right: 30, top: 160, height: 20, owner: null }, // clipped x0=0..30 -> 30 >= 24
    { key: 'clipped-thin', left: -10, right: 20, top: 180, height: 20, owner: null }, // clipped x0=0..20 -> 20 < 24
  ];

  const out = buildSurfaces(candidates, 800, 560, spriteSize);
  assert.deepEqual(
    out.map((s) => s.key),
    [FLOOR_KEY, 'ok', 'short-word', 'clipped-wide'],
  );
  assert.equal(out[0].kind, 'floor');
  assert.equal(out[0].y, 560);
  assert.equal(out[2].owner, 'audio');
  assert.equal(out[3].x0, 0);
  assert.equal(out[3].x1, 30);
});

test('buildSurfaces + firstLineRect caps at 80 surfaces (owned & center-nearest first) under 2 ms', () => {
  const rectBatches: RectLike[][] = [];
  const candidates: RawSurfaceCandidate[] = [];
  const count = 200;
  for (let i = 0; i < count; i++) {
    const left = (i * 19) % 600;
    const top = 36 + (i % 480);
    rectBatches.push([
      { left, right: left + 30, top, width: 30, height: 22 },
      { left: left + 34, right: left + 120, top: top + 1, width: 86, height: 22 },
      { left, right: left + 110, top: top + 24, width: 110, height: 22 },
    ]);
    candidates.push({
      key: `c-${i}`,
      left,
      right: left + 120,
      top: textLineTop(top, 15),
      height: 22,
      owner: i === count - 1 ? 'video' : null,
    });
  }

  // Warm up V8 JIT once, then take median of 9 runs to avoid OS preemption spikes under parallel npm test.
  const runOnce = () => {
    const built: RawSurfaceCandidate[] = [];
    for (let i = 0; i < rectBatches.length; i++) {
      const line = firstLineRect(rectBatches[i]);
      if (!line) continue;
      built.push({
        key: candidates[i].key,
        left: line.left,
        right: line.right,
        top: textLineTop(line.top, 15),
        height: line.height,
        owner: candidates[i].owner,
      });
    }
    return buildSurfaces(built, 800, 560, 24);
  };

  runOnce();
  const samples: number[] = [];
  let out = runOnce();
  for (let i = 0; i < 9; i++) {
    const t0 = performance.now();
    out = runOnce();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const medianMs = samples[4];

  assert.equal(out.length, MAX_SURFACES);
  assert.equal(out[0].key, FLOOR_KEY);
  assert.ok(out.some((s) => s.key === `c-${count - 1}` && s.owner === 'video'), 'owned surface must be preserved');
  assert.ok(medianMs < 2, `line extraction + buildSurfaces median ${medianMs.toFixed(3)}ms (expected < 2ms)`);
});
