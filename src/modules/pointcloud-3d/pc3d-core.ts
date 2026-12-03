// Pure 3D cuboid geometry, fitting, footprint creation, origin conversion, and projection-slice helpers.
// Electron- and DOM-free so Node tests (`pc3d-core.test.ts`) run directly.
import type { Vec3 } from './gl/math.ts';

export const MIN_CUBOID_SIZE = 0.05;
export const MAX_CUBOID_SIZE = 1000;
export const DEFAULT_CUBOID_SIZE: Vec3 = [4.0, 1.8, 1.6];
export const FIT_ENLARGE_RATIO = 0.1;
export const FIT_GROUND_GUARD_M = 0.15;
export const PROJ_MAX_POINTS = 60_000;

export const CLASS_PALETTE: readonly string[] = [
  '#e6194b',
  '#f58231',
  '#ffe119',
  '#3cb44b',
  '#42d4f4',
  '#4363d8',
  '#911eb4',
  '#f032e6',
  '#bfef45',
  '#fabed4',
  '#469990',
  '#dcbeff',
  '#9a6324',
  '#fffac8',
  '#800000',
  '#aaffc3',
  '#808000',
  '#ffd8b1',
  '#000075',
  '#808080',
];

export interface CuboidGeom {
  center: Vec3;
  size: Vec3;
  yaw: number;
}

export interface CuboidRecord extends CuboidGeom {
  id: number;
  label: string;
  score?: number;
  source?: 'manual' | 'auto';
  review?: 'accepted' | 'pending';
  [key: string]: unknown;
}

/**
 * 12 wireframe edge index pairs for the 8 corners returned by `cuboidCorners`:
 *   Bottom face (z = -dz/2): 0:(+x,+y,-z), 1:(+x,-y,-z), 2:(-x,-y,-z), 3:(-x,+y,-z)
 *   Top face    (z = +dz/2): 4:(+x,+y,+z), 5:(+x,-y,+z), 6:(-x,-y,+z), 7:(-x,+y,+z)
 */
export const CUBOID_EDGES: readonly [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

const clampSize = (v: number) => Math.max(MIN_CUBOID_SIZE, Math.min(MAX_CUBOID_SIZE, v));

/** Normalizes an angle in radians into (-PI, PI], converting -0 to 0. Matches `electron/pc3d.js`. */
export function normYaw(yaw: number): number {
  let a = (((yaw + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  if (a <= -Math.PI) a += 2 * Math.PI;
  if (Object.is(a, -0)) a = 0;
  return a;
}

/**
 * Returns the 8 world-space corners of a cuboid in documented order:
 * 0: front-left-bottom  (+dx/2, +dy/2, -dz/2)
 * 1: front-right-bottom (+dx/2, -dy/2, -dz/2)
 * 2: back-right-bottom  (-dx/2, -dy/2, -dz/2)
 * 3: back-left-bottom   (-dx/2, +dy/2, -dz/2)
 * 4: front-left-top     (+dx/2, +dy/2, +dz/2)
 * 5: front-right-top    (+dx/2, -dy/2, +dz/2)
 * 6: back-right-top     (-dx/2, -dy/2, +dz/2)
 * 7: back-left-top      (-dx/2, +dy/2, +dz/2)
 */
export function cuboidCorners(c: CuboidGeom): Vec3[] {
  const [cx, cy, cz] = c.center;
  const hx = c.size[0] * 0.5;
  const hy = c.size[1] * 0.5;
  const hz = c.size[2] * 0.5;
  const cos = Math.cos(c.yaw);
  const sin = Math.sin(c.yaw);
  const xCos = hx * cos;
  const xSin = hx * sin;
  const yCos = hy * cos;
  const ySin = hy * sin;

  const flx = cx + xCos - ySin, fly = cy + xSin + yCos;
  const frx = cx + xCos + ySin, fry = cy + xSin - yCos;
  const brx = cx - xCos + ySin, bry = cy - xSin - yCos;
  const blx = cx - xCos - ySin, bly = cy - xSin + yCos;
  const z0 = cz - hz;
  const z1 = cz + hz;

  return [
    [flx, fly, z0],
    [frx, fry, z0],
    [brx, bry, z0],
    [blx, bly, z0],
    [flx, fly, z1],
    [frx, fry, z1],
    [brx, bry, z1],
    [blx, bly, z1],
  ];
}

/** Center of the cuboid's +x (front) face, for drawing the heading tick. */
export function cuboidFrontCenter(c: CuboidGeom): Vec3 {
  const hx = c.size[0] * 0.5;
  return [
    c.center[0] + Math.cos(c.yaw) * hx,
    c.center[1] + Math.sin(c.yaw) * hx,
    c.center[2],
  ];
}

/** Tests whether a 3D point lies inside (inclusive) the given cuboid. */
export function inCuboid(p: readonly number[], c: CuboidGeom): boolean {
  const dx = p[0] - c.center[0];
  const dy = p[1] - c.center[1];
  const dz = p[2] - c.center[2];
  const hz = c.size[2] * 0.5;
  if (Math.abs(dz) > hz) return false;
  const cos = Math.cos(c.yaw);
  const sin = Math.sin(c.yaw);
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  return Math.abs(lx) <= c.size[0] * 0.5 && Math.abs(ly) <= c.size[1] * 0.5;
}

/** Fast world-AABB pre-filtered count of non-hidden points inside a cuboid. */
export function countInCuboid(
  positions: Float32Array,
  hidden: Uint8Array | null,
  rows: number,
  cuboid: CuboidGeom,
): number {
  const [cx, cy, cz] = cuboid.center;
  const hx = cuboid.size[0] * 0.5;
  const hy = cuboid.size[1] * 0.5;
  const hz = cuboid.size[2] * 0.5;
  const cos = Math.cos(cuboid.yaw);
  const sin = Math.sin(cuboid.yaw);
  const absCos = Math.abs(cos);
  const absSin = Math.abs(sin);
  const rx = absCos * hx + absSin * hy;
  const ry = absSin * hx + absCos * hy;

  const minX = cx - rx, maxX = cx + rx;
  const minY = cy - ry, maxY = cy + ry;
  const minZ = cz - hz, maxZ = cz + hz;

  let count = 0;
  for (let i = 0, j = 0; i < rows; i++, j += 3) {
    if (hidden !== null && hidden[i] !== 0) continue;
    const x = positions[j];
    if (x < minX || x > maxX) continue;
    const y = positions[j + 1];
    if (y < minY || y > maxY) continue;
    const z = positions[j + 2];
    if (z < minZ || z > maxZ) continue;
    const dx = x - cx;
    const dy = y - cy;
    const lx = dx * cos + dy * sin;
    if (lx < -hx || lx > hx) continue;
    const ly = -dx * sin + dy * cos;
    if (ly < -hy || ly > hy) continue;
    count++;
  }
  return count;
}

/** Returns indices of all non-hidden points inside a cuboid. */
export function indicesInCuboid(
  positions: Float32Array,
  hidden: Uint8Array | null,
  rows: number,
  cuboid: CuboidGeom,
): number[] {
  const [cx, cy, cz] = cuboid.center;
  const hx = cuboid.size[0] * 0.5;
  const hy = cuboid.size[1] * 0.5;
  const hz = cuboid.size[2] * 0.5;
  const cos = Math.cos(cuboid.yaw);
  const sin = Math.sin(cuboid.yaw);
  const absCos = Math.abs(cos);
  const absSin = Math.abs(sin);
  const rx = absCos * hx + absSin * hy;
  const ry = absSin * hx + absCos * hy;

  const minX = cx - rx, maxX = cx + rx;
  const minY = cy - ry, maxY = cy + ry;
  const minZ = cz - hz, maxZ = cz + hz;

  const out: number[] = [];
  for (let i = 0, j = 0; i < rows; i++, j += 3) {
    if (hidden !== null && hidden[i] !== 0) continue;
    const x = positions[j];
    if (x < minX || x > maxX) continue;
    const y = positions[j + 1];
    if (y < minY || y > maxY) continue;
    const z = positions[j + 2];
    if (z < minZ || z > maxZ) continue;
    const dx = x - cx;
    const dy = y - cy;
    const lx = dx * cos + dy * sin;
    if (lx < -hx || lx > hx) continue;
    const ly = -dx * sin + dy * cos;
    if (ly < -hy || ly > hy) continue;
    out.push(i);
  }
  return out;
}

/**
 * Tightens a cuboid to points inside it enlarged by 10% in its local frame, keeping yaw fixed.
 * Ground guard: x/y extent and top z come only from candidates higher than `bottom + 0.15 m`,
 * where `bottom` is the minimum z among all candidates. If no candidate lies above the guard,
 * falls back to all candidates. If there are no candidates at all, returns `fitted: false` unchanged.
 */
export function fitCuboid<T extends CuboidGeom>(
  c: T,
  positions: Float32Array,
  hidden: Uint8Array | null,
  rows: number,
): { cuboid: T; fitted: boolean; count: number } {
  const [cx, cy, cz] = c.center;
  const scale = 1 + FIT_ENLARGE_RATIO;
  const ehx = c.size[0] * 0.5 * scale;
  const ehy = c.size[1] * 0.5 * scale;
  const ehz = c.size[2] * 0.5 * scale;
  const cos = Math.cos(c.yaw);
  const sin = Math.sin(c.yaw);
  const absCos = Math.abs(cos);
  const absSin = Math.abs(sin);
  const rx = absCos * ehx + absSin * ehy;
  const ry = absSin * ehx + absCos * ehy;

  const minX = cx - rx, maxX = cx + rx;
  const minY = cy - ry, maxY = cy + ry;
  const minZ = cz - ehz, maxZ = cz + ehz;

  // Pass 1: find overall candidate count, min z (bottom), and fallback all-candidate bounds.
  let candCount = 0;
  let allMinLx = Infinity, allMaxLx = -Infinity;
  let allMinLy = Infinity, allMaxLy = -Infinity;
  let allMinLz = Infinity, allMaxLz = -Infinity;

  for (let i = 0, j = 0; i < rows; i++, j += 3) {
    if (hidden !== null && hidden[i] !== 0) continue;
    const x = positions[j];
    if (x < minX || x > maxX) continue;
    const y = positions[j + 1];
    if (y < minY || y > maxY) continue;
    const z = positions[j + 2];
    if (z < minZ || z > maxZ) continue;
    const dx = x - cx;
    const dy = y - cy;
    const lx = dx * cos + dy * sin;
    if (lx < -ehx || lx > ehx) continue;
    const ly = -dx * sin + dy * cos;
    if (ly < -ehy || ly > ehy) continue;
    const lz = z - cz;

    candCount++;
    if (lx < allMinLx) allMinLx = lx;
    if (lx > allMaxLx) allMaxLx = lx;
    if (ly < allMinLy) allMinLy = ly;
    if (ly > allMaxLy) allMaxLy = ly;
    if (lz < allMinLz) allMinLz = lz;
    if (lz > allMaxLz) allMaxLz = lz;
  }

  if (candCount === 0) {
    return { cuboid: c, fitted: false, count: 0 };
  }

  // Pass 2: ground guard — x/y extent and top z from candidates strictly above bottom + 0.15 m.
  const zThresh = allMinLz + FIT_GROUND_GUARD_M;
  let aboveCount = 0;
  let minLx = Infinity, maxLx = -Infinity;
  let minLy = Infinity, maxLy = -Infinity;
  let maxLz = -Infinity;

  for (let i = 0, j = 0; i < rows; i++, j += 3) {
    if (hidden !== null && hidden[i] !== 0) continue;
    const x = positions[j];
    if (x < minX || x > maxX) continue;
    const y = positions[j + 1];
    if (y < minY || y > maxY) continue;
    const z = positions[j + 2];
    if (z < minZ || z > maxZ) continue;
    const lz = z - cz;
    if (lz <= zThresh) continue;
    const dx = x - cx;
    const dy = y - cy;
    const lx = dx * cos + dy * sin;
    if (lx < -ehx || lx > ehx) continue;
    const ly = -dx * sin + dy * cos;
    if (ly < -ehy || ly > ehy) continue;

    aboveCount++;
    if (lx < minLx) minLx = lx;
    if (lx > maxLx) maxLx = lx;
    if (ly < minLy) minLy = ly;
    if (ly > maxLy) maxLy = ly;
    if (lz > maxLz) maxLz = lz;
  }

  if (aboveCount === 0) {
    minLx = allMinLx;
    maxLx = allMaxLx;
    minLy = allMinLy;
    maxLy = allMaxLy;
    maxLz = allMaxLz;
  }

  const bottomLz = allMinLz;
  const newDx = clampSize(maxLx - minLx);
  const newDy = clampSize(maxLy - minLy);
  const newDz = clampSize(maxLz - bottomLz);
  const offLx = (minLx + maxLx) * 0.5;
  const offLy = (minLy + maxLy) * 0.5;
  const offLz = (bottomLz + maxLz) * 0.5;

  const newCx = cx + offLx * cos - offLy * sin;
  const newCy = cy + offLx * sin + offLy * cos;
  const newCz = cz + offLz;

  return {
    cuboid: {
      ...c,
      center: [newCx, newCy, newCz],
      size: [newDx, newDy, newDz],
      yaw: normYaw(c.yaw),
    },
    fitted: true,
    count: candCount,
  };
}

/** Computes an approximate median z of finite cloud points (exact for <= 4096 rows, strided sample above). */
export function estimateMedianZ(
  positions: Float32Array,
  hidden: Uint8Array | null,
  rows: number,
): number {
  if (rows <= 0) return 0;
  const stride = Math.max(1, Math.floor(rows / 4096));
  const zs: number[] = [];
  for (let i = 0; i < rows; i += stride) {
    if (hidden !== null && hidden[i] !== 0) continue;
    const z = positions[i * 3 + 2];
    if (Number.isFinite(z)) zs.push(z);
  }
  if (zs.length === 0) return 0;
  zs.sort((a, b) => a - b);
  const mid = zs.length >> 1;
  return zs.length % 2 === 1 ? zs[mid] : (zs[mid - 1] + zs[mid]) * 0.5;
}

/**
 * Builds a cuboid from a 2D XY rectangle drawn in top view.
 * Z extent comes from min/max z of non-hidden points inside the footprint; if empty,
 * uses z in [medianZ, medianZ + 1.5] around the cloud's median z.
 */
export function cuboidFromFootprint(
  p0: readonly [number, number],
  p1: readonly [number, number],
  positions: Float32Array,
  hidden: Uint8Array | null,
  rows: number,
  medianZ?: number,
): { center: Vec3; size: Vec3; yaw: number; inside: number } {
  const minX = Math.min(p0[0], p1[0]);
  const maxX = Math.max(p0[0], p1[0]);
  const minY = Math.min(p0[1], p1[1]);
  const maxY = Math.max(p0[1], p1[1]);
  const dx = clampSize(maxX - minX);
  const dy = clampSize(maxY - minY);
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const xLo = cx - dx * 0.5;
  const xHi = cx + dx * 0.5;
  const yLo = cy - dy * 0.5;
  const yHi = cy + dy * 0.5;

  let count = 0;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0, j = 0; i < rows; i++, j += 3) {
    if (hidden !== null && hidden[i] !== 0) continue;
    const x = positions[j];
    if (x < xLo || x > xHi) continue;
    const y = positions[j + 1];
    if (y < yLo || y > yHi) continue;
    const z = positions[j + 2];
    count++;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  let cz: number;
  let dz: number;
  if (count > 0) {
    dz = clampSize(maxZ - minZ);
    cz = (minZ + maxZ) * 0.5;
  } else {
    const mz = medianZ ?? estimateMedianZ(positions, hidden, rows);
    dz = 1.5;
    cz = mz + 0.75;
  }

  return { center: [cx, cy, cz], size: [dx, dy, dz], yaw: 0, inside: count };
}

/** Appends cuboids from `source` whose `id` is not yet in `existing`, preserving ids and replacing nothing. */
export function copyCuboids<T extends CuboidRecord>(existing: readonly T[], source: readonly T[]): T[] {
  const used = new Set(existing.map((c) => c.id));
  const out = existing.map(cloneCuboid);
  for (const c of source) {
    if (!used.has(c.id)) {
      used.add(c.id);
      out.push(cloneCuboid(c));
    }
  }
  return out;
}

export function cloneCuboid<T extends CuboidRecord>(c: T): T {
  return {
    ...c,
    center: [c.center[0], c.center[1], c.center[2]],
    size: [c.size[0], c.size[1], c.size[2]],
  };
}

/** Converts an absolute sidecar cuboid into origin-relative page coordinates (float64). */
export function toRelativeCuboid<T extends CuboidGeom>(c: T, origin: readonly [number, number, number]): T {
  return {
    ...c,
    center: [
      c.center[0] - origin[0],
      c.center[1] - origin[1],
      c.center[2] - origin[2],
    ],
    size: [c.size[0], c.size[1], c.size[2]],
    yaw: normYaw(c.yaw),
  };
}

/** Converts an origin-relative page cuboid back into absolute sidecar coordinates (float64). */
export function toAbsoluteCuboid<T extends CuboidGeom>(c: T, origin: readonly [number, number, number]): T {
  return {
    ...c,
    center: [
      c.center[0] + origin[0],
      c.center[1] + origin[1],
      c.center[2] + origin[2],
    ],
    size: [c.size[0], c.size[1], c.size[2]],
    yaw: normYaw(c.yaw),
  };
}

/** Moves a cuboid by (dxLocal, dyLocal, dzLocal) along its own local axes. */
export function moveCuboidLocal<T extends CuboidGeom>(
  c: T,
  dxLocal: number,
  dyLocal: number,
  dzLocal: number,
): T {
  const cos = Math.cos(c.yaw);
  const sin = Math.sin(c.yaw);
  return {
    ...c,
    center: [
      c.center[0] + dxLocal * cos - dyLocal * sin,
      c.center[1] + dxLocal * sin + dyLocal * cos,
      c.center[2] + dzLocal,
    ],
    size: [c.size[0], c.size[1], c.size[2]],
  };
}

/**
 * Moves a single face (`axis` 0=x, 1=y, 2=z; `side` -1 or +1) to `newLocalCoord` in the cuboid's
 * current local frame, keeping the opposite face fixed in world space. Enforces [MIN_CUBOID_SIZE, MAX_CUBOID_SIZE].
 */
export function resizeCuboidFace<T extends CuboidGeom>(
  c: T,
  axis: 0 | 1 | 2,
  side: -1 | 1,
  newLocalCoord: number,
): T {
  const lo = -c.size[axis] * 0.5;
  const hi = c.size[axis] * 0.5;
  let newLo = lo;
  let newHi = hi;
  if (side === 1) {
    newHi = Math.max(lo + MIN_CUBOID_SIZE, Math.min(lo + MAX_CUBOID_SIZE, newLocalCoord));
  } else {
    newLo = Math.min(hi - MIN_CUBOID_SIZE, Math.max(hi - MAX_CUBOID_SIZE, newLocalCoord));
  }
  const newSizeVal = newHi - newLo;
  const shift = (newLo + newHi) * 0.5;
  const nextSize: Vec3 = [c.size[0], c.size[1], c.size[2]];
  nextSize[axis] = newSizeVal;

  const dLocal: Vec3 = [0, 0, 0];
  dLocal[axis] = shift;
  const moved = moveCuboidLocal(c, dLocal[0], dLocal[1], dLocal[2]);
  return {
    ...moved,
    size: nextSize,
  };
}

export function nextCuboidId(cuboids: readonly { id: number }[]): number {
  let max = 0;
  for (const c of cuboids) if (c.id > max) max = c.id;
  return max + 1;
}

/**
 * Extracts world (origin-relative) XYZ coordinates of points within the cuboid enlarged by
 * max(1 m, 30%) on each axis, capped to `maxPoints` (default 60,000) via strided subsampling.
 */
export function extractNearbyPoints(
  positions: Float32Array,
  hidden: Uint8Array | null,
  rows: number,
  cuboid: CuboidGeom,
  maxPoints = PROJ_MAX_POINTS,
): Float32Array {
  const [cx, cy, cz] = cuboid.center;
  const marginX = Math.max(1, cuboid.size[0] * 0.3);
  const marginY = Math.max(1, cuboid.size[1] * 0.3);
  const marginZ = Math.max(1, cuboid.size[2] * 0.3);
  const ehx = cuboid.size[0] * 0.5 + marginX;
  const ehy = cuboid.size[1] * 0.5 + marginY;
  const ehz = cuboid.size[2] * 0.5 + marginZ;

  const cos = Math.cos(cuboid.yaw);
  const sin = Math.sin(cuboid.yaw);
  const absCos = Math.abs(cos);
  const absSin = Math.abs(sin);
  const rx = absCos * ehx + absSin * ehy;
  const ry = absSin * ehx + absCos * ehy;

  const minX = cx - rx, maxX = cx + rx;
  const minY = cy - ry, maxY = cy + ry;
  const minZ = cz - ehz, maxZ = cz + ehz;

  // First count matches if needed, or collect indices directly up to a reasonable cap.
  const indices: number[] = [];
  for (let i = 0, j = 0; i < rows; i++, j += 3) {
    if (hidden !== null && hidden[i] !== 0) continue;
    const x = positions[j];
    if (x < minX || x > maxX) continue;
    const y = positions[j + 1];
    if (y < minY || y > maxY) continue;
    const z = positions[j + 2];
    if (z < minZ || z > maxZ) continue;
    const dx = x - cx;
    const dy = y - cy;
    const lx = dx * cos + dy * sin;
    if (lx < -ehx || lx > ehx) continue;
    const ly = -dx * sin + dy * cos;
    if (ly < -ehy || ly > ehy) continue;
    indices.push(i);
  }

  const total = indices.length;
  if (total === 0) return new Float32Array(0);
  const outCount = Math.min(total, maxPoints);
  const out = new Float32Array(outCount * 3);
  if (total <= maxPoints) {
    for (let k = 0; k < total; k++) {
      const j = indices[k] * 3;
      const o = k * 3;
      out[o] = positions[j];
      out[o + 1] = positions[j + 1];
      out[o + 2] = positions[j + 2];
    }
  } else {
    const step = total / maxPoints;
    for (let k = 0; k < maxPoints; k++) {
      const idx = indices[Math.floor(k * step)];
      const j = idx * 3;
      const o = k * 3;
      out[o] = positions[j];
      out[o + 1] = positions[j + 1];
      out[o + 2] = positions[j + 2];
    }
  }
  return out;
}

// ---------- Point segmentation: labels, polygon selection, undo diffs, counts, instances ----------

export const MAX_SEG_UNDO_STEPS = 100;
export const MAX_SEG_UNDO_BYTES = 64 * 1024 * 1024;

export interface LabelDiff {
  indices: Uint32Array;
  before: Uint32Array;
  min: number;
  max: number;
}

export interface SelectInPolygonOptions {
  zClip?: readonly [number, number] | null;
  labels?: Uint32Array | null;
  /** Skip points whose classId !== 0 (hide-labeled view). */
  hideLabeled?: boolean;
  /** Protect mode: skip points whose classId !== 0 && classId !== activeClassId. */
  skipLabeled?: boolean;
  /** Alias for `skipLabeled`. */
  protect?: boolean;
  activeClassId?: number;
}

/** Packs (classId low 16 bits, instanceId high 16 bits) into a uint32 label. Class 0 always packs to 0. */
export function packLabel(classId: number, instanceId = 0): number {
  const c = classId & 0xffff;
  if (c === 0) return 0;
  return (((instanceId & 0xffff) << 16) | c) >>> 0;
}

export function labelClassId(value: number): number {
  return value & 0xffff;
}

export function labelInstanceId(value: number): number {
  return (value >>> 16) & 0xffff;
}

/** Builds a 4-vertex CSS-pixel rectangle polygon from two corners. */
export function rectPolygon(x0: number, y0: number, x1: number, y1: number): [number, number][] {
  const loX = Math.min(x0, x1);
  const hiX = Math.max(x0, x1);
  const loY = Math.min(y0, y1);
  const hiY = Math.max(y0, y1);
  return [
    [loX, loY],
    [hiX, loY],
    [hiX, hiY],
    [loX, hiY],
  ];
}

/** Builds a regular N-gon approximating a CSS-pixel circle. */
export function circlePolygon(cx: number, cy: number, radius: number, segments = 24): [number, number][] {
  const r = Math.max(0.5, radius);
  const n = Math.max(8, Math.round(segments));
  const out: [number, number][] = new Array(n);
  const step = (2 * Math.PI) / n;
  for (let i = 0; i < n; i++) {
    const a = i * step;
    out[i] = [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  }
  return out;
}

/** Builds a convex capsule polygon sweeping a circle of `radius` from (x0, y0) to (x1, y1). */
export function capsulePolygon(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
  halfSegments = 10,
): [number, number][] {
  const dx = x1 - x0;
  const dy = y1 - y0;
  if (dx * dx + dy * dy < 1) return circlePolygon(x1, y1, radius);
  const r = Math.max(0.5, radius);
  const theta = Math.atan2(dy, dx);
  const half = Math.max(4, Math.round(halfSegments));
  const out: [number, number][] = [];
  for (let i = 0; i <= half; i++) {
    const a = theta - Math.PI * 0.5 + (Math.PI * i) / half;
    out.push([x1 + Math.cos(a) * r, y1 + Math.sin(a) * r]);
  }
  for (let i = 0; i <= half; i++) {
    const a = theta + Math.PI * 0.5 + (Math.PI * i) / half;
    out.push([x0 + Math.cos(a) * r, y0 + Math.sin(a) * r]);
  }
  return out;
}

/**
 * Projects all rows through column-major `mvp` into CSS pixels `[0..w] x [0..h]` and returns indices
 * whose projected position falls inside `poly` (full depth cylinder in NDC z ∈ [-1, 1]).
 * Skips hidden rows, rows outside `opts.zClip`, hidden labeled rows (`opts.hideLabeled`), and,
 * with `opts.skipLabeled` / `opts.protect`, rows whose class is not 0 and not `opts.activeClassId`.
 */
export function selectInPolygon(
  positions: Float32Array,
  hidden: Uint8Array | null,
  rows: number,
  mvp: Float32Array,
  w: number,
  h: number,
  poly: readonly (readonly [number, number])[],
  opts?: SelectInPolygonOptions,
): Uint32Array {
  const nVerts = poly.length;
  if (rows <= 0 || w <= 0 || h <= 0 || nVerts < 3) return new Uint32Array(0);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < nVerts; k++) {
    const vx = poly[k][0];
    const vy = poly[k][1];
    if (vx < minX) minX = vx;
    if (vx > maxX) maxX = vx;
    if (vy < minY) minY = vy;
    if (vy > maxY) maxY = vy;
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return new Uint32Array(0);

  // Build non-horizontal edge table with precomputed slopes (zero divisions per point).
  const ex0 = new Float64Array(nVerts);
  const ey0 = new Float64Array(nVerts);
  const ey1 = new Float64Array(nVerts);
  const eSlope = new Float64Array(nVerts);
  let edgeCount = 0;
  for (let k = 0, prev = nVerts - 1; k < nVerts; prev = k++) {
    const x1 = poly[k][0];
    const y1 = poly[k][1];
    const x2 = poly[prev][0];
    const y2 = poly[prev][1];
    if (y1 === y2) continue;
    ex0[edgeCount] = x1;
    ey0[edgeCount] = y1;
    ey1[edgeCount] = y2;
    eSlope[edgeCount] = (x2 - x1) / (y2 - y1);
    edgeCount++;
  }
  if (edgeCount === 0) return new Uint32Array(0);

  // Detect exact axis-aligned rectangle (2 full-height vertical edges at minX and maxX).
  let isRect = false;
  if (nVerts === 4 && edgeCount === 2) {
    let cornersOk = true;
    for (let k = 0; k < 4; k++) {
      const vx = poly[k][0];
      const vy = poly[k][1];
      if ((vx !== minX && vx !== maxX) || (vy !== minY && vy !== maxY)) {
        cornersOk = false;
        break;
      }
    }
    if (cornersOk) {
      const e0Min = Math.min(ey0[0], ey1[0]);
      const e0Max = Math.max(ey0[0], ey1[0]);
      const e1Min = Math.min(ey0[1], ey1[1]);
      const e1Max = Math.max(ey0[1], ey1[1]);
      isRect =
        e0Min === minY &&
        e0Max === maxY &&
        e1Min === minY &&
        e1Max === maxY &&
        ((ex0[0] === minX && ex0[1] === maxX) || (ex0[0] === maxX && ex0[1] === minX));
    }
  }

  // Convert CSS-pixel bounding box to NDC bounds clamped to the visible viewport [-1, 1].
  const eps = isRect ? 0 : 1e-6;
  const ndcMinX = Math.max(-1, (minX / w) * 2 - 1 - eps);
  const ndcMaxX = Math.min(1, (maxX / w) * 2 - 1 + eps);
  const ndcMinY = Math.max(-1, 1 - (maxY / h) * 2 - eps);
  const ndcMaxY = Math.min(1, 1 - (minY / h) * 2 + eps);
  if (ndcMinX > ndcMaxX || ndcMinY > ndcMaxY) return new Uint32Array(0);

  // Precompute column-major MVP entries in local scalars.
  const m0 = mvp[0], m1 = mvp[1], m2 = mvp[2], m3 = mvp[3];
  const m4 = mvp[4], m5 = mvp[5], m6 = mvp[6], m7 = mvp[7];
  const m8 = mvp[8], m9 = mvp[9], m10 = mvp[10], m11 = mvp[11];
  const m12 = mvp[12], m13 = mvp[13], m14 = mvp[14], m15 = mvp[15];

  const halfW = w * 0.5;
  const halfH = h * 0.5;

  const zClip = opts?.zClip ?? null;
  const hasZClip = zClip !== null && Number.isFinite(zClip[0]) && Number.isFinite(zClip[1]);
  const zMin = hasZClip ? zClip[0] : -Infinity;
  const zMax = hasZClip ? zClip[1] : Infinity;

  const labels = opts?.labels ?? null;
  const hideLabeled = Boolean(opts?.hideLabeled) && labels !== null;
  const protect = Boolean(opts?.skipLabeled || opts?.protect) && labels !== null;
  const checkLabels = hideLabeled || protect;
  const activeClassId = (opts?.activeClassId ?? 0) & 0xffff;

  // For large clouds and non-rect polygons, build a 100%-exact 4px-cell accelerator grid:
  // 0 = completely outside, 1 = completely inside, 2 = crossed by an edge (exact ray-cast test).
  let grid: Uint8Array | null = null;
  let gridW = 0;
  let gridH = 0;
  let gridOriginX = 0;
  let gridOriginY = 0;
  let invCell = 0.25;
  if (!isRect && rows >= 2048) {
    const clipMinX = Math.max(0, Math.floor(minX));
    const clipMaxX = Math.min(Math.ceil(w), Math.ceil(maxX));
    const clipMinY = Math.max(0, Math.floor(minY));
    const clipMaxY = Math.min(Math.ceil(h), Math.ceil(maxY));
    const spanX = Math.max(1, clipMaxX - clipMinX);
    const spanY = Math.max(1, clipMaxY - clipMinY);
    let cellSize = 4;
    if ((spanX / cellSize) * (spanY / cellSize) > 250_000) cellSize = 8;
    invCell = 1 / cellSize;
    gridOriginX = clipMinX;
    gridOriginY = clipMinY;
    gridW = Math.ceil(spanX / cellSize) + 1;
    gridH = Math.ceil(spanY / cellSize) + 1;
    grid = new Uint8Array(gridW * gridH);

    // 1. Mark every cell touched by any polygon edge (including horizontal edges) as 2 (boundary).
    for (let k = 0, prev = nVerts - 1; k < nVerts; prev = k++) {
      const x1 = poly[k][0];
      const y1 = poly[k][1];
      const x2 = poly[prev][0];
      const y2 = poly[prev][1];
      const eMinY = Math.min(y1, y2);
      const eMaxY = Math.max(y1, y2);
      const gy0 = Math.max(0, Math.floor((eMinY - gridOriginY) * invCell));
      const gy1 = Math.min(gridH - 1, Math.floor((eMaxY - gridOriginY) * invCell));
      if (gy0 > gy1) continue;
      const dy = y2 - y1;
      if (gy0 === gy1 || Math.abs(dy) < 1e-12) {
        const gx0 = Math.max(0, Math.floor((Math.min(x1, x2) - gridOriginX) * invCell));
        const gx1 = Math.min(gridW - 1, Math.floor((Math.max(x1, x2) - gridOriginX) * invCell));
        const rowOff = gy0 * gridW;
        for (let gx = gx0; gx <= gx1; gx++) grid[rowOff + gx] = 2;
      } else {
        const slope = (x2 - x1) / dy;
        for (let gy = gy0; gy <= gy1; gy++) {
          const yTop = gridOriginY + gy * cellSize;
          const yBot = yTop + cellSize;
          const ya = Math.max(eMinY, yTop);
          const yb = Math.min(eMaxY, yBot);
          const xa = x1 + (ya - y1) * slope;
          const xb = x1 + (yb - y1) * slope;
          const gx0 = Math.max(0, Math.floor((Math.min(xa, xb) - gridOriginX) * invCell));
          const gx1 = Math.min(gridW - 1, Math.floor((Math.max(xa, xb) - gridOriginX) * invCell));
          const rowOff = gy * gridW;
          for (let gx = gx0; gx <= gx1; gx++) grid[rowOff + gx] = 2;
        }
      }
    }

    // 2. Classify each contiguous non-boundary run in each row via one exact ray-cast at cell center.
    for (let gy = 0; gy < gridH; gy++) {
      const rowOff = gy * gridW;
      const cy = gridOriginY + (gy + 0.5) * cellSize;
      let gx = 0;
      while (gx < gridW) {
        if (grid[rowOff + gx] === 2) {
          gx++;
          continue;
        }
        const runStart = gx;
        while (gx < gridW && grid[rowOff + gx] !== 2) gx++;
        const cx = gridOriginX + (runStart + 0.5) * cellSize;
        let inside = false;
        for (let e = 0; e < edgeCount; e++) {
          const y0 = ey0[e];
          const y1 = ey1[e];
          if ((y0 > cy) !== (y1 > cy) && cx < ex0[e] + (cy - y0) * eSlope[e]) {
            inside = !inside;
          }
        }
        if (inside) {
          grid.fill(1, rowOff + runStart, rowOff + gx);
        }
      }
    }
  }

  let cap = 4096;
  let out = new Uint32Array(cap);
  let count = 0;

  if (isRect) {
    for (let i = 0, j = 0; i < rows; i++, j += 3) {
      if (hidden !== null && hidden[i] !== 0) continue;
      const x = positions[j];
      const y = positions[j + 1];
      const z = positions[j + 2];
      if (hasZClip && (z < zMin || z > zMax)) continue;
      const cw = m3 * x + m7 * y + m11 * z + m15;
      if (cw <= 1e-6) continue;
      const cx = m0 * x + m4 * y + m8 * z + m12;
      if (cx < ndcMinX * cw || cx > ndcMaxX * cw) continue;
      const cy = m1 * x + m5 * y + m9 * z + m13;
      if (cy < ndcMinY * cw || cy > ndcMaxY * cw) continue;
      const cz = m2 * x + m6 * y + m10 * z + m14;
      if (cz < -cw || cz > cw) continue;
      if (checkLabels) {
        const cid = labels![i] & 0xffff;
        if (hideLabeled && cid !== 0) continue;
        if (protect && cid !== 0 && cid !== activeClassId) continue;
      }
      if (count === cap) {
        cap <<= 1;
        const next = new Uint32Array(cap);
        next.set(out);
        out = next;
      }
      out[count++] = i;
    }
  } else if (grid !== null) {
    const gMaxX = gridW - 1;
    const gMaxY = gridH - 1;
    for (let i = 0, j = 0; i < rows; i++, j += 3) {
      if (hidden !== null && hidden[i] !== 0) continue;
      const x = positions[j];
      const y = positions[j + 1];
      const z = positions[j + 2];
      if (hasZClip && (z < zMin || z > zMax)) continue;
      const cw = m3 * x + m7 * y + m11 * z + m15;
      if (cw <= 1e-6) continue;
      const cx = m0 * x + m4 * y + m8 * z + m12;
      if (cx < ndcMinX * cw || cx > ndcMaxX * cw) continue;
      const cy = m1 * x + m5 * y + m9 * z + m13;
      if (cy < ndcMinY * cw || cy > ndcMaxY * cw) continue;
      const cz = m2 * x + m6 * y + m10 * z + m14;
      if (cz < -cw || cz > cw) continue;
      if (checkLabels) {
        const cid = labels![i] & 0xffff;
        if (hideLabeled && cid !== 0) continue;
        if (protect && cid !== 0 && cid !== activeClassId) continue;
      }
      const invW = 1 / cw;
      const sx = (cx * invW + 1) * halfW;
      const sy = (1 - cy * invW) * halfH;
      let gx = ((sx - gridOriginX) * invCell) | 0;
      let gy = ((sy - gridOriginY) * invCell) | 0;
      if (gx < 0) gx = 0;
      else if (gx > gMaxX) gx = gMaxX;
      if (gy < 0) gy = 0;
      else if (gy > gMaxY) gy = gMaxY;
      const cell = grid[gy * gridW + gx];
      if (cell === 0) continue;
      if (cell === 2) {
        let inside = false;
        for (let e = 0; e < edgeCount; e++) {
          const y0 = ey0[e];
          const y1 = ey1[e];
          if ((y0 > sy) !== (y1 > sy) && sx < ex0[e] + (sy - y0) * eSlope[e]) {
            inside = !inside;
          }
        }
        if (!inside) continue;
      }
      if (count === cap) {
        cap <<= 1;
        const next = new Uint32Array(cap);
        next.set(out);
        out = next;
      }
      out[count++] = i;
    }
  } else {
    for (let i = 0, j = 0; i < rows; i++, j += 3) {
      if (hidden !== null && hidden[i] !== 0) continue;
      const x = positions[j];
      const y = positions[j + 1];
      const z = positions[j + 2];
      if (hasZClip && (z < zMin || z > zMax)) continue;
      const cw = m3 * x + m7 * y + m11 * z + m15;
      if (cw <= 1e-6) continue;
      const cx = m0 * x + m4 * y + m8 * z + m12;
      if (cx < ndcMinX * cw || cx > ndcMaxX * cw) continue;
      const cy = m1 * x + m5 * y + m9 * z + m13;
      if (cy < ndcMinY * cw || cy > ndcMaxY * cw) continue;
      const cz = m2 * x + m6 * y + m10 * z + m14;
      if (cz < -cw || cz > cw) continue;
      if (checkLabels) {
        const cid = labels![i] & 0xffff;
        if (hideLabeled && cid !== 0) continue;
        if (protect && cid !== 0 && cid !== activeClassId) continue;
      }
      const invW = 1 / cw;
      const sx = (cx * invW + 1) * halfW;
      const sy = (1 - cy * invW) * halfH;
      let inside = false;
      for (let e = 0; e < edgeCount; e++) {
        const y0 = ey0[e];
        const y1 = ey1[e];
        if ((y0 > sy) !== (y1 > sy) && sx < ex0[e] + (sy - y0) * eSlope[e]) {
          inside = !inside;
        }
      }
      if (!inside) continue;
      if (count === cap) {
        cap <<= 1;
        const next = new Uint32Array(cap);
        next.set(out);
        out = next;
      }
      out[count++] = i;
    }
  }

  return count === 0 ? new Uint32Array(0) : out.slice(0, count);
}

/**
 * Applies `value` to `labels[idx]` for every index in `indices` whose current value differs.
 * Returns a compact undo diff (`indices`, `before`, plus inclusive `min`/`max` changed index).
 */
export function applyLabel(
  labels: Uint32Array,
  indices: ArrayLike<number>,
  value: number,
): LabelDiff {
  const n = indices.length;
  const rows = labels.length;
  if (n === 0 || rows === 0) {
    return { indices: new Uint32Array(0), before: new Uint32Array(0), min: 0, max: -1 };
  }
  const val = value >>> 0;
  const idxBuf = new Uint32Array(n);
  const prevBuf = new Uint32Array(n);
  let count = 0;
  let min = rows;
  let max = -1;

  for (let k = 0; k < n; k++) {
    const idx = indices[k];
    if (idx < 0 || idx >= rows) continue;
    const old = labels[idx];
    if (old === val) continue;
    labels[idx] = val;
    idxBuf[count] = idx;
    prevBuf[count] = old;
    count++;
    if (idx < min) min = idx;
    if (idx > max) max = idx;
  }

  if (count === 0) {
    return { indices: new Uint32Array(0), before: new Uint32Array(0), min: 0, max: -1 };
  }
  return {
    indices: count === n ? idxBuf : idxBuf.slice(0, count),
    before: count === n ? prevBuf : prevBuf.slice(0, count),
    min,
    max,
  };
}

/**
 * Reverts a `LabelDiff` in place on `labels` and returns the inverse diff (suitable for redo).
 */
export function revertDiff(labels: Uint32Array, diff: LabelDiff): LabelDiff {
  const n = diff.indices.length;
  const rows = labels.length;
  if (n === 0 || rows === 0) {
    return { indices: new Uint32Array(0), before: new Uint32Array(0), min: 0, max: -1 };
  }
  const prev = new Uint32Array(n);
  let min = rows;
  let max = -1;
  for (let k = 0; k < n; k++) {
    const idx = diff.indices[k];
    if (idx < 0 || idx >= rows) continue;
    prev[k] = labels[idx];
    labels[idx] = diff.before[k];
    if (idx < min) min = idx;
    if (idx > max) max = idx;
  }
  return {
    indices: diff.indices,
    before: prev,
    min: max >= 0 ? min : 0,
    max,
  };
}

/** Merges multiple disjoint-index label diffs (e.g. stamps of one brush drag) into one diff. */
export function mergeLabelDiffs(diffs: readonly LabelDiff[]): LabelDiff {
  let total = 0;
  let min = Infinity;
  let max = -1;
  for (const d of diffs) {
    const len = d.indices.length;
    if (len === 0) continue;
    total += len;
    if (d.min < min) min = d.min;
    if (d.max > max) max = d.max;
  }
  if (total === 0) {
    return { indices: new Uint32Array(0), before: new Uint32Array(0), min: 0, max: -1 };
  }
  const indices = new Uint32Array(total);
  const before = new Uint32Array(total);
  let off = 0;
  for (const d of diffs) {
    const len = d.indices.length;
    if (len === 0) continue;
    indices.set(d.indices, off);
    before.set(d.before, off);
    off += len;
  }
  return { indices, before, min, max };
}

export function labelDiffBytes(diff: LabelDiff): number {
  return diff.indices.byteLength + diff.before.byteLength;
}

/** Appends a label diff, dropping the oldest entries when count > maxSteps or total bytes > maxBytes. */
export function pushLabelDiff(
  stack: readonly LabelDiff[],
  diff: LabelDiff,
  maxSteps = MAX_SEG_UNDO_STEPS,
  maxBytes = MAX_SEG_UNDO_BYTES,
): LabelDiff[] {
  const next = [...stack, diff];
  while (next.length > maxSteps) next.shift();
  let bytes = 0;
  for (const d of next) bytes += labelDiffBytes(d);
  while (bytes > maxBytes && next.length > 0) {
    const dropped = next.shift()!;
    bytes -= labelDiffBytes(dropped);
  }
  return next;
}

/** Counts points per class id (low 16 bits, 0 = unlabeled), optionally skipping hidden rows. */
export function labelCounts(labels: Uint32Array, hidden?: Uint8Array | null): Record<number, number> {
  const hist = new Uint32Array(256);
  const n = labels.length;
  if (hidden && hidden.length >= n) {
    for (let i = 0; i < n; i++) {
      if (hidden[i] !== 0) continue;
      const cid = labels[i] & 0xffff;
      if (cid < 256) hist[cid]++;
    }
  } else {
    for (let i = 0; i < n; i++) {
      const cid = labels[i] & 0xffff;
      if (cid < 256) hist[cid]++;
    }
  }
  const out: Record<number, number> = { 0: hist[0] };
  for (let c = 1; c < 256; c++) {
    if (hist[c] > 0) out[c] = hist[c];
  }
  return out;
}

/** Returns the next free globally unique instance id in 1..65535 (or 0 if exhausted). */
export function nextInstanceId(
  instances: readonly { id: number; classId: number }[],
  labels?: Uint32Array | null,
): number {
  let maxId = 0;
  const used = new Set<number>();
  for (const inst of instances) {
    if (inst.id >= 1 && inst.id <= 65535) {
      used.add(inst.id);
      if (inst.id > maxId) maxId = inst.id;
    }
  }
  if (labels) {
    const n = labels.length;
    for (let i = 0; i < n; i++) {
      const iid = (labels[i] >>> 16) & 0xffff;
      if (iid > 0) {
        used.add(iid);
        if (iid > maxId) maxId = iid;
      }
    }
  }
  if (maxId < 65535) return maxId + 1;
  for (let id = 1; id <= 65535; id++) {
    if (!used.has(id)) return id;
  }
  return 0;
}

// ---------- Absolute <-> origin-relative Z conversion (z-clip UI) ----------

/** Converts an origin-relative z value into absolute file coordinates. */
export function relativeToAbsoluteZ(relZ: number, originZ: number): number {
  return relZ + originZ;
}

/** Converts an absolute file z coordinate back into origin-relative coordinates. */
export function absoluteToRelativeZ(absZ: number, originZ: number): number {
  return absZ - originZ;
}

// ---------- Mesh: face adjacency (shared edge), face normals, angle-based region fill ----------

export interface FaceAdjacency {
  faceCount: number;
  offsets: Uint32Array;
  neighbors: Uint32Array;
}

export interface GrowByAngleOptions {
  labels?: Uint32Array | null;
  protect?: boolean;
  skipLabeled?: boolean;
  activeClassId?: number;
}

function nextPow2(n: number): number {
  let p = 16;
  while (p < n) p <<= 1;
  return p;
}

/**
 * Builds undirected shared-edge face adjacency in CSR format from source-polygon CSR (`faceStart`, `faceVerts`).
 * Degenerate faces (< 3 vertices) have no neighbors; handles triangles, quads, n-gons, and non-manifold edges.
 */
export function buildFaceAdjacency(
  faceStart: Uint32Array,
  faceVerts: Uint32Array,
  faceCount?: number,
): FaceAdjacency {
  const fc = faceCount ?? (faceStart.length > 0 ? faceStart.length - 1 : 0);
  if (fc <= 0 || faceVerts.length === 0) {
    return {
      faceCount: Math.max(0, fc),
      offsets: new Uint32Array(Math.max(0, fc) + 1),
      neighbors: new Uint32Array(0),
    };
  }

  const maxHalfEdges = faceVerts.length;
  let cap = nextPow2(Math.max(16, maxHalfEdges));
  let mask = cap - 1;
  let htA = new Uint32Array(cap);
  let htB = new Uint32Array(cap);
  let htHead = new Int32Array(cap).fill(-1);
  let uniqueEdges = 0;

  const edgeFace = new Int32Array(maxHalfEdges);
  const edgeNext = new Int32Array(maxHalfEdges);
  let halfEdgeCount = 0;

  const rehash = () => {
    const oldCap = cap;
    const oldA = htA;
    const oldB = htB;
    const oldHead = htHead;
    cap <<= 1;
    mask = cap - 1;
    htA = new Uint32Array(cap);
    htB = new Uint32Array(cap);
    htHead = new Int32Array(cap).fill(-1);
    for (let s = 0; s < oldCap; s++) {
      const head = oldHead[s];
      if (head === -1) continue;
      const a = oldA[s];
      const b = oldB[s];
      let slot = ((Math.imul(a, 2654435761) ^ Math.imul(b, 2246822519)) >>> 0) & mask;
      while (htHead[slot] !== -1) slot = (slot + 1) & mask;
      htA[slot] = a;
      htB[slot] = b;
      htHead[slot] = head;
    }
  };

  for (let f = 0; f < fc; f++) {
    const s = faceStart[f];
    const e = faceStart[f + 1];
    const k = e - s;
    if (k < 3) continue;
    for (let i = 0; i < k; i++) {
      const u = faceVerts[s + i];
      const v = faceVerts[s + (i + 1 === k ? 0 : i + 1)];
      if (u === v) continue;
      const a = u < v ? u : v;
      const b = u < v ? v : u;
      let slot = ((Math.imul(a, 2654435761) ^ Math.imul(b, 2246822519)) >>> 0) & mask;
      for (;;) {
        const head = htHead[slot];
        if (head === -1) {
          htA[slot] = a;
          htB[slot] = b;
          const he = halfEdgeCount++;
          edgeFace[he] = f;
          edgeNext[he] = -1;
          htHead[slot] = he;
          uniqueEdges++;
          if (uniqueEdges * 4 >= cap * 3) rehash();
          break;
        }
        if (htA[slot] === a && htB[slot] === b) {
          // Avoid pushing the same face twice on the exact same edge.
          if (edgeFace[head] !== f) {
            const he = halfEdgeCount++;
            edgeFace[he] = f;
            edgeNext[he] = head;
            htHead[slot] = he;
          }
          break;
        }
        slot = (slot + 1) & mask;
      }
    }
  }

  // Pass 1: count neighbor slots per face.
  const deg = new Uint32Array(fc);
  const nmBuf = new Int32Array(64);
  for (let slot = 0; slot < cap; slot++) {
    const e0 = htHead[slot];
    if (e0 === -1) continue;
    const e1 = edgeNext[e0];
    if (e1 === -1) continue;
    const e2 = edgeNext[e1];
    if (e2 === -1) {
      const f0 = edgeFace[e0];
      const f1 = edgeFace[e1];
      if (f0 !== f1) {
        deg[f0]++;
        deg[f1]++;
      }
    } else {
      let n = 0;
      for (let cur = e0; cur !== -1 && n < 64; cur = edgeNext[cur]) {
        const f = edgeFace[cur];
        let dup = false;
        for (let j = 0; j < n; j++) {
          if (nmBuf[j] === f) {
            dup = true;
            break;
          }
        }
        if (!dup) nmBuf[n++] = f;
      }
      if (n >= 2) {
        const add = n - 1;
        for (let i = 0; i < n; i++) deg[nmBuf[i]] += add;
      }
    }
  }

  const offsets = new Uint32Array(fc + 1);
  for (let f = 0; f < fc; f++) offsets[f + 1] = offsets[f] + deg[f];
  let neighbors = new Uint32Array(offsets[fc]);
  const cursor = offsets.slice(0, fc);
  let hadDup = false;

  const pushNeighbor = (from: number, to: number) => {
    const start = offsets[from];
    const end = cursor[from];
    for (let k = start; k < end; k++) {
      if (neighbors[k] === to) {
        hadDup = true;
        return;
      }
    }
    neighbors[end] = to;
    cursor[from] = end + 1;
  };

  // Pass 2: fill CSR neighbor list.
  for (let slot = 0; slot < cap; slot++) {
    const e0 = htHead[slot];
    if (e0 === -1) continue;
    const e1 = edgeNext[e0];
    if (e1 === -1) continue;
    const e2 = edgeNext[e1];
    if (e2 === -1) {
      const f0 = edgeFace[e0];
      const f1 = edgeFace[e1];
      if (f0 !== f1) {
        pushNeighbor(f0, f1);
        pushNeighbor(f1, f0);
      }
    } else {
      let n = 0;
      for (let cur = e0; cur !== -1 && n < 64; cur = edgeNext[cur]) {
        const f = edgeFace[cur];
        let dup = false;
        for (let j = 0; j < n; j++) {
          if (nmBuf[j] === f) {
            dup = true;
            break;
          }
        }
        if (!dup) nmBuf[n++] = f;
      }
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          pushNeighbor(nmBuf[i], nmBuf[j]);
          pushNeighbor(nmBuf[j], nmBuf[i]);
        }
      }
    }
  }

  // Compact only if duplicate shared-edge neighbors were skipped.
  if (hadDup) {
    const newOffsets = new Uint32Array(fc + 1);
    for (let f = 0; f < fc; f++) {
      newOffsets[f + 1] = newOffsets[f] + (cursor[f] - offsets[f]);
    }
    const compact = new Uint32Array(newOffsets[fc]);
    for (let f = 0; f < fc; f++) {
      const len = cursor[f] - offsets[f];
      if (len > 0) compact.set(neighbors.subarray(offsets[f], cursor[f]), newOffsets[f]);
    }
    return { faceCount: fc, offsets: newOffsets, neighbors: compact };
  }

  return { faceCount: fc, offsets, neighbors };
}

/**
 * Computes unit face normals (3 floats per source face) from vertex positions and source-polygon CSR.
 * Uses triangle-fan cross-product accumulation so quads/n-gons work cleanly; degenerate faces get [0, 0, 0].
 */
export function computeFaceNormals(
  positions: Float32Array,
  faceStart: Uint32Array,
  faceVerts: Uint32Array,
  faceCount?: number,
): Float32Array {
  const fc = faceCount ?? (faceStart.length > 0 ? faceStart.length - 1 : 0);
  const out = new Float32Array(Math.max(0, fc) * 3);
  for (let f = 0; f < fc; f++) {
    const s = faceStart[f];
    const e = faceStart[f + 1];
    const k = e - s;
    if (k < 3) continue;
    const v0 = faceVerts[s] * 3;
    const x0 = positions[v0];
    const y0 = positions[v0 + 1];
    const z0 = positions[v0 + 2];
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let t = 1; t < k - 1; t++) {
      const v1 = faceVerts[s + t] * 3;
      const v2 = faceVerts[s + t + 1] * 3;
      const e1x = positions[v1] - x0;
      const e1y = positions[v1 + 1] - y0;
      const e1z = positions[v1 + 2] - z0;
      const e2x = positions[v2] - x0;
      const e2y = positions[v2 + 1] - y0;
      const e2z = positions[v2 + 2] - z0;
      nx += e1y * e2z - e1z * e2y;
      ny += e1z * e2x - e1x * e2z;
      nz += e1x * e2y - e1y * e2x;
    }
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      const inv = 1 / len;
      const o = f * 3;
      out[o] = nx * inv;
      out[o + 1] = ny * inv;
      out[o + 2] = nz * inv;
    }
  }
  return out;
}

/**
 * BFS region growing starting at `seedFace` across shared-edge neighbors while the angle between
 * each neighbor's normal and the SEED face's normal is <= `maxAngleDeg`.
 * Respects protect mode (`opts.protect` / `opts.skipLabeled` + `opts.labels` + `opts.activeClassId`).
 */
export function growByAngle(
  seedFace: number,
  maxAngleDeg: number,
  adjacency: FaceAdjacency,
  normals: Float32Array,
  opts?: GrowByAngleOptions,
): Uint32Array {
  const fc = adjacency.faceCount;
  if (!Number.isInteger(seedFace) || seedFace < 0 || seedFace >= fc) return new Uint32Array(0);

  const labels = opts?.labels ?? null;
  const protect = Boolean(opts?.protect || opts?.skipLabeled) && labels !== null;
  const activeClassId = (opts?.activeClassId ?? 0) & 0xffff;

  if (protect) {
    const seedCid = labels![seedFace] & 0xffff;
    if (seedCid !== 0 && seedCid !== activeClassId) return new Uint32Array(0);
  }

  const so = seedFace * 3;
  const snx = normals[so];
  const sny = normals[so + 1];
  const snz = normals[so + 2];
  if (snx * snx + sny * sny + snz * snz < 1e-12) {
    return new Uint32Array([seedFace]);
  }

  const clampedDeg = Math.max(0, Math.min(180, Number.isFinite(maxAngleDeg) ? maxAngleDeg : 30));
  const cosThresh = Math.cos((clampedDeg * Math.PI) / 180) - 1e-6;
  const { offsets, neighbors } = adjacency;

  const visited = new Uint8Array(fc);
  let cap = Math.min(fc, 1024);
  let queue = new Uint32Array(cap);
  let head = 0;
  let tail = 0;

  visited[seedFace] = 1;
  queue[tail++] = seedFace;

  while (head < tail) {
    const cur = queue[head++];
    const start = offsets[cur];
    const end = offsets[cur + 1];
    for (let k = start; k < end; k++) {
      const nb = neighbors[k];
      if (visited[nb] !== 0) continue;
      visited[nb] = 1;
      if (protect) {
        const cid = labels![nb] & 0xffff;
        if (cid !== 0 && cid !== activeClassId) continue;
      }
      const no = nb * 3;
      const nx = normals[no];
      const ny = normals[no + 1];
      const nz = normals[no + 2];
      if (nx * nx + ny * ny + nz * nz < 1e-12) continue;
      if (nx * snx + ny * sny + nz * snz >= cosThresh) {
        if (tail === cap) {
          cap = Math.min(fc, cap << 1);
          const next = new Uint32Array(cap);
          next.set(queue);
          queue = next;
        }
        queue[tail++] = nb;
      }
    }
  }

  return queue.slice(0, tail);
}
