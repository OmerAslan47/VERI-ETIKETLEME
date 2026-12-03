// Column-major 4x4 matrix math and 3D projection helpers for WebGL2.
// Electron- and DOM-free so Node tests (`math.test.ts`) run directly.

export type Vec3 = [number, number, number];
export type Mat4 = Float32Array;

export interface Ray3 {
  origin: Vec3;
  dir: Vec3;
}

export function mat4Identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

/** Column-major 4x4 matrix product: out = a * b. Safe if out aliases a or b. */
export function mat4Multiply(a: Float32Array, b: Float32Array, out?: Float32Array): Mat4 {
  const a00 = a[0], a10 = a[1], a20 = a[2], a30 = a[3];
  const a01 = a[4], a11 = a[5], a21 = a[6], a31 = a[7];
  const a02 = a[8], a12 = a[9], a22 = a[10], a32 = a[11];
  const a03 = a[12], a13 = a[13], a23 = a[14], a33 = a[15];

  const b00 = b[0], b10 = b[1], b20 = b[2], b30 = b[3];
  const b01 = b[4], b11 = b[5], b21 = b[6], b31 = b[7];
  const b02 = b[8], b12 = b[9], b22 = b[10], b32 = b[11];
  const b03 = b[12], b13 = b[13], b23 = b[14], b33 = b[15];

  const dst = out ?? new Float32Array(16);
  dst[0] = a00 * b00 + a01 * b10 + a02 * b20 + a03 * b30;
  dst[1] = a10 * b00 + a11 * b10 + a12 * b20 + a13 * b30;
  dst[2] = a20 * b00 + a21 * b10 + a22 * b20 + a23 * b30;
  dst[3] = a30 * b00 + a31 * b10 + a32 * b20 + a33 * b30;

  dst[4] = a00 * b01 + a01 * b11 + a02 * b21 + a03 * b31;
  dst[5] = a10 * b01 + a11 * b11 + a12 * b21 + a13 * b31;
  dst[6] = a20 * b01 + a21 * b11 + a22 * b21 + a23 * b31;
  dst[7] = a30 * b01 + a31 * b11 + a32 * b21 + a33 * b31;

  dst[8] = a00 * b02 + a01 * b12 + a02 * b22 + a03 * b32;
  dst[9] = a10 * b02 + a11 * b12 + a12 * b22 + a13 * b32;
  dst[10] = a20 * b02 + a21 * b12 + a22 * b22 + a23 * b32;
  dst[11] = a30 * b02 + a31 * b12 + a32 * b22 + a33 * b32;

  dst[12] = a00 * b03 + a01 * b13 + a02 * b23 + a03 * b33;
  dst[13] = a10 * b03 + a11 * b13 + a12 * b23 + a13 * b33;
  dst[14] = a20 * b03 + a21 * b13 + a22 * b23 + a23 * b33;
  dst[15] = a30 * b03 + a31 * b13 + a32 * b23 + a33 * b33;
  return dst;
}

/** Inverts a column-major 4x4 matrix; returns null if singular. Safe if out aliases m. */
export function mat4Invert(m: Float32Array, out?: Float32Array): Mat4 | null {
  const m00 = m[0], m01 = m[1], m02 = m[2], m03 = m[3];
  const m10 = m[4], m11 = m[5], m12 = m[6], m13 = m[7];
  const m20 = m[8], m21 = m[9], m22 = m[10], m23 = m[11];
  const m30 = m[12], m31 = m[13], m32 = m[14], m33 = m[15];

  const b00 = m00 * m11 - m01 * m10;
  const b01 = m00 * m12 - m02 * m10;
  const b02 = m00 * m13 - m03 * m10;
  const b03 = m01 * m12 - m02 * m11;
  const b04 = m01 * m13 - m03 * m11;
  const b05 = m02 * m13 - m03 * m12;
  const b06 = m20 * m31 - m21 * m30;
  const b07 = m20 * m32 - m22 * m30;
  const b08 = m20 * m33 - m23 * m30;
  const b09 = m21 * m32 - m22 * m31;
  const b10 = m21 * m33 - m23 * m31;
  const b11 = m22 * m33 - m23 * m32;

  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return null;
  const invDet = 1 / det;

  const dst = out ?? new Float32Array(16);
  dst[0] = (m11 * b11 - m12 * b10 + m13 * b09) * invDet;
  dst[1] = (m02 * b10 - m01 * b11 - m03 * b09) * invDet;
  dst[2] = (m31 * b05 - m32 * b04 + m33 * b03) * invDet;
  dst[3] = (m22 * b04 - m21 * b05 - m23 * b03) * invDet;

  dst[4] = (m12 * b08 - m10 * b11 - m13 * b07) * invDet;
  dst[5] = (m00 * b11 - m02 * b08 + m03 * b07) * invDet;
  dst[6] = (m32 * b02 - m30 * b05 - m33 * b01) * invDet;
  dst[7] = (m20 * b05 - m22 * b02 + m23 * b01) * invDet;

  dst[8] = (m10 * b10 - m11 * b08 + m13 * b06) * invDet;
  dst[9] = (m01 * b08 - m00 * b10 - m03 * b06) * invDet;
  dst[10] = (m30 * b04 - m31 * b02 + m33 * b00) * invDet;
  dst[11] = (m21 * b02 - m20 * b04 - m23 * b00) * invDet;

  dst[12] = (m11 * b07 - m10 * b09 - m12 * b06) * invDet;
  dst[13] = (m00 * b09 - m01 * b07 + m02 * b06) * invDet;
  dst[14] = (m31 * b01 - m30 * b03 - m32 * b00) * invDet;
  dst[15] = (m20 * b03 - m21 * b01 + m22 * b00) * invDet;
  return dst;
}

/** Right-handed WebGL perspective projection (NDC z in [-1, 1]). */
export function mat4Perspective(fovyRad: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovyRad * 0.5);
  const nf = 1 / (near - far);
  const m = new Float32Array(16);
  m[0] = f / Math.max(1e-6, aspect);
  m[5] = f;
  m[10] = (far + near) * nf;
  m[11] = -1;
  m[14] = 2 * far * near * nf;
  return m;
}

/** Right-handed WebGL orthographic projection (NDC z in [-1, 1]). */
export function mat4Ortho(
  left: number,
  right: number,
  bottom: number,
  top: number,
  near: number,
  far: number,
): Mat4 {
  const lr = 1 / (left - right);
  const bt = 1 / (bottom - top);
  const nf = 1 / (near - far);
  const m = new Float32Array(16);
  m[0] = -2 * lr;
  m[5] = -2 * bt;
  m[10] = 2 * nf;
  m[12] = (left + right) * lr;
  m[13] = (top + bottom) * bt;
  m[14] = (far + near) * nf;
  m[15] = 1;
  return m;
}

/** Right-handed lookAt view matrix from eye toward target with given up direction. */
export function mat4LookAt(
  eye: readonly number[],
  target: readonly number[],
  up: readonly number[],
): Mat4 {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  let zLen = Math.hypot(zx, zy, zz);
  if (zLen < 1e-12) {
    zx = 0;
    zy = 0;
    zz = 1;
  } else {
    zx /= zLen;
    zy /= zLen;
    zz /= zLen;
  }

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  let xLen = Math.hypot(xx, xy, xz);
  if (xLen < 1e-12) {
    xx = 1;
    xy = 0;
    xz = 0;
  } else {
    xx /= xLen;
    xy /= xLen;
    xz /= xLen;
  }

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  const m = new Float32Array(16);
  m[0] = xx;
  m[1] = yx;
  m[2] = zx;
  m[3] = 0;

  m[4] = xy;
  m[5] = yy;
  m[6] = zy;
  m[7] = 0;

  m[8] = xz;
  m[9] = yz;
  m[10] = zz;
  m[11] = 0;

  m[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  m[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  m[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  m[15] = 1;
  return m;
}

/** Transforms a 3D point by a column-major 4x4 matrix with perspective divide. */
export function transformPoint(m: Float32Array, p: readonly number[]): Vec3 {
  const x = p[0], y = p[1], z = p[2];
  const rx = m[0] * x + m[4] * y + m[8] * z + m[12];
  const ry = m[1] * x + m[5] * y + m[9] * z + m[13];
  const rz = m[2] * x + m[6] * y + m[10] * z + m[14];
  const rw = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (Math.abs(rw) < 1e-18) return [NaN, NaN, NaN];
  const invW = 1 / rw;
  return [rx * invW, ry * invW, rz * invW];
}

/** Projects a 3D point to CSS pixel coordinates [sx, sy, ndcZ] (y down). */
export function project(
  mvp: Float32Array,
  p: readonly number[],
  width: number,
  height: number,
): Vec3 {
  const x = p[0], y = p[1], z = p[2];
  const cx = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12];
  const cy = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
  const cz = mvp[2] * x + mvp[6] * y + mvp[10] * z + mvp[14];
  const cw = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
  if (Math.abs(cw) < 1e-18) return [NaN, NaN, NaN];
  const invW = 1 / cw;
  const ndcX = cx * invW;
  const ndcY = cy * invW;
  const ndcZ = cz * invW;
  return [(ndcX * 0.5 + 0.5) * width, (0.5 - ndcY * 0.5) * height, ndcZ];
}

/** Unprojects CSS pixel coordinates (y down) into a world-space ray using inv(MVP). */
export function unprojectRay(
  invMvp: Float32Array,
  sx: number,
  sy: number,
  width: number,
  height: number,
): Ray3 {
  const ndcX = (sx / Math.max(1e-6, width)) * 2 - 1;
  const ndcY = 1 - (sy / Math.max(1e-6, height)) * 2;
  const nearPt = transformPoint(invMvp, [ndcX, ndcY, -1]);
  const farPt = transformPoint(invMvp, [ndcX, ndcY, 1]);
  const dx = farPt[0] - nearPt[0];
  const dy = farPt[1] - nearPt[1];
  const dz = farPt[2] - nearPt[2];
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-12) return { origin: nearPt, dir: [0, 0, -1] };
  return {
    origin: nearPt,
    dir: [dx / len, dy / len, dz / len],
  };
}

/** Intersects a 3D ray with a horizontal plane z = planeZ; returns null if parallel. */
export function intersectPlaneZ(ray: Ray3, planeZ: number): Vec3 | null {
  if (Math.abs(ray.dir[2]) < 1e-12) return null;
  const t = (planeZ - ray.origin[2]) / ray.dir[2];
  return [ray.origin[0] + ray.dir[0] * t, ray.origin[1] + ray.dir[1] * t, planeZ];
}
