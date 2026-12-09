import assert from 'node:assert/strict';
import { test } from 'node:test';
import { colorForBody, composeGrid, emoteColor, runs, shade } from './pixel.ts';
import { ACCESSORIES, AGENT_IDS, EMOTES, LOOKS, MOODS, SIZE } from './sprites.ts';

test('shade shifts HSL lightness and clamps extremes', () => {
  const base = '#34c178';
  assert.equal(shade(base, 0), base);
  assert.equal(shade(base, 1), '#ffffff');
  assert.equal(shade(base, -1), '#000000');

  const lighter = shade(base, 0.12);
  const darker = shade(base, -0.15);
  assert.match(lighter, /^#[0-9a-f]{6}$/);
  assert.match(darker, /^#[0-9a-f]{6}$/);
  assert.notEqual(lighter, base);
  assert.notEqual(darker, base);

  // Average RGB brightness increases for +0.12 and decreases for -0.15.
  const lum = (hex: string) =>
    parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16) + parseInt(hex.slice(5, 7), 16);
  assert.ok(lum(lighter) > lum(base));
  assert.ok(lum(darker) < lum(base));
});

test('composeGrid always returns 16x16 grids for every agent, mood, blink and leg frame', () => {
  const faces = [...MOODS, 'blink'] as const;
  for (const agent of AGENT_IDS) {
    for (const face of faces) {
      for (const legs of [0, 1, 2] as const) {
        for (const acc of [true, false]) {
          const grid = composeGrid(agent, face, legs, acc);
          assert.equal(grid.length, SIZE, `${agent}/${face}/${legs}/${acc}`);
          for (const row of grid) {
            assert.equal(row.length, SIZE, `${agent}/${face}/${legs}/${acc}`);
          }
        }
      }
    }
  }
});

test('composeGrid mirrors the left eye horizontally to x 10..12', () => {
  // Normal eye is '.KW', '.KK', '...' -> left has W at x=5, right must mirror W to x=10.
  const normal = composeGrid('image-2d', 'neutral', 0, false);
  assert.equal(normal[7].slice(3, 6), 'BKW'); // '.' leaves body 'B'
  assert.equal(normal[7].slice(10, 13), 'WKB');
  assert.equal(normal[8].slice(3, 6), 'BKK');
  assert.equal(normal[8].slice(10, 13), 'KKB');

  // Angry eye is 'K..', '.KK', '.KK' -> eyebrows slant inward symmetrically.
  const angry = composeGrid('video', 'angry', 0, false);
  assert.equal(angry[7].slice(3, 6), 'KBB');
  assert.equal(angry[7].slice(10, 13), 'BBK');
  assert.equal(angry[8].slice(3, 6), 'BKK');
  assert.equal(angry[8].slice(10, 13), 'KKB');
});

test('composeGrid draws legs and omits accessory pixels when accessory is false', () => {
  const withAcc = composeGrid('pointcloud-3d', 'neutral', 0, true);
  const withoutAcc = composeGrid('pointcloud-3d', 'neutral', 0, false);

  // Antenna sits in rows 0..2; without accessory those rows are completely empty.
  assert.ok(ACCESSORIES['pointcloud-3d'][0].includes('R'));
  assert.ok(withAcc[0].includes('R'));
  assert.equal(withoutAcc[0], '.'.repeat(SIZE));
  assert.equal(withoutAcc[1], '.'.repeat(SIZE));
  assert.equal(withoutAcc[2], '.'.repeat(SIZE));

  // Audio headphones overwrite ear pixels on rows 5..8 only when accessory is enabled.
  const audioOn = composeGrid('audio', 'neutral', 0, true);
  const audioOff = composeGrid('audio', 'neutral', 0, false);
  assert.equal(audioOn[6][2], 'P');
  assert.equal(audioOff[6][2], 'B');

  // Tucked legs (frame 2) leave row 15 empty, standing (frame 0) does not.
  const stand = composeGrid('image-2d', 'neutral', 0, true);
  const tucked = composeGrid('image-2d', 'neutral', 2, true);
  assert.ok(stand[15].includes('D'));
  assert.equal(tucked[15], '.'.repeat(SIZE));
});

test('runs merges horizontal same-color pixels and covers every non-empty pixel exactly once', () => {
  for (const agent of AGENT_IDS) {
    const grid = composeGrid(agent, 'happy', 1, true);
    const resolve = colorForBody(LOOKS[agent].color);
    const merged = runs(grid, resolve);

    // Reconstruct pixel map from runs and check zero overlaps and exact equality.
    const seen = new Map<string, string>();
    for (const run of merged) {
      assert.ok(run.w >= 1);
      for (let dx = 0; dx < run.w; dx++) {
        const key = `${run.x + dx},${run.y}`;
        assert.equal(seen.has(key), false, `duplicate pixel ${key}`);
        seen.set(key, run.fill);
      }
    }

    let expectedCount = 0;
    for (let y = 0; y < grid.length; y++) {
      for (let x = 0; x < grid[y].length; x++) {
        const fill = resolve(grid[y][x]);
        if (fill) {
          expectedCount++;
          assert.equal(seen.get(`${x},${y}`), fill);
        } else {
          assert.equal(seen.has(`${x},${y}`), false);
        }
      }
    }
    assert.equal(seen.size, expectedCount);
    // Merging must significantly reduce rect count vs raw pixel count.
    assert.ok(merged.length < expectedCount);
  }

  // Adjacent identical colors on the same row must be merged into a single run.
  const simple = runs(['..BB..BBB.', 'KK'], colorForBody('#34c178'));
  assert.deepEqual(simple, [
    { x: 2, y: 0, w: 2, fill: '#34c178' },
    { x: 6, y: 0, w: 3, fill: '#34c178' },
    { x: 0, y: 1, w: 2, fill: '#1b1f24' },
  ]);

  // Every emote produces non-empty valid runs.
  for (const [name, grid] of Object.entries(EMOTES)) {
    const r = runs(grid, emoteColor);
    assert.ok(r.length > 0, name);
  }
});
