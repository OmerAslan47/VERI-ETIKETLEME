// Pure semantic mask helper tests: brush capsule stroke, eraser, preserve mode, non-recursive scanline flood fill,
// polygon rasterization, compact 4K patch undo and 100-step / 64 MB stack trimming.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyPatch,
  buildLut,
  extractPatch,
  floodFill,
  IGNORE_ID,
  paintBrushStroke,
  patchBytes,
  rasterizePolygon,
  trimUndoStack,
  UNDO_MAX_BYTES,
  UNDO_MAX_STEPS,
  type MaskPatch,
} from './mask.ts';

test('brush stroke capsule fill, eraser and preserve mode', () => {
  const w = 20, h = 20;
  const labels = new Uint8Array(w * h);

  // Horizontal stroke (2,2)->(10,2) with radius 1 produces a continuous line with no gaps
  const r1 = paintBrushStroke(labels, w, h, 2, 2, 10, 2, 1, 'circle', 1, false);
  assert.ok(r1 !== null);
  for (let x = 2; x <= 9; x++) {
    assert.equal(labels[2 * w + x], 1, `pixel (${x},2) should be painted`);
  }
  const countBefore = labels.filter((v) => v === 1).length;
  assert.ok(countBefore >= 8);

  // Preserve mode: painting class 2 over existing class 1 changes 0 pixels of class 1
  const r2 = paintBrushStroke(labels, w, h, 2, 2, 10, 2, 1, 'circle', 2, true);
  assert.equal(r2, null);
  assert.equal(labels.filter((v) => v === 1).length, countBefore);
  assert.equal(labels.filter((v) => v === 2).length, 0);

  // Eraser (value = 0) ignores preserve and erases
  const r3 = paintBrushStroke(labels, w, h, 2, 2, 10, 2, 1, 'circle', 0, true);
  assert.ok(r3 !== null);
  assert.equal(labels.filter((v) => v !== 0).length, 0);

  // Square brush tip paints a square area
  const r4 = paintBrushStroke(labels, w, h, 10, 10, 10, 10, 2, 'square', 3, false);
  assert.deepEqual(r4, { x0: 8, y0: 8, x1: 12, y1: 12 });
  assert.equal(labels.filter((v) => v === 3).length, 16);
});

test('non-recursive scanline floodFill fills only enclosed interior and respects preserve', () => {
  const w = 10, h = 10;
  const labels = new Uint8Array(w * h);
  // 1px border of class 1 around the 8x8 interior
  for (let x = 0; x < 10; x++) {
    labels[0 * w + x] = 1;
    labels[9 * w + x] = 1;
  }
  for (let y = 0; y < 10; y++) {
    labels[y * w + 0] = 1;
    labels[y * w + 9] = 1;
  }

  // Preserve blocks filling over the border (non-zero target)
  assert.equal(floodFill(labels, w, h, 0, 0, 2, true), null);

  // Filling the interior paints exact 8x8 = 64 pixels
  const dirty = floodFill(labels, w, h, 5, 5, 2, true);
  assert.deepEqual(dirty, { x0: 1, y0: 1, x1: 9, y1: 9 });
  assert.equal(labels.filter((v) => v === 2).length, 64);
  assert.equal(labels.filter((v) => v === 1).length, 36);
});

test('rasterizePolygon fills exact pixel count, supports Alt erase and preserve', () => {
  const w = 256, h = 256;
  const labels = new Uint8Array(w * h);
  const square: [number, number][] = [[140, 140], [200, 140], [200, 200], [140, 200]];
  const dirty = rasterizePolygon(labels, w, h, square, 2, false);
  assert.deepEqual(dirty, { x0: 140, y0: 140, x1: 200, y1: 200 });
  assert.equal(labels.filter((v) => v === 2).length, 3600);

  // Overlapping polygon with preserve keeps class 2 untouched and paints only background
  const overlap: [number, number][] = [[180, 140], [220, 140], [220, 200], [180, 200]];
  rasterizePolygon(labels, w, h, overlap, 3, true);
  assert.equal(labels.filter((v) => v === 2).length, 3600);
  assert.equal(labels.filter((v) => v === 3).length, 20 * 60);

  // Erase polygon (value 0) removes pixels
  rasterizePolygon(labels, w, h, [[150, 150], [160, 150], [160, 160], [150, 160]], 0, false);
  assert.equal(labels.filter((v) => v === 2).length, 3500);
});

test('4K compact undo patch is <= 1 KB for 10x10 edit, applies cleanly, and stack enforces 100 steps / 64 MB cap', () => {
  const w = 3840, h = 2160;
  const labels = new Uint8Array(w * h);
  const before = new Uint8Array(labels);
  const rect = rasterizePolygon(labels, w, h, [[100, 100], [110, 100], [110, 110], [100, 110]], 1, false);
  assert.deepEqual(rect, { x0: 100, y0: 100, x1: 110, y1: 110 });
  const patch = extractPatch(before, labels, w, rect!);
  assert.equal(patchBytes(patch), 200);
  assert.ok(patchBytes(patch) <= 1024);

  // Undo restores all zeros; redo restores the 10x10 square
  applyPatch(labels, w, patch, 'undo');
  assert.equal(labels[105 * w + 105], 0);
  applyPatch(labels, w, patch, 'redo');
  assert.equal(labels[105 * w + 105], 1);

  // Step cap (100)
  const many = Array.from({ length: 120 }, (_, i) => i);
  const cappedSteps = trimUndoStack(many, UNDO_MAX_STEPS, UNDO_MAX_BYTES, () => 100);
  assert.equal(cappedSteps.length, 100);
  assert.equal(cappedSteps[0], 20);

  // Byte cap (64 MB): 5 patches of 20 MB each -> drops oldest 2 so 3 remain (60 MB <= 64 MB)
  const makeBig = (id: number): MaskPatch => ({
    x: id, y: 0, w: 1, h: 1,
    before: new Uint8Array(10 * 1024 * 1024),
    after: new Uint8Array(10 * 1024 * 1024),
  });
  const bigStack = [makeBig(1), makeBig(2), makeBig(3), makeBig(4), makeBig(5)];
  const cappedBytes = trimUndoStack(bigStack, UNDO_MAX_STEPS, UNDO_MAX_BYTES, patchBytes);
  assert.equal(cappedBytes.length, 3);
  assert.deepEqual(cappedBytes.map((p) => p.x), [3, 4, 5]);
});

test('buildLut sets 0 transparent, class colors in ABGR, and 255 neutral gray', () => {
  const lut = buildLut([{ id: 1, name: 'yol', color: '#804020' }]);
  assert.equal(lut[0], 0x00000000);
  assert.equal(lut[1], 0xff204080);
  assert.equal(lut[IGNORE_ID], 0xffc8c8c8);
});
