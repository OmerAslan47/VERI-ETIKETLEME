import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  angleBetween,
  area,
  contains,
  corners,
  degrees,
  fitView,
  fitWidthView,
  insertPoint,
  insideImage,
  moveCorner,
  moveShape,
  nearestEdge,
  nearestPoint,
  obbFrom,
  obbPoints,
  pasteInside,
  pick,
  rectFrom,
  removePoint,
  rotateShape,
  rotationHandle,
  toImage,
  toScreen,
  wheelFactor,
  zoomAt,
  ZOOM_STEP,
  type Point,
  type Shape,
} from './geometry.ts';

const rect = (id: number, x0: number, y0: number, x1: number, y1: number): Shape => ({
  id, src: null, group: null, difficult: false, kind: 'rectangle', label: 'a', points: [[x0, y0], [x1, y1]],
});
const tri: Shape = { id: 9, src: null, group: null, difficult: false, kind: 'polygon', label: 'b', points: [[0, 0], [10, 0], [0, 10]] };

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
  // Already sticking out left: cannot go further out, can move inward without jumping, still moves on y.
  const outLeft = rect(2, -10, 5, 20, 15);
  assert.deepEqual(moveShape(outLeft, -1, 0, 50, 40).points, [[-10, 5], [20, 15]]);
  assert.deepEqual(moveShape(outLeft, 1, 2, 50, 40).points, [[-9, 7], [21, 17]]);
  // Wider than the image: cannot move on x, can still move on y.
  const wider = rect(3, -10, 5, 60, 15);
  assert.deepEqual(moveShape(wider, -5, 3, 50, 40).points, [[-10, 8], [60, 18]]);
  assert.deepEqual(moveShape(wider, 5, -2, 50, 40).points, [[-10, 3], [60, 13]]);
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

const rot = (points: Point[]): Shape => ({ id: 7, src: null, group: null, difficult: false, kind: 'rotation', label: 'r', points });
const nearPts = (a: Point[] | null, b: Point[]) => {
  assert.ok(a && a.length === b.length && a.every((p, i) => Math.abs(p[0] - b[i][0]) < 1e-9 && Math.abs(p[1] - b[i][1]) < 1e-9), `${JSON.stringify(a)} != ${JSON.stringify(b)}`);
};
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
// Clockwise on screen (y down): the canonical winding.
const cross = ([p0, p1, , p3]: Point[]) => (p1[0] - p0[0]) * (p3[1] - p0[1]) - (p1[1] - p0[1]) * (p3[0] - p0[0]);
const box20x10: Point[] = [[0, 0], [20, 0], [20, 10], [0, 10]];
const diamond: Point[] = [[10, 10], [20, 20], [10, 30], [0, 20]];

test('oriented boxes: canonical corners from center, size and angle, either winding read', () => {
  nearPts(obbPoints({ cx: 10, cy: 5, w: 20, h: 10, angle: 0 }), box20x10);
  assert.deepEqual(obbFrom(box20x10), { cx: 10, cy: 5, w: 20, h: 10, angle: 0 });
  const o = obbFrom(diamond);
  near(o.angle, Math.PI / 4);
  near(o.w, Math.SQRT2 * 10);
  nearPts(obbPoints(o), diamond);
  // Counter-clockwise corners give the same box, written back canonical.
  const ccw: Point[] = [[0, 0], [0, 10], [20, 10], [20, 0]];
  const back = obbPoints(obbFrom(ccw));
  nearPts(back, [[20, 0], [20, 10], [0, 10], [0, 0]]);
  assert.ok(cross(back) > 0 && cross(ccw) < 0);
  near(obbFrom(back).angle, Math.atan2(back[1][1] - back[0][1], back[1][0] - back[0][0]));
});

test('rotation shapes: corners, hit testing, area, moving', () => {
  const d = rot(diamond);
  assert.equal(corners(d), d.points);
  assert.equal(contains(d, [10, 20]), true);
  assert.equal(contains(d, [1, 11]), false);
  assert.equal(area(d), 200);
  assert.equal(pick([rect(1, 0, 0, 100, 100), d], [10, 20])?.id, 7);
  nearPts(moveShape(d, 100, 0, 30, 40).points, [[20, 10], [30, 20], [20, 30], [10, 20]]);
  assert.equal(insertPoint(d, 0, [15, 14]), d);
  assert.equal(removePoint(d, 0), d);
});

test('dragging a rotation corner keeps the opposite corner and the angle; flips; refuses under 1 px', () => {
  const sq = rot([[10, 10], [20, 10], [20, 20], [10, 20]]);
  // Past the opposite corner: flips like a rectangle and comes back canonical.
  nearPts(moveCorner(sq, 2, [5, 30]).points, [[5, 10], [10, 10], [10, 30], [5, 30]]);
  nearPts(moveCorner(sq, 1, [25, 5]).points, [[10, 5], [25, 5], [25, 20], [10, 20]]);
  // A turned box: p is projected onto its own axes.
  const moved = moveCorner(rot(diamond), 2, [10, 40]).points;
  nearPts([moved[0], moved[2]], [[10, 10], [10, 40]]);
  near(obbFrom(moved).angle, Math.PI / 4);
  // Counter-clockwise input: same box, canonical output.
  const ccw = moveCorner(rot([[10, 10], [0, 20], [10, 30], [20, 20]]), 2, [10, 40]).points;
  assert.ok(cross(ccw) > 0);
  for (const p of [[10, 10], [10, 40]] as Point[]) assert.ok(ccw.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-9));
  near(area(rot(ccw)), 450);
  assert.equal(moveCorner(sq, 2, [10.5, 30]), sq);
  assert.equal(moveCorner(sq, 2, [30, 10.9]), sq);
});

test('rotating, bounds, the rotate handle and the drag angle', () => {
  nearPts(rotateShape(rot(box20x10), Math.PI / 2).points, [[15, -5], [15, 15], [5, 15], [5, -5]]);
  const r = rect(1, 0, 0, 5, 5);
  assert.equal(rotateShape(r, 0), r);
  assert.equal(rotateShape(tri, 1), tri);
  assert.equal(insideImage(rot(box20x10), 20, 10), true);
  assert.equal(insideImage(rot(box20x10), 19.99, 10), false);
  assert.equal(insideImage(rot([[-1e-7, 0], [20, 0], [20, 10], [-1e-7, 10]]), 20, 10), true);
  assert.equal(insideImage(rot([[-1e-5, 0], [20, 0], [20, 10], [-1e-5, 10]]), 20, 10), false);
  nearPts([rotationHandle(rot(box20x10), 5)], [[10, -5]]);
  nearPts([rotationHandle(rot(diamond), Math.SQRT2)], [[16, 14]]);
  nearPts([rotationHandle(rot([[0, 0], [0, 10], [20, 10], [20, 0]]), 5)], [[-5, 5]]);
  near(angleBetween([0, 0], [1, 0], [0, 1]), Math.PI / 2); // clockwise on screen is positive
  near(angleBetween([5, 5], [6, 5], [5, 4]), -Math.PI / 2);
  assert.equal(angleBetween([0, 0], [-1, 0], [1, 0]), Math.PI); // -π maps to π
  assert.equal(angleBetween([0, 0], [1, 0], [-1, 0]), Math.PI);
});

test('rotating a rectangle promotes it to a canonical rotation; delta 0 leaves it unchanged', () => {
  const delta = (10 * Math.PI) / 180;
  for (const r of [rect(1, 10, 20, 50, 40), rect(2, 50, 40, 10, 20), rect(3, 50, 20, 10, 40)]) {
    assert.equal(rotateShape(r, 0), r);
    const out = rotateShape(r, delta);
    assert.equal(out.kind, 'rotation');
    assert.equal(out.points.length, 4);
    assert.ok(cross(out.points) > 0);
    const o = obbFrom(out.points);
    near(o.cx, 30);
    near(o.cy, 30);
    near(o.w, 40);
    near(o.h, 20);
    near(o.angle, delta);
  }
});

test('pasting a rotation moves it inside without resizing; null if it cannot fit', () => {
  nearPts(pasteInside(rot([[40, 10], [60, 10], [60, 20], [40, 20]]), 50, 40), [[30, 10], [50, 10], [50, 20], [30, 20]]);
  nearPts(pasteInside(rot([[-5, -5], [5, -5], [5, 5], [-5, 5]]), 50, 50), [[0, 0], [10, 0], [10, 10], [0, 10]]);
  nearPts(pasteInside(rot(diamond), 50, 50), diamond);
  assert.equal(pasteInside(rot(diamond), 15, 40), null);
});

test('degrees rounds to 0.1° before modulo so a full turn shows 0, never 360', () => {
  let turned = rot(box20x10);
  for (let i = 0; i < 36; i++) turned = rotateShape(turned, (10 * Math.PI) / 180);
  assert.equal(degrees(turned), 0);
  assert.equal(degrees(rotateShape(rot(box20x10), (-0.02 * Math.PI) / 180)), 0);
  assert.equal(degrees(rotateShape(rot(box20x10), (-0.06 * Math.PI) / 180)), 359.9);
  assert.equal(degrees(rot(diamond)), 45);
});

test('point shapes: corners, contains false, move, moveCorner, pasteInside, insertPoint/removePoint', () => {
  const pt = (x: number, y: number): Shape => ({ id: 12, src: null, group: null, difficult: false, kind: 'point', label: 'k', points: [[x, y]] });
  const p = pt(15, 25);
  assert.deepEqual(corners(p), [[15, 25]]);
  assert.equal(contains(p, [15, 25]), false);
  assert.equal(pick([rect(1, 0, 0, 100, 100), p], [15, 25])?.id, 1);
  assert.deepEqual(moveShape(p, 10, -5, 50, 40).points, [[25, 20]]);
  assert.deepEqual(moveShape(p, 100, -100, 50, 40).points, [[50, 0]]);
  assert.deepEqual(moveCorner(p, 0, [30, 35]).points, [[30, 35]]);
  assert.deepEqual(pasteInside(p, 50, 40), [[15, 25]]);
  assert.deepEqual(pasteInside(pt(80, -10), 50, 40), [[50, 0]]);
  assert.equal(insertPoint(p, 0, [20, 20]), p);
  assert.equal(removePoint(p, 0), p);
  assert.equal(rotateShape(p, 1), p);
});
