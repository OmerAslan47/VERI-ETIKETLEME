import assert from 'node:assert/strict';
import test from 'node:test';
import {
  intersectPlaneZ,
  mat4Identity,
  mat4Invert,
  mat4LookAt,
  mat4Multiply,
  mat4Ortho,
  mat4Perspective,
  project,
  transformPoint,
  unprojectRay,
} from './math.ts';

function assertNear(a: number, b: number, eps = 1e-4, msg?: string) {
  assert.ok(Math.abs(a - b) <= eps, msg ?? `expected ${a} ≈ ${b} (eps=${eps})`);
}

test('mat4Multiply identity, associativity, and aliasing', () => {
  const I = mat4Identity();
  const a = mat4LookAt([10, -5, 4], [1, 2, 0], [0, 0, 1]);
  const b = mat4Perspective(Math.PI / 3, 16 / 9, 0.1, 100);
  const c = mat4Ortho(-5, 5, -3, 3, 0.5, 50);

  const ai = mat4Multiply(a, I);
  for (let i = 0; i < 16; i++) assertNear(ai[i], a[i], 1e-6);

  const ab_c = mat4Multiply(mat4Multiply(b, a), c);
  const a_bc = mat4Multiply(b, mat4Multiply(a, c));
  for (let i = 0; i < 16; i++) assertNear(ab_c[i], a_bc[i], 1e-5);

  // Aliasing out === a and out === b
  const expected = mat4Multiply(b, a);
  const bCopy = new Float32Array(b);
  mat4Multiply(bCopy, a, bCopy);
  for (let i = 0; i < 16; i++) assertNear(bCopy[i], expected[i], 1e-6);
});

test('mat4Invert round-trips and returns null on singular matrices', () => {
  const v = mat4LookAt([8, -12, 6], [2, 1, -1], [0, 0, 1]);
  const p = mat4Perspective(Math.PI / 4, 4 / 3, 0.2, 200);
  const mvp = mat4Multiply(p, v);
  const inv = mat4Invert(mvp);
  assert.ok(inv);
  const prod = mat4Multiply(mvp, inv);
  const I = mat4Identity();
  for (let i = 0; i < 16; i++) assertNear(prod[i], I[i], 1e-4, `entry ${i}`);

  const zero = new Float32Array(16);
  assert.equal(mat4Invert(zero), null);
});

test('project and unprojectRay round-trip in perspective and orthographic views', () => {
  const width = 800;
  const height = 600;

  // Perspective
  const perspMvp = mat4Multiply(
    mat4Perspective((50 * Math.PI) / 180, width / height, 0.1, 500),
    mat4LookAt([-15, 6, 8], [3, -2, 0.5], [0, 0, 1]),
  );
  const perspInv = mat4Invert(perspMvp);
  assert.ok(perspInv);

  const pts: [number, number, number][] = [
    [3, -2, 0.5],
    [0, 0, 0],
    [8, 4, 2.5],
    [-4, -6, -1.2],
  ];
  for (const pt of pts) {
    const [sx, sy, ndcZ] = project(perspMvp, pt, width, height);
    assert.ok(ndcZ >= -1 && ndcZ <= 1, 'point in frustum');
    const ray = unprojectRay(perspInv, sx, sy, width, height);
    // Point must lie along ray.origin + t * ray.dir with t > 0
    const vx = pt[0] - ray.origin[0];
    const vy = pt[1] - ray.origin[1];
    const vz = pt[2] - ray.origin[2];
    const t = vx * ray.dir[0] + vy * ray.dir[1] + vz * ray.dir[2];
    assert.ok(t > 0);
    const rx = ray.origin[0] + t * ray.dir[0];
    const ry = ray.origin[1] + t * ray.dir[1];
    const rz = ray.origin[2] + t * ray.dir[2];
    assertNear(rx, pt[0], 1e-3);
    assertNear(ry, pt[1], 1e-3);
    assertNear(rz, pt[2], 1e-3);
  }

  // Orthographic top-down (+x up, -y right)
  const orthoMvp = mat4Multiply(
    mat4Ortho(-20, 20, -15, 15, 0.1, 100),
    mat4LookAt([0, 0, 50], [0, 0, 0], [1, 0, 0]),
  );
  const orthoInv = mat4Invert(orthoMvp);
  assert.ok(orthoInv);
  const [sx, sy] = project(orthoMvp, [5, -10, 2], width, height);
  // +x goes UP (smaller sy); -y goes RIGHT (larger sx)
  assert.ok(sy < height / 2, '+x should project above center');
  assert.ok(sx > width / 2, '-y should project right of center');
  const ray = unprojectRay(orthoInv, sx, sy, width, height);
  assertNear(ray.dir[0], 0, 1e-5);
  assertNear(ray.dir[1], 0, 1e-5);
  assertNear(ray.dir[2], -1, 1e-5);
  const hit = intersectPlaneZ(ray, 2);
  assert.ok(hit);
  assertNear(hit[0], 5, 1e-3);
  assertNear(hit[1], -10, 1e-3);
  assertNear(hit[2], 2, 1e-5);

  // transformPoint basic translation
  const tr = mat4Identity();
  tr[12] = 3;
  tr[13] = -4;
  tr[14] = 5;
  const tp = transformPoint(tr, [1, 2, 3]);
  assert.deepEqual(tp, [4, -2, 8]);
});
