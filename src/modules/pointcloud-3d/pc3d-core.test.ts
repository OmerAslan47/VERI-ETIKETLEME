import assert from 'node:assert/strict';
import test from 'node:test';
import { OrbitCamera } from './gl/camera.ts';
import { project } from './gl/math.ts';
import {
  MIN_CUBOID_SIZE,
  absoluteToRelativeZ,
  applyLabel,
  buildFaceAdjacency,
  capsulePolygon,
  circlePolygon,
  computeFaceNormals,
  copyCuboids,
  countInCuboid,
  cuboidCorners,
  cuboidFromFootprint,
  fitCuboid,
  growByAngle,
  inCuboid,
  indicesInCuboid,
  labelClassId,
  labelCounts,
  labelDiffBytes,
  labelInstanceId,
  mergeLabelDiffs,
  moveCuboidLocal,
  nextInstanceId,
  normYaw,
  packLabel,
  pushLabelDiff,
  rectPolygon,
  relativeToAbsoluteZ,
  resizeCuboidFace,
  revertDiff,
  selectInPolygon,
  toAbsoluteCuboid,
  toRelativeCuboid,
  type CuboidRecord,
} from './pc3d-core.ts';

function assertNear(a: number, b: number, eps = 1e-6, msg?: string) {
  assert.ok(Math.abs(a - b) <= eps, msg ?? `expected ${a} ≈ ${b} (eps=${eps})`);
}

test('normYaw normalizes angles into (-PI, PI]', () => {
  assert.equal(normYaw(0), 0);
  assert.equal(Object.is(normYaw(-0), -0), false);
  assertNear(normYaw(Math.PI), Math.PI, 1e-12);
  assertNear(normYaw(-Math.PI), Math.PI, 1e-12);
  assertNear(normYaw(3 * Math.PI), Math.PI, 1e-12);
  assertNear(normYaw(-2 * Math.PI + 0.5), 0.5, 1e-12);
});

test('cuboidCorners respects documented order and yaw rotation', () => {
  // Rotated 90 deg CCW: local +x -> world +y, local +y -> world -x
  const c = { center: [10, 20, 3] as [number, number, number], size: [4, 2, 6] as [number, number, number], yaw: Math.PI / 2 };
  const corners = cuboidCorners(c);
  assert.equal(corners.length, 8);
  // Corner 0: front-left-bottom (+hx=+2 in +y -> y=22, +hy=+1 in -x -> x=9, -hz=-3 -> z=0)
  assertNear(corners[0][0], 9);
  assertNear(corners[0][1], 22);
  assertNear(corners[0][2], 0);
  // Corner 6: back-right-top (-hx in +y -> y=18, -hy in -x -> x=11, +hz -> z=6)
  assertNear(corners[6][0], 11);
  assertNear(corners[6][1], 18);
  assertNear(corners[6][2], 6);
});

test('inCuboid, countInCuboid, and indicesInCuboid handle rotation and hidden mask', () => {
  const c = { center: [5, 0, 1] as [number, number, number], size: [4, 2, 2] as [number, number, number], yaw: Math.PI / 4 };
  const pts = new Float32Array([
    5, 0, 1,         // 0: center -> inside
    6, 1, 1.5,       // 1: along +x rotated 45 deg (dist sqrt(2) <= 2) -> inside
    6, 1, 1.5,       // 2: hidden duplicate -> ignored
    5, 3, 1,         // 3: outside
    5, 0, 2.5,       // 4: above z -> outside
  ]);
  const hidden = new Uint8Array([0, 0, 1, 0, 0]);
  assert.equal(inCuboid([5, 0, 1], c), true);
  assert.equal(inCuboid([5, 3, 1], c), false);
  assert.equal(countInCuboid(pts, hidden, 5, c), 2);
  assert.deepEqual(indicesInCuboid(pts, hidden, 5, c), [0, 1]);
});

test('fitCuboid keeps yaw, uses 10% enlarged candidates, and excludes ground points within 0.15m of bottom', () => {
  // Car rotated by 30 deg at center [10, 5, 1]
  const yaw = Math.PI / 6;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const toWorld = (lx: number, ly: number, lz: number): [number, number, number] => [
    10 + lx * cos - ly * sin,
    5 + lx * sin + ly * cos,
    1 + lz,
  ];

  // Car body points: lx in [-1.5, 1.5], ly in [-0.7, 0.7], lz in [-0.6, 0.8] (world z in [0.4, 1.8])
  // Ground points under and wider than the car: lz = -0.8 (world z = 0.2, bottom), lx = ±2.1, ly = ±1.0
  // Notice enlarged box (+10% of size [4, 2, 2] -> half [2.2, 1.1, 1.1]) captures these wide ground points!
  const rawPts: [number, number, number][] = [
    // Ground points at bottom = -0.8 (within 0.15m guard: -0.8 and -0.7)
    toWorld(-2.1, -1.0, -0.8),
    toWorld(2.1, 1.0, -0.72),
    toWorld(0, 0, -0.8),
    // Object points strictly above bottom + 0.15 (-0.65)
    toWorld(-1.5, -0.7, -0.5),
    toWorld(1.5, 0.7, 0.8),
    toWorld(0, 0, 0.2),
  ];
  const positions = new Float32Array(rawPts.flat());
  const box = { id: 1, label: 'car', center: [10, 5, 1] as [number, number, number], size: [4, 2, 2] as [number, number, number], yaw };

  const res = fitCuboid(box, positions, null, rawPts.length);
  assert.equal(res.fitted, true);
  assert.equal(res.count, rawPts.length);
  assertNear(res.cuboid.yaw, yaw, 1e-12);
  // x/y extent must match object [-1.5..1.5] = 3.0 and [-0.7..0.7] = 1.4, NOT widened by ground (±2.1, ±1.0)!
  assertNear(res.cuboid.size[0], 3.0, 1e-4);
  assertNear(res.cuboid.size[1], 1.4, 1e-4);
  // z extent: bottom = -0.8, top = 0.8 -> height = 1.6, center z = 1 + 0 = 1.0
  assertNear(res.cuboid.size[2], 1.6, 1e-4);
  assertNear(res.cuboid.center[0], 10, 1e-4);
  assertNear(res.cuboid.center[1], 5, 1e-4);
  assertNear(res.cuboid.center[2], 1.0, 1e-4);

  // Empty area -> unchanged + fitted: false
  const emptyBox = { ...box, center: [500, 500, 10] as [number, number, number] };
  const emptyRes = fitCuboid(emptyBox, positions, null, rawPts.length);
  assert.equal(emptyRes.fitted, false);
  assert.equal(emptyRes.count, 0);
  assert.deepEqual(emptyRes.cuboid, emptyBox);
});

test('cuboidFromFootprint uses points z range or defaults to [medianZ, medianZ + 1.5] when empty', () => {
  const positions = new Float32Array([
    1, 1, -1.0,
    2, 2, -1.0,
    3, 3, -1.0,
    10, 5, -0.5,
    11, 6, 1.3,
  ]);
  const hit = cuboidFromFootprint([9.5, 4.5], [11.5, 6.5], positions, null, 5);
  assert.equal(hit.inside, 2);
  assertNear(hit.center[0], 10.5);
  assertNear(hit.center[1], 5.5);
  assertNear(hit.center[2], 0.4);
  assertNear(hit.size[0], 2.0);
  assertNear(hit.size[1], 2.0);
  assertNear(hit.size[2], 1.8);

  // Empty footprint -> median z is -1.0 -> z in [-1.0, 0.5], center z = -0.25, size z = 1.5
  const empty = cuboidFromFootprint([50, 50], [54, 52], positions, null, 5);
  assert.equal(empty.inside, 0);
  assertNear(empty.size[2], 1.5);
  assertNear(empty.center[2], -0.25);
});

test('copyCuboids appends only unused ids and replaces nothing', () => {
  const existing: CuboidRecord[] = [
    { id: 1, label: 'car', center: [1, 2, 3], size: [4, 2, 1.5], yaw: 0.1 },
    { id: 3, label: 'bus', center: [5, 6, 1], size: [10, 2.5, 3], yaw: 0 },
  ];
  const prev: CuboidRecord[] = [
    { id: 1, label: 'truck', center: [99, 99, 99], size: [8, 2.5, 3], yaw: 1 },
    { id: 2, label: 'pedestrian', center: [3, 4, 0], size: [0.8, 0.8, 1.7], yaw: -0.2 },
  ];
  const merged = copyCuboids(existing, prev);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].label, 'car');
  assert.deepEqual(merged[0].center, [1, 2, 3]);
  assert.equal(merged[1].id, 3);
  assert.equal(merged[2].id, 2);
  assert.equal(merged[2].label, 'pedestrian');
});

test('origin-relative <-> absolute round trip preserves large UTM coordinates to 1e-6', () => {
  const origin: [number, number, number] = [500000.123, 4000000.456, 12.5];
  const input: CuboidRecord = {
    id: 7,
    label: 'car',
    center: [500012.345678, 3999987.654321, 13.789012],
    size: [4.4, 1.85, 1.6],
    yaw: 0.314159,
  };
  const rel = toRelativeCuboid(input, origin);
  assert.ok(Math.abs(rel.center[0]) < 100);
  const abs = toAbsoluteCuboid(rel, origin);
  assertNear(abs.center[0], input.center[0], 1e-6);
  assertNear(abs.center[1], input.center[1], 1e-6);
  assertNear(abs.center[2], input.center[2], 1e-6);
  assert.deepEqual(abs.size, input.size);
  assertNear(abs.yaw, input.yaw, 1e-12);
});

test('resizeCuboidFace keeps opposite face fixed and respects MIN_CUBOID_SIZE', () => {
  const yaw = 0.7;
  const c = { center: [4, -2, 1] as [number, number, number], size: [4, 2, 2] as [number, number, number], yaw };
  const before = cuboidCorners(c);
  // Drag front (+x) face outward from +2 to +3.5
  const resized = resizeCuboidFace(c, 0, 1, 3.5);
  assertNear(resized.size[0], 5.5, 1e-6);
  const after = cuboidCorners(resized);
  // Back corners (indices 2, 3, 6, 7) must remain fixed in world space
  for (const idx of [2, 3, 6, 7]) {
    assertNear(after[idx][0], before[idx][0], 1e-6);
    assertNear(after[idx][1], before[idx][1], 1e-6);
    assertNear(after[idx][2], before[idx][2], 1e-6);
  }

  // Clamp to MIN_CUBOID_SIZE
  const tiny = resizeCuboidFace(c, 1, -1, 100);
  assertNear(tiny.size[1], MIN_CUBOID_SIZE, 1e-6);

  // moveCuboidLocal shifts along local +x
  const moved = moveCuboidLocal(c, 1, 0, 0);
  assertNear(moved.center[0], c.center[0] + Math.cos(yaw), 1e-6);
  assertNear(moved.center[1], c.center[1] + Math.sin(yaw), 1e-6);
  assertNear(moved.center[2], c.center[2], 1e-6);
});

test('packLabel, labelClassId, and labelInstanceId handle full uint32 bit layout', () => {
  assert.equal(packLabel(0, 5), 0);
  assert.equal(packLabel(1, 0), 1);
  const packed = packLabel(12, 40000);
  assert.equal(packed >>> 0, packed);
  assert.equal(labelClassId(packed), 12);
  assert.equal(labelInstanceId(packed), 40000);
  const buf = new Uint32Array([packed]);
  assert.equal(buf[0], packed);
});

test('selectInPolygon selects cylinder through depth and respects hidden, zClip, hideLabeled, and protect', () => {
  const cam = new OrbitCamera('perspective');
  cam.target = [0, 0, 0];
  cam.yaw = 0;
  cam.pitch = 0.2;
  cam.distance = 20;
  const w = 800;
  const h = 600;
  const mvp = cam.mvp(w / h);

  // Points: 0 near center, 1 deeper along view ray, 2 hidden at center, 3 clipped by z,
  // 4 far off to side, 5 behind camera, 6 labeled other class (2), 7 labeled active class (1)
  const rawPts: [number, number, number][] = [
    [0, 0, 0],        // 0: inside
    [-5, 0, -1],      // 1: deeper along -x (still near center)
    [0, 0, 0],        // 2: hidden
    [0, 0, 5],        // 3: z > zMax
    [0, 20, 0],       // 4: far outside screen bbox
    [40, 0, 10],      // 5: behind camera (eye is at ~[19.6, 0, 4])
    [0.2, 0.2, 0],    // 6: class 2
    [-0.2, -0.2, 0],  // 7: class 1
  ];
  const positions = new Float32Array(rawPts.flat());
  const hidden = new Uint8Array([0, 0, 1, 0, 0, 0, 0, 0]);
  const labels = new Uint32Array([0, 0, 0, 0, 0, 0, packLabel(2, 1), packLabel(1, 0)]);

  const [cx, cy] = project(mvp, [0, 0, 0], w, h);
  // Concave pentagon / diamond enclosing center
  const lasso: [number, number][] = [
    [cx - 80, cy - 80],
    [cx + 80, cy - 80],
    [cx + 80, cy + 80],
    [cx - 80, cy + 80],
    [cx - 75, cy],
  ];

  // Basic selection (no zClip, no label filter)
  const basic = selectInPolygon(positions, hidden, rawPts.length, mvp, w, h, lasso);
  assert.deepEqual(Array.from(basic), [0, 1, 6, 7]);

  // With zClip [-0.5, 1.0]: excludes index 1 (z=-1) and 3 (z=5)
  const clipped = selectInPolygon(positions, hidden, rawPts.length, mvp, w, h, lasso, {
    zClip: [-0.5, 1.0],
  });
  assert.deepEqual(Array.from(clipped), [0, 6, 7]);

  // With protect / skipLabeled + activeClassId=1: skips index 6 (class 2), keeps 0, 1 (unlabeled) and 7 (class 1)
  const protectedSel = selectInPolygon(positions, hidden, rawPts.length, mvp, w, h, lasso, {
    labels,
    skipLabeled: true,
    activeClassId: 1,
  });
  assert.deepEqual(Array.from(protectedSel), [0, 1, 7]);

  // With hideLabeled: skips both 6 and 7
  const hideSel = selectInPolygon(positions, hidden, rawPts.length, mvp, w, h, lasso, {
    labels,
    hideLabeled: true,
  });
  assert.deepEqual(Array.from(hideSel), [0, 1]);

  // Rectangle fast path matches expected set
  const rect = rectPolygon(cx - 80, cy - 80, cx + 80, cy + 80);
  const rectSel = selectInPolygon(positions, hidden, rawPts.length, mvp, w, h, rect);
  assert.deepEqual(Array.from(rectSel), [0, 1, 6, 7]);

  // Brush circle + capsule
  const circle = circlePolygon(cx, cy, 40);
  const circleSel = selectInPolygon(positions, hidden, rawPts.length, mvp, w, h, circle);
  assert.ok(circleSel.includes(0));
  assert.ok(!circleSel.includes(2));
  assert.ok(!circleSel.includes(4));

  const cap = capsulePolygon(cx - 20, cy, cx + 20, cy, 30);
  const capSel = selectInPolygon(positions, hidden, rawPts.length, mvp, w, h, cap);
  assert.ok(capSel.includes(0));
  assert.ok(!capSel.includes(4));
});

test('selectInPolygon works in orthographic top view', () => {
  const cam = new OrbitCamera('top');
  cam.target = [0, 0, 0];
  cam.orthoHalfHeight = 10;
  const w = 400;
  const h = 400;
  const mvp = cam.mvp(w / h);

  const positions = new Float32Array([
    0, 0, -5,   // 0: center, low z
    0, 0, 15,   // 1: center, high z (same screen pixel -> cylinder selects both)
    8, 0, 0,    // 2: near top edge
  ]);
  const [cx, cy] = project(mvp, [0, 0, 0], w, h);
  const sel = selectInPolygon(positions, null, 3, mvp, w, h, circlePolygon(cx, cy, 25));
  assert.deepEqual(Array.from(sel), [0, 1]);
});

test('applyLabel, revertDiff, mergeLabelDiffs, and pushLabelDiff (step + byte caps)', () => {
  const labels = new Uint32Array([0, packLabel(1, 0), 0, packLabel(2, 1), 0]);
  const v = packLabel(3, 2);
  // Index 1 changes, index 2 changes, duplicate index 2 is ignored, out-of-range 99 ignored
  const diff = applyLabel(labels, [1, 2, 2, 99], v);
  assert.deepEqual(Array.from(diff.indices), [1, 2]);
  assert.deepEqual(Array.from(diff.before), [packLabel(1, 0), 0]);
  assert.equal(diff.min, 1);
  assert.equal(diff.max, 2);
  assert.equal(labels[1], v);
  assert.equal(labels[2], v);

  // Undo restores exact prior state and returns redo diff
  const redoDiff = revertDiff(labels, diff);
  assert.equal(labels[1], packLabel(1, 0));
  assert.equal(labels[2], 0);
  // Redo re-applies
  revertDiff(labels, redoDiff);
  assert.equal(labels[1], v);
  assert.equal(labels[2], v);

  // Merge two disjoint diffs (brush drag)
  const d1 = applyLabel(labels, [0], packLabel(4, 0));
  const d2 = applyLabel(labels, [4], packLabel(4, 0));
  const merged = mergeLabelDiffs([d1, d2]);
  assert.deepEqual(Array.from(merged.indices), [0, 4]);
  assert.equal(merged.min, 0);
  assert.equal(merged.max, 4);

  // Step cap and byte cap eviction
  let stack = pushLabelDiff([], d1, 2, 1024);
  stack = pushLabelDiff(stack, d2, 2, 1024);
  stack = pushLabelDiff(stack, diff, 2, 1024);
  assert.equal(stack.length, 2);
  assert.deepEqual(Array.from(stack[0].indices), [4]);
  assert.deepEqual(Array.from(stack[1].indices), [1, 2]);

  // Byte cap: each index costs 8 bytes; diff has 2 indices = 16 bytes, d2 has 1 = 8 bytes (total 24 > 16)
  assert.equal(labelDiffBytes(diff), 16);
  const capped = pushLabelDiff([d2], diff, 100, 16);
  assert.equal(capped.length, 1);
  assert.deepEqual(Array.from(capped[0].indices), [1, 2]);
});

test('labelCounts and nextInstanceId handle hidden rows and globally unique instance ids', () => {
  const labels = new Uint32Array([
    0,
    packLabel(1, 0),
    packLabel(1, 2),
    packLabel(3, 5),
    0,
  ]);
  assert.deepEqual(labelCounts(labels), { 0: 2, 1: 2, 3: 1 });
  const hidden = new Uint8Array([0, 0, 0, 0, 1]);
  assert.deepEqual(labelCounts(labels, hidden), { 0: 1, 1: 2, 3: 1 });

  assert.equal(nextInstanceId([]), 1);
  assert.equal(nextInstanceId([{ id: 1, classId: 1 }, { id: 3, classId: 2 }]), 4);
  // Considers instance ids already present in labels buffer
  assert.equal(nextInstanceId([{ id: 1, classId: 1 }], labels), 6);
  // Finds lowest free id when max reaches 65535
  assert.equal(nextInstanceId([{ id: 1, classId: 1 }, { id: 65535, classId: 2 }]), 2);
});

test('selectInPolygon grid accelerator matches exact ray-casting on >= 2048 points with concave polygon', () => {
  const cam = new OrbitCamera('perspective');
  cam.fit({ min: [-20, -20, -2], max: [20, 20, 2] });
  const w = 640;
  const h = 480;
  const mvp = cam.mvp(w / h);
  const rows = 4000;
  const positions = new Float32Array(rows * 3);
  for (let i = 0; i < rows; i++) {
    positions[i * 3] = ((i * 73) % 400) * 0.1 - 20;
    positions[i * 3 + 1] = ((i * 137) % 400) * 0.1 - 20;
    positions[i * 3 + 2] = ((i * 29) % 40) * 0.1 - 2;
  }
  // Concave star-like polygon
  const poly: [number, number][] = [
    [220, 140], [320, 210], [420, 140], [380, 240],
    [440, 340], [320, 290], [200, 340], [260, 240],
  ];
  const got = selectInPolygon(positions, null, rows, mvp, w, h, poly);

  // Brute-force reference via project() + standard ray-casting
  const expected: number[] = [];
  for (let i = 0; i < rows; i++) {
    const [sx, sy, ndcZ] = project(mvp, [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]], w, h);
    if (!Number.isFinite(sx) || ndcZ < -1 || ndcZ > 1 || sx < 0 || sx > w || sy < 0 || sy > h) continue;
    let inside = false;
    for (let k = 0, prev = poly.length - 1; k < poly.length; prev = k++) {
      const [x1, y1] = poly[k];
      const [x2, y2] = poly[prev];
      if ((y1 > sy) !== (y2 > sy) && sx < ((x2 - x1) * (sy - y1)) / (y2 - y1) + x1) {
        inside = !inside;
      }
    }
    if (inside) expected.push(i);
  }
  assert.ok(expected.length > 50);
  assert.deepEqual(Array.from(got), expected);
});

test('relativeToAbsoluteZ and absoluteToRelativeZ round-trip file Z coordinates', () => {
  const originZ = -0.21;
  assertNear(relativeToAbsoluteZ(-1.49, originZ), -1.7, 1e-9);
  assertNear(absoluteToRelativeZ(-1.7, originZ), -1.49, 1e-9);
  assertNear(absoluteToRelativeZ(relativeToAbsoluteZ(3.25, 12345.5), 12345.5), 3.25, 1e-9);
});

test('buildFaceAdjacency, computeFaceNormals, and growByAngle on cube + dome and protect mode', () => {
  // Build a quad cube (6 faces) where the top face (+z) is replaced by a 2-ring dome (30 deg & 60 deg tilt).
  // Wait: let's build a clean 6-quad cube first, plus a 4-face pyramid/dome sharing edges with a flat cap!
  // Cube vertices [-1..1]^3:
  const verts: [number, number, number][] = [
    [-1, -1, -1], // 0
    [1, -1, -1],  // 1
    [1, 1, -1],   // 2
    [-1, 1, -1],  // 3
    [-1, -1, 1],  // 4
    [1, -1, 1],   // 5
    [1, 1, 1],    // 6
    [-1, 1, 1],   // 7
    // Extra midpoint on front (+x) face to split +x face into 2 coplanar quads sharing an edge
    [1, 0, -1],   // 8
    [1, 0, 1],    // 9
    // Dome apex slightly above top face (+z) so 4 dome triangles tilt ~26.6 deg from +z
    [0, 0, 1.5],  // 10
  ];
  const faces: number[][] = [
    [0, 3, 2, 1],       // 0: bottom (-z)
    [1, 8, 9, 5],       // 1: +x half A (normal +x)
    [8, 2, 6, 9],       // 2: +x half B (normal +x, shares edge 8-9 with face 1)
    [2, 3, 7, 6],       // 3: +y
    [3, 0, 4, 7],       // 4: -x
    [0, 1, 5, 4],       // 5: -y
    // 4 dome triangles on top of z=1 square (4,5,6,7) -> apex 10 at z=1.5
    // Each triangle normal tilts atan(0.5 / 1) = 26.565 deg from +z; adjacent dome faces tilt ~37 deg from each other,
    // and opposite dome faces tilt 53.13 deg from each other.
    [4, 5, 10],         // 6: dome -y side
    [5, 6, 10],         // 7: dome +x side
    [6, 7, 10],         // 8: dome +y side
    [7, 4, 10],         // 9: dome -x side
    [0, 1],             // 10: degenerate 2-vertex face
  ];

  const positions = new Float32Array(verts.flat());
  const faceStart = new Uint32Array(faces.length + 1);
  const flatVerts: number[] = [];
  for (let f = 0; f < faces.length; f++) {
    faceStart[f] = flatVerts.length;
    for (const v of faces[f]) flatVerts.push(v);
  }
  faceStart[faces.length] = flatVerts.length;
  const faceVerts = new Uint32Array(flatVerts);

  const adj = buildFaceAdjacency(faceStart, faceVerts);
  assert.equal(adj.faceCount, faces.length);
  const neighborsOf = (f: number) => Array.from(adj.neighbors.subarray(adj.offsets[f], adj.offsets[f + 1])).sort((a, b) => a - b);

  // Face 1 (+x half A) shares edges with face 2 (+x half B), face 5 (-y), face 0 (-z) (no, 0 has edge 1-2, not 1-8), face 7 (no, 5-6)
  assert.ok(neighborsOf(1).includes(2));
  assert.ok(neighborsOf(1).includes(5));
  assert.ok(neighborsOf(2).includes(1));
  assert.ok(neighborsOf(2).includes(3));
  // Degenerate face 10 has no neighbors
  assert.deepEqual(neighborsOf(10), []);

  const normals = computeFaceNormals(positions, faceStart, faceVerts);
  // Faces 1 and 2 both point along +x
  assertNear(normals[1 * 3], 1, 1e-6);
  assertNear(normals[1 * 3 + 1], 0, 1e-6);
  assertNear(normals[1 * 3 + 2], 0, 1e-6);
  assertNear(normals[2 * 3], 1, 1e-6);
  // Face 3 points along +y
  assertNear(normals[3 * 3 + 1], 1, 1e-6);
  // Degenerate face has zero normal
  assert.deepEqual(Array.from(normals.subarray(10 * 3, 10 * 3 + 3)), [0, 0, 0]);

  // Growing from cube +x half A at 30 deg must include coplanar +x half B and STOP at all 90 deg cube edges
  const cubeSide = Array.from(growByAngle(1, 30, adj, normals)).sort((a, b) => a - b);
  assert.deepEqual(cubeSide, [1, 2]);

  // Dome: angle between adjacent dome faces (6 & 7):
  // n6 = (0, -0.5, 1)/sqrt(1.25), n7 = (0.5, 0, 1)/sqrt(1.25) -> dot = 1 / 1.25 = 0.8 -> acos(0.8) = 36.87 deg
  // n6 vs opposite n8 = (0, 0.5, 1)/sqrt(1.25) -> dot = 0.75 / 1.25 = 0.6 -> acos(0.6) = 53.13 deg
  // At 30 deg from face 6 -> only face 6
  assert.deepEqual(Array.from(growByAngle(6, 30, adj, normals)).sort((a, b) => a - b), [6]);
  // At 40 deg from face 6 -> includes 6, 7, 9 (36.87 deg <= 40), stops before 8 (53.13 deg > 40) because compared to SEED normal!
  assert.deepEqual(Array.from(growByAngle(6, 40, adj, normals)).sort((a, b) => a - b), [6, 7, 9]);
  // At 55 deg from face 6 -> includes all 4 dome faces (6, 7, 8, 9) and still stops before vertical cube walls (dot < cos 55)
  assert.deepEqual(Array.from(growByAngle(6, 55, adj, normals)).sort((a, b) => a - b), [6, 7, 8, 9]);

  // Protect mode: face 2 labeled with class 3 must NOT be entered when painting class 1
  const labels = new Uint32Array(faces.length);
  labels[2] = packLabel(3, 0);
  const protectedGrow = Array.from(
    growByAngle(1, 30, adj, normals, { labels, protect: true, activeClassId: 1 }),
  );
  assert.deepEqual(protectedGrow, [1]);
  // Seed itself protected -> returns empty
  const protectedSeed = growByAngle(2, 30, adj, normals, { labels, protect: true, activeClassId: 1 });
  assert.equal(protectedSeed.length, 0);
  // Same class as activeClassId -> allowed
  const sameClassGrow = Array.from(
    growByAngle(1, 30, adj, normals, { labels, protect: true, activeClassId: 3 }),
  ).sort((a, b) => a - b);
  assert.deepEqual(sameClassGrow, [1, 2]);
});
