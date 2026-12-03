// Orbit + orthographic top-down camera for the 3D point cloud viewer (LiDAR frame: +x forward, +y left, +z up).
// Electron- and DOM-free so Node tests (`camera.test.ts`) run directly.
import { mat4LookAt, mat4Multiply, mat4Ortho, mat4Perspective, type Mat4, type Vec3 } from './math.ts';

export type CameraMode = 'perspective' | 'top';

export interface CameraBounds {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
}

export interface CameraState {
  target: Vec3;
  yaw: number;
  pitch: number;
  distance: number;
  mode: CameraMode;
  orthoHalfHeight: number;
}

export const FOV_Y = (50 * Math.PI) / 180;
export const MAX_PITCH = (89 * Math.PI) / 180;
export const MIN_DISTANCE = 0.2;
export const MAX_DISTANCE = 500_000;
export const MIN_ORTHO_HALF = 0.1;
export const MAX_ORTHO_HALF = 250_000;
export const DOLLY_FACTOR = 1.15;

const ORBIT_RAD_PER_PX = 0.006;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function createCamera(mode: CameraMode = 'perspective'): CameraState {
  return {
    target: [0, 0, 0],
    yaw: Math.PI * 0.85,
    pitch: 0.45,
    distance: 30,
    mode,
    orthoHalfHeight: 15,
  };
}

function topClipRange(cam: CameraState): number {
  return Math.max(2000, cam.orthoHalfHeight * 10, cam.distance * 10);
}

/** Computes the camera's world-space eye position. */
export function cameraEye(cam: CameraState): Vec3 {
  if (cam.mode === 'top') {
    const zSpan = topClipRange(cam);
    return [cam.target[0], cam.target[1], cam.target[2] + zSpan];
  }
  const cp = Math.cos(cam.pitch);
  const sp = Math.sin(cam.pitch);
  const cy = Math.cos(cam.yaw);
  const sy = Math.sin(cam.yaw);
  return [
    cam.target[0] + cam.distance * cp * cy,
    cam.target[1] + cam.distance * cp * sy,
    cam.target[2] + cam.distance * sp,
  ];
}

/** View matrix: in top mode, camera looks from +z toward target with screen up = +x (forward) and screen right = -y. */
export function cameraView(cam: CameraState): Mat4 {
  const eye = cameraEye(cam);
  const up: Vec3 = cam.mode === 'top' ? [1, 0, 0] : [0, 0, 1];
  return mat4LookAt(eye, cam.target, up);
}

/** Projection matrix for the given viewport aspect ratio (width / height). */
export function cameraProj(cam: CameraState, aspect: number): Mat4 {
  const safeAspect = Math.max(1e-4, aspect);
  if (cam.mode === 'top') {
    const hh = clamp(cam.orthoHalfHeight, MIN_ORTHO_HALF, MAX_ORTHO_HALF);
    const hw = hh * safeAspect;
    const zSpan = topClipRange(cam);
    return mat4Ortho(-hw, hw, -hh, hh, 0.01, zSpan * 2);
  }
  const near = Math.max(0.05, cam.distance * 0.002);
  const far = Math.max(2000, cam.distance * 50);
  return mat4Perspective(FOV_Y, safeAspect, near, far);
}

/** Combined MVP (projection * view) matrix for the given viewport aspect ratio. */
export function cameraMvp(cam: CameraState, aspect: number): Mat4 {
  return mat4Multiply(cameraProj(cam, aspect), cameraView(cam));
}

/** Orbits the camera by pointer delta in CSS pixels (clamps pitch to ±89°). */
export function orbitCamera(cam: CameraState, dxPx: number, dyPx: number): void {
  cam.yaw -= dxPx * ORBIT_RAD_PER_PX;
  cam.pitch = clamp(cam.pitch + dyPx * ORBIT_RAD_PER_PX, -MAX_PITCH, MAX_PITCH);
}

/** Pans the camera target in the view plane so the point at target depth follows the cursor 1:1. */
export function panCamera(
  cam: CameraState,
  dxPx: number,
  dyPx: number,
  width: number,
  height: number,
): void {
  const h = Math.max(1, height);
  const worldHeight =
    cam.mode === 'top' ? 2 * cam.orthoHalfHeight : 2 * cam.distance * Math.tan(FOV_Y * 0.5);
  const unitsPerPx = worldHeight / h;
  const v = cameraView(cam);
  // Row 0 of view matrix = camera right axis in world space; Row 1 = camera up axis in world space.
  const rx = v[0], ry = v[4], rz = v[8];
  const ux = v[1], uy = v[5], uz = v[9];
  const sx = -dxPx * unitsPerPx;
  const sy = dyPx * unitsPerPx;
  cam.target = [
    cam.target[0] + rx * sx + ux * sy,
    cam.target[1] + ry * sx + uy * sy,
    cam.target[2] + rz * sx + uz * sy,
  ];
  void width;
}

/**
 * Dollies the camera by wheel notches (factor 1.15 per notch; positive zooms out, negative zooms in).
 * In top mode, when cursor coordinates and viewport dimensions are given, zooms toward the cursor point.
 */
export function dollyCamera(
  cam: CameraState,
  notches: number,
  cursorX?: number,
  cursorY?: number,
  width?: number,
  height?: number,
): void {
  if (!Number.isFinite(notches) || notches === 0) return;
  const factor = Math.pow(DOLLY_FACTOR, notches);
  const tanHalf = Math.tan(FOV_Y * 0.5);

  if (cam.mode === 'top') {
    const oldHalfH = cam.orthoHalfHeight;
    const newHalfH = clamp(oldHalfH * factor, MIN_ORTHO_HALF, MAX_ORTHO_HALF);
    if (
      cursorX !== undefined &&
      cursorY !== undefined &&
      width !== undefined &&
      height !== undefined &&
      width > 0 &&
      height > 0
    ) {
      const aspect = width / height;
      const ndcX = (cursorX / width) * 2 - 1;
      const ndcY = 1 - (cursorY / height) * 2;
      // Top view: screen up = +x, screen right = -y.
      const wx = cam.target[0] + ndcY * oldHalfH;
      const wy = cam.target[1] - ndcX * oldHalfH * aspect;
      cam.target = [wx - ndcY * newHalfH, wy + ndcX * newHalfH * aspect, cam.target[2]];
    }
    cam.orthoHalfHeight = newHalfH;
    cam.distance = clamp(newHalfH / tanHalf, MIN_DISTANCE, MAX_DISTANCE);
    return;
  }

  cam.distance = clamp(cam.distance * factor, MIN_DISTANCE, MAX_DISTANCE);
  cam.orthoHalfHeight = clamp(cam.distance * tanHalf, MIN_ORTHO_HALF, MAX_ORTHO_HALF);
}

/** Fits the camera target, distance, and orthoHalfHeight to enclose the given axis-aligned bounds. */
export function fitCamera(cam: CameraState, bounds: CameraBounds): void {
  const cx = (bounds.min[0] + bounds.max[0]) * 0.5;
  const cy = (bounds.min[1] + bounds.max[1]) * 0.5;
  const cz = (bounds.min[2] + bounds.max[2]) * 0.5;
  const dx = Math.max(0, bounds.max[0] - bounds.min[0]);
  const dy = Math.max(0, bounds.max[1] - bounds.min[1]);
  const dz = Math.max(0, bounds.max[2] - bounds.min[2]);
  const radius = Math.max(0.5, 0.5 * Math.hypot(dx, dy, dz));
  cam.target = [cx, cy, cz];
  cam.distance = clamp((radius / Math.sin(FOV_Y * 0.5)) * 0.85, 2, MAX_DISTANCE);
  cam.orthoHalfHeight = clamp(Math.max(1, Math.max(dx, dy) * 0.55), MIN_ORTHO_HALF, MAX_ORTHO_HALF);
}

/** Toggles between perspective and top modes while keeping apparent scale aligned. */
export function setCameraMode(cam: CameraState, mode: CameraMode): void {
  if (cam.mode === mode) return;
  const tanHalf = Math.tan(FOV_Y * 0.5);
  if (mode === 'top') {
    cam.orthoHalfHeight = clamp(cam.distance * tanHalf, MIN_ORTHO_HALF, MAX_ORTHO_HALF);
  } else {
    cam.distance = clamp(cam.orthoHalfHeight / tanHalf, MIN_DISTANCE, MAX_DISTANCE);
  }
  cam.mode = mode;
}

/** Object wrapper convenience mirroring CameraState methods. */
export class OrbitCamera implements CameraState {
  target: Vec3;
  yaw: number;
  pitch: number;
  distance: number;
  mode: CameraMode;
  orthoHalfHeight: number;

  constructor(mode: CameraMode = 'perspective') {
    const init = createCamera(mode);
    this.target = init.target;
    this.yaw = init.yaw;
    this.pitch = init.pitch;
    this.distance = init.distance;
    this.mode = init.mode;
    this.orthoHalfHeight = init.orthoHalfHeight;
  }

  orbit(dxPx: number, dyPx: number): void {
    orbitCamera(this, dxPx, dyPx);
  }

  pan(dxPx: number, dyPx: number, width: number, height: number): void {
    panCamera(this, dxPx, dyPx, width, height);
  }

  dolly(notches: number, cursorX?: number, cursorY?: number, width?: number, height?: number): void {
    dollyCamera(this, notches, cursorX, cursorY, width, height);
  }

  fit(bounds: CameraBounds): void {
    fitCamera(this, bounds);
  }

  setMode(mode: CameraMode): void {
    setCameraMode(this, mode);
  }

  view(): Mat4 {
    return cameraView(this);
  }

  proj(aspect: number): Mat4 {
    return cameraProj(this, aspect);
  }

  mvp(aspect: number): Mat4 {
    return cameraMvp(this, aspect);
  }
}
