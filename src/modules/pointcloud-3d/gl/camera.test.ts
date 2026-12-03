import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DOLLY_FACTOR,
  MAX_PITCH,
  OrbitCamera,
} from './camera.ts';
import { mat4Invert, project, unprojectRay, intersectPlaneZ } from './math.ts';

function assertNear(a: number, b: number, eps = 1e-3, msg?: string) {
  assert.ok(Math.abs(a - b) <= eps, msg ?? `expected ${a} ≈ ${b} (eps=${eps})`);
}

test('OrbitCamera clamps pitch to ±89 degrees', () => {
  const cam = new OrbitCamera('perspective');
  cam.orbit(0, 100_000);
  assertNear(cam.pitch, MAX_PITCH, 1e-6);
  assert.ok(cam.pitch <= (89 * Math.PI) / 180 + 1e-9);

  cam.orbit(0, -200_000);
  assertNear(cam.pitch, -MAX_PITCH, 1e-6);
  assert.ok(cam.pitch >= (-89 * Math.PI) / 180 - 1e-9);
});

test('Top mode looks from +z with screen up = +x and screen right = -y', () => {
  const cam = new OrbitCamera('top');
  cam.target = [10, 20, 0];
  cam.orthoHalfHeight = 10;
  const w = 800;
  const h = 400; // aspect = 2, halfW = 20
  const mvp = cam.mvp(w / h);

  const [cx, cy] = project(mvp, [10, 20, 0], w, h);
  assertNear(cx, w / 2, 1e-3);
  assertNear(cy, h / 2, 1e-3);

  // +x moves UP on screen (sy decreases: +5m out of 10m half-height -> quarter height)
  const [px, py] = project(mvp, [15, 20, 0], w, h);
  assertNear(px, w / 2, 1e-3);
  assertNear(py, h / 4, 1e-3);

  // -y moves RIGHT on screen (sx increases: -10m out of 20m half-width -> 3/4 width)
  const [rx, ry] = project(mvp, [10, 10, 0], w, h);
  assertNear(rx, (w * 3) / 4, 1e-3);
  assertNear(ry, h / 2, 1e-3);
});

test('pan moves target so point at target plane follows cursor 1:1 in perspective and top modes', () => {
  const w = 900;
  const h = 600;
  for (const mode of ['perspective', 'top'] as const) {
    const cam = new OrbitCamera(mode);
    cam.target = [2, -3, 1];
    cam.distance = 25;
    cam.orthoHalfHeight = 12;
    const anchor = [...cam.target] as [number, number, number];
    const [sx0, sy0] = project(cam.mvp(w / h), anchor, w, h);
    const dx = 85;
    const dy = -42;
    cam.pan(dx, dy, w, h);
    const [sx1, sy1] = project(cam.mvp(w / h), anchor, w, h);
    assertNear(sx1 - sx0, dx, 0.25, `${mode} pan dx`);
    assertNear(sy1 - sy0, dy, 0.25, `${mode} pan dy`);
  }
});

test('dolly scales by 1.15 per notch and zooms toward cursor in top mode', () => {
  const camP = new OrbitCamera('perspective');
  const d0 = camP.distance;
  camP.dolly(1);
  assertNear(camP.distance, d0 * DOLLY_FACTOR, 1e-4);
  camP.dolly(-1);
  assertNear(camP.distance, d0, 1e-4);

  const w = 800;
  const h = 600;
  const camT = new OrbitCamera('top');
  camT.target = [5, -4, 0];
  camT.orthoHalfHeight = 20;
  const cursorX = 620;
  const cursorY = 140;

  const inv0 = mat4Invert(camT.mvp(w / h));
  assert.ok(inv0);
  const worldUnderCursor = intersectPlaneZ(unprojectRay(inv0, cursorX, cursorY, w, h), 0);
  assert.ok(worldUnderCursor);

  camT.dolly(-2, cursorX, cursorY, w, h);
  assertNear(camT.orthoHalfHeight, 20 * Math.pow(DOLLY_FACTOR, -2), 1e-4);

  // Same world point must still project right under (cursorX, cursorY)
  const [sxAfter, syAfter] = project(camT.mvp(w / h), worldUnderCursor, w, h);
  assertNear(sxAfter, cursorX, 1e-2);
  assertNear(syAfter, cursorY, 1e-2);
});

test('fit centers camera on bounds and encloses them in viewport', () => {
  const cam = new OrbitCamera('perspective');
  const bounds = { min: [-20, -10, -2] as const, max: [40, 30, 6] as const };
  cam.fit(bounds);
  assert.deepEqual(cam.target, [10, 10, 2]);
  assert.ok(cam.distance > 10);
  assert.ok(cam.orthoHalfHeight >= 30);
});
