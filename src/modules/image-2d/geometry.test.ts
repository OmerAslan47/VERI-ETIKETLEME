import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  area,
  contains,
  corners,
  fitView,
  fitWidthView,
  insertPoint,
  moveCorner,
  moveShape,
  nearestEdge,
  nearestPoint,
  pasteInside,
  pick,
  rectFrom,
  removePoint,
  toImage,
  toScreen,
  wheelFactor,
  zoomAt,
  ZOOM_STEP,
  type Shape,
} from './geometry.ts';

const rect = (id: number, x0: number, y0: number, x1: number, y1: number): Shape => ({
  id, src: null, kind: 'rectangle', label: 'a', points: [[x0, y0], [x1, y1]],
});
const tri: Shape = { id: 9, src: null, kind: 'polygon', label: 'b', points: [[0, 0], [10, 0], [0, 10]] };

test('rectangles are kept as min and max corners', () => {
  assert.deepEqual(rectFrom([10, 2], [3, 8]), [[3, 2], [10, 8]]);
  assert.deepEqual(corners(rect(1, 1, 2, 5, 6)), [[1, 2], [5, 2], [5, 6], [1, 6]]);
  assert.equal(area(rect(1, 0, 0, 4, 5)), 20);
  assert.equal(area(tri), 50);
});

test('hit testing picks the smallest shape under the point', () => {
  assert.equal(contains(tri, [2, 2]), true);
  assert.equal(contains(tri, [8, 8]), false);
  const big = rect(1, 0, 0, 100, 100);
  const small = rect(2, 10, 10, 20, 20);
  assert.equal(pick([small, big], [15, 15])?.id, 2);
  assert.equal(pick([big, small], [15, 15])?.id, 2);
  assert.equal(pick([big, small], [50, 50])?.id, 1);
  assert.equal(pick([big], [150, 50]), null);
});

test('nearest point and edge respect the distance limit', () => {
  assert.equal(nearestPoint(tri.points, [9, 1], 2), 1);
  assert.equal(nearestPoint(tri.points, [5, 5], 2), -1);
  assert.deepEqual(nearestEdge(tri.points, [5, 1], 2), { index: 0, point: [5, 0] });
  // The closing edge, from the last point back to the first.
  assert.deepEqual(nearestEdge(tri.points, [-1, 5], 2), { index: 2, point: [0, 5] });
  assert.equal(nearestEdge(tri.points, [3, 3], 1), null);
});

test('moving stops at the image border without changing the size', () => {
  assert.deepEqual(moveShape(rect(1, 10, 10, 30, 20), 100, -50, 50, 40).points, [[30, 0], [50, 10]]);
  assert.deepEqual(moveShape(tri, 5, 5, 100, 100).points, [[5, 5], [15, 5], [5, 15]]);
});

test('dragging a corner keeps the opposite corner; polygon points are added and removed', () => {
  // Corner 2 (max) dragged past corner 0: the box flips and stays [min, max].
  assert.deepEqual(moveCorner(rect(1, 10, 10, 20, 20), 2, [5, 30]).points, [[5, 10], [10, 30]]);
  assert.deepEqual(moveCorner(rect(1, 10, 10, 20, 20), 1, [25, 5]).points, [[10, 5], [25, 20]]);
  assert.deepEqual(moveCorner(tri, 1, [12, 1]).points, [[0, 0], [12, 1], [0, 10]]);
  const four = insertPoint(tri, 0, [5, -1]);
  assert.deepEqual(four.points, [[0, 0], [5, -1], [10, 0], [0, 10]]);
  assert.deepEqual(removePoint(four, 1).points, tri.points);
  assert.equal(removePoint(tri, 0), tri);
});

test('fit centers the image; zoom keeps the point under the cursor', () => {
  const view = fitView(200, 100, 432, 432, 16);
  assert.deepEqual(view, { scale: 2, x: 16, y: 116 });
  const zoomed = zoomAt(view, 1.5, 100, 200);
  const before = toImage(view, 100, 200);
  const after = toImage(zoomed, 100, 200);
  assert.ok(Math.abs(before[0] - after[0]) < 1e-9 && Math.abs(before[1] - after[1]) < 1e-9);
  assert.deepEqual(toScreen(view, toImage(view, 37, 41)), [37, 41]);
  assert.equal(zoomAt(view, 1e6, 0, 0).scale, 64);
  assert.equal(fitView(2, 2, 1000, 1000).scale, 8);
});

test('fit width fills the width; a tall image starts at its top', () => {
  assert.deepEqual(fitWidthView(200, 100, 432, 432, 16), { scale: 2, x: 16, y: 116 });
  assert.deepEqual(fitWidthView(100, 1000, 232, 400, 16), { scale: 2, x: 16, y: 16 });
});

test('wheel zoom: one mouse notch is one step, a pinch is quicker per pixel, a burst stays bounded', () => {
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  near(wheelFactor(-100, 0, false), ZOOM_STEP);
  near(wheelFactor(100, 0, false), 1 / ZOOM_STEP);
  near(wheelFactor(-100, 0, true), ZOOM_STEP); // Ctrl+wheel: same notch
  near(wheelFactor(-3, 1, false), Math.exp(Math.log(ZOOM_STEP) * 0.48)); // 3 lines = 48 px
  near(wheelFactor(-5, 0, true), Math.exp(Math.log(ZOOM_STEP) / 6)); // pinch: 5 px counts as 16.7
  near(wheelFactor(-10000, 0, false), ZOOM_STEP ** 3);
  near(wheelFactor(1, 2, false, 800), 1 / ZOOM_STEP ** 3);
});

test('pasting keeps shapes inside a smaller image and drops what falls outside', () => {
  assert.deepEqual(pasteInside(rect(1, 10, 10, 80, 30), 50, 40), [[10, 10], [50, 30]]);
  assert.equal(pasteInside(rect(1, 60, 10, 80, 30), 50, 40), null);
  assert.deepEqual(pasteInside(tri, 100, 100), tri.points);
  assert.equal(pasteInside({ ...tri, points: [[60, 0], [70, 0], [60, 10]] }, 50, 50), null);
});
