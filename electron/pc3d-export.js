// 3D labeling exporters for all 9 formats in design report section 5.2 (Electron-free, Node-tested).
// Box convention: LiDAR frame (x fwd, y left, z up), geometric center [x,y,z], size [dx,dy,dz], yaw CCW from +x.
// Excludes cuboids with review === 'pending' and writes into a freshly created `pc3d-labels` (`-2`, `-3` ...) folder.
import { copyFile, mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { imageSize } from './convert.js';
import { createUniqueDir } from './frames.js';
import { readMesh, readMeshLabels } from './mesh.js';
import { parseHexColor, readPc3dLabels } from './pc3d.js';
import { outputBase, readPointCloud, writePointCloud } from './pointcloud.js';

export const PC3D_EXPORT_FORMATS = /** @type {const} */ ([
  'openpcdet',
  'kitti',
  'nuscenes',
  'semantickitti',
  'pointcept',
  'ply-labels',
  'mesh-ply',
  'mesh-obj',
  'mesh-npy',
]);

const CLOUD_FORMATS = new Set(['openpcdet', 'kitti', 'nuscenes', 'semantickitti', 'pointcept', 'ply-labels']);
const MESH_FORMATS = new Set(['mesh-ply', 'mesh-obj', 'mesh-npy']);
const NPY_MAGIC = Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]); // \x93NUMPY
const IS_LE = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;
const UNLABELED_RGB = /** @type {[number, number, number]} */ ([128, 128, 128]);
const CHUNK_BYTES = 4 * 1024 * 1024;

/** @typedef {(typeof PC3D_EXPORT_FORMATS)[number]} Pc3dExportFormat */
/** @typedef {{
 *   file: string,
 *   kind?: 'cloud' | 'mesh',
 *   binColumns?: 4 | 5,
 *   cloud?: import('./pointcloud.js').Cloud,
 *   mesh?: import('./mesh.js').MeshData,
 *   cuboids?: import('./pc3d.js').Pc3dCuboid[],
 *   instances?: import('./pc3d.js').Pc3dInstance[],
 *   labels?: Uint32Array | null,
 * }} Pc3dExportItem */

/** @param {AbortSignal | undefined} signal */
function checkAbort(signal) {
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
}

/** @param {import('node:fs/promises').FileHandle} fh @param {Uint8Array} buf @param {number} len */
async function writeAll(fh, buf, len) {
  for (let off = 0; off < len; ) {
    const { bytesWritten } = await fh.write(buf, off, len - off);
    off += bytesWritten;
  }
}

/**
 * Writes a NumPy v1.0 `.npy` file for `<f4`, `<i4`, or `|u1` with shape `(N,)` or `(N, k)`.
 * @param {string} filePath
 * @param {Float32Array | Int32Array | Uint8Array} array
 * @param {'<f4' | '<i4' | '|u1'} dtype
 * @param {readonly number[]} shape
 */
export async function writeNpy(filePath, array, dtype, shape) {
  const expected = shape.reduce((a, b) => a * b, 1);
  if (array.length !== expected) throw new Error('PC3D_EXPORT_FAILED');
  const shapeStr = shape.length === 1 ? `(${shape[0]},)` : `(${shape.join(', ')})`;
  const dict = `{'descr': '${dtype}', 'fortran_order': False, 'shape': ${shapeStr}, }`;
  const hLen = Math.ceil((10 + dict.length + 1) / 64) * 64 - 10;
  const header = Buffer.allocUnsafe(10 + hLen);
  NPY_MAGIC.copy(header, 0);
  header[6] = 1;
  header[7] = 0;
  header.writeUInt16LE(hLen, 8);
  header.write(dict + ' '.repeat(hLen - dict.length - 1) + '\n', 10, 'latin1');

  await mkdir(path.dirname(filePath), { recursive: true });
  const fh = await open(filePath, 'w');
  try {
    await writeAll(fh, header, header.length);
    if (array.byteLength > 0) {
      if (IS_LE || dtype === '|u1') {
        const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
        await writeAll(fh, bytes, bytes.byteLength);
      } else {
        const tmp = Buffer.allocUnsafe(array.byteLength);
        const dv = new DataView(tmp.buffer, tmp.byteOffset, tmp.byteLength);
        if (dtype === '<f4') {
          for (let i = 0; i < array.length; i++) dv.setFloat32(i * 4, array[i], true);
        } else {
          for (let i = 0; i < array.length; i++) dv.setInt32(i * 4, array[i], true);
        }
        await writeAll(fh, tmp, tmp.byteLength);
      }
    }
  } finally {
    await fh.close();
  }
}

/** Normalizes angle into [-PI, PI]. @param {number} a */
function wrapPi(a) {
  let v = (((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  if (v < -Math.PI) v += 2 * Math.PI;
  if (Object.is(v, -0)) v = 0;
  return v;
}

/** @param {string} name */
const safeToken = (name) => name.trim().replace(/\s+/g, '_');

/**
 * Parses a KITTI calibration text file containing `P2`, `R0_rect`, and `Tr_velo_to_cam`.
 * Returns `null` if any required matrix is missing or malformed.
 * @param {string} text
 * @returns {{ P2: number[], R0: number[], Tr: number[] } | null}
 */
export function parseKittiCalib(text) {
  /** @type {Record<string, number[]>} */
  const map = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim();
    const rest = line.slice(colon + 1).trim();
    if (!rest) continue;
    const vals = rest.split(/\s+/).map(Number);
    if (vals.every(Number.isFinite)) map[key] = vals;
  }
  const P2 = map.P2;
  const R0 = map.R0_rect;
  const Tr = map.Tr_velo_to_cam;
  if (!P2 || P2.length !== 12 || !R0 || R0.length !== 9 || !Tr || Tr.length !== 12) return null;
  return { P2, R0, Tr };
}

/**
 * Transforms a LiDAR point `[x, y, z]` into rectified KITTI camera coordinates `R0 * (Tr * [x,y,z,1])`.
 * @param {number[]} R0 @param {number[]} Tr @param {number} x @param {number} y @param {number} z
 * @returns {[number, number, number]}
 */
function lidarToRect(R0, Tr, x, y, z) {
  const cx = Tr[0] * x + Tr[1] * y + Tr[2] * z + Tr[3];
  const cy = Tr[4] * x + Tr[5] * y + Tr[6] * z + Tr[7];
  const cz = Tr[8] * x + Tr[9] * y + Tr[10] * z + Tr[11];
  return [
    R0[0] * cx + R0[1] * cy + R0[2] * cz,
    R0[3] * cx + R0[4] * cy + R0[5] * cz,
    R0[6] * cx + R0[7] * cy + R0[8] * cz,
  ];
}

/**
 * Converts one LiDAR cuboid into a KITTI `label_2` entry.
 * @param {import('./pc3d.js').Pc3dCuboid} cuboid
 * @param {{ P2: number[], R0: number[], Tr: number[] }} calib
 * @param {{ width: number, height: number } | null} imgSize
 */
export function cuboidToKitti(cuboid, calib, imgSize) {
  const [x, y, z] = cuboid.center;
  const [dx, dy, dz] = cuboid.size;
  const yaw = cuboid.yaw;
  const { P2, R0, Tr } = calib;

  // Bottom center in LiDAR -> rectified camera
  const loc = lidarToRect(R0, Tr, x, y, z - dz * 0.5);
  const h = dz;
  const w = dy;
  const l = dx;

  // Heading unit vector dc = R0 * R_tr * (cos yaw, sin yaw, 0)
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const rx = Tr[0] * cosY + Tr[1] * sinY;
  const ry0 = Tr[4] * cosY + Tr[5] * sinY;
  const rz = Tr[8] * cosY + Tr[9] * sinY;
  const dcx = R0[0] * rx + R0[1] * ry0 + R0[2] * rz;
  const dcz = R0[6] * rx + R0[7] * ry0 + R0[8] * rz;

  const rotY = wrapPi(Math.atan2(-dcz, dcx));
  const alpha = wrapPi(rotY - Math.atan2(loc[0], loc[2]));

  // Project 8 LiDAR corners through R0 * Tr and P2 for 2D bounding box.
  const hx = dx * 0.5, hy = dy * 0.5, hz = dz * 0.5;
  let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
  let projected = 0;
  for (const sx of [-hx, hx]) {
    for (const sy of [-hy, hy]) {
      const lx = x + sx * cosY - sy * sinY;
      const ly = y + sx * sinY + sy * cosY;
      for (const sz of [-hz, hz]) {
        const [pcx, pcy, pcz] = lidarToRect(R0, Tr, lx, ly, z + sz);
        const pw = P2[8] * pcx + P2[9] * pcy + P2[10] * pcz + P2[11];
        if (pw <= 1e-6) continue;
        const pu = (P2[0] * pcx + P2[1] * pcy + P2[2] * pcz + P2[3]) / pw;
        const pv = (P2[4] * pcx + P2[5] * pcy + P2[6] * pcz + P2[7]) / pw;
        if (pu < minU) minU = pu;
        if (pu > maxU) maxU = pu;
        if (pv < minV) minV = pv;
        if (pv > maxV) maxV = pv;
        projected++;
      }
    }
  }

  let x1 = 0, y1 = 0, x2 = 0, y2 = 0;
  if (projected > 0) {
    x1 = minU; y1 = minV; x2 = maxU; y2 = maxV;
    if (imgSize) {
      x1 = Math.max(0, Math.min(imgSize.width, x1));
      x2 = Math.max(0, Math.min(imgSize.width, x2));
      y1 = Math.max(0, Math.min(imgSize.height, y1));
      y2 = Math.max(0, Math.min(imgSize.height, y2));
    }
  }

  return {
    type: safeToken(cuboid.label),
    alpha,
    bbox2d: [x1, y1, x2, y2],
    dims: [h, w, l],
    loc,
    ry: rotY,
  };
}

/** Filters a Cloud to finite x/y/z rows only (reuses cloud when all rows are finite).
 * @param {import('./pointcloud.js').Cloud} cloud @returns {import('./pointcloud.js').Cloud} */
function finiteOnlyCloud(cloud) {
  if (cloud.nonFinite === 0) return cloud;
  const xd = cloud.fields[0].data;
  const yd = cloud.fields[1].data;
  const zd = cloud.fields[2].data;
  const n = cloud.count;
  let kept = 0;
  for (let i = 0; i < n; i++) if (Number.isFinite(xd[i]) && Number.isFinite(yd[i]) && Number.isFinite(zd[i])) kept++;
  const fields = cloud.fields.map((f) => {
    /** @type {any} */
    const Ctor = f.data.constructor;
    const dst = new Ctor(kept);
    const src = f.data;
    for (let i = 0, w = 0; i < n; i++) {
      if (Number.isFinite(xd[i]) && Number.isFinite(yd[i]) && Number.isFinite(zd[i])) dst[w++] = src[i];
    }
    return { ...f, data: dst };
  });
  return { ...cloud, count: kept, fields, nonFinite: 0 };
}

/** Finds `<folder>/image_2/<srcBase>.png|jpg` size via header-only `imageSize`.
 * @param {string} folder @param {string} srcBase */
async function findKittiImageSize(folder, srcBase) {
  const imgDir = path.join(folder, 'image_2');
  for (const ext of ['.png', '.jpg', '.jpeg']) {
    const candidate = path.join(imgDir, `${srcBase}${ext}`);
    try {
      const st = await stat(candidate);
      if (st.isFile()) return await imageSize(candidate);
    } catch {}
  }
  return null;
}

/**
 * Writes a labeled binary LE PLY for a point cloud (all rows; double when any |coord| > 1e5).
 * @param {string} outFile
 * @param {import('./pointcloud.js').Cloud} cloud
 * @param {Uint32Array | null} labels
 * @param {Map<number, [number, number, number]>} colorById
 * @param {AbortSignal | undefined} signal
 */
async function writePlyLabels(outFile, cloud, labels, colorById, signal) {
  const n = cloud.count;
  const xd = cloud.fields[0].data;
  const yd = cloud.fields[1].data;
  const zd = cloud.fields[2].data;

  let useDouble = false;
  for (let i = 0; i < n; i++) {
    const x = xd[i], y = yd[i], z = zd[i];
    if (
      (Number.isFinite(x) && Math.abs(x) > 1e5) ||
      (Number.isFinite(y) && Math.abs(y) > 1e5) ||
      (Number.isFinite(z) && Math.abs(z) > 1e5)
    ) {
      useDouble = true;
      break;
    }
  }

  const coordType = useDouble ? 'double' : 'float';
  const coordSize = useDouble ? 8 : 4;
  const recBytes = coordSize * 3 + 3 + 2 + 2; // x y z + r g b + label(u16) + instance(u16)
  const header = Buffer.from(
    [
      'ply',
      'format binary_little_endian 1.0',
      `element vertex ${n}`,
      `property ${coordType} x`,
      `property ${coordType} y`,
      `property ${coordType} z`,
      'property uchar red',
      'property uchar green',
      'property uchar blue',
      'property ushort label',
      'property ushort instance',
      'end_header',
    ].join('\n') + '\n',
    'latin1',
  );

  await mkdir(path.dirname(outFile), { recursive: true });
  const fh = await open(outFile, 'w');
  try {
    await writeAll(fh, header, header.length);
    const perChunk = Math.max(1, Math.floor(CHUNK_BYTES / recBytes));
    const buf = Buffer.allocUnsafe(Math.min(n, perChunk) * recBytes);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let start = 0; start < n; start += perChunk) {
      checkAbort(signal);
      const batch = Math.min(perChunk, n - start);
      for (let r = 0; r < batch; r++) {
        const i = start + r;
        let off = r * recBytes;
        if (useDouble) {
          dv.setFloat64(off, xd[i], true); off += 8;
          dv.setFloat64(off, yd[i], true); off += 8;
          dv.setFloat64(off, zd[i], true); off += 8;
        } else {
          dv.setFloat32(off, xd[i], true); off += 4;
          dv.setFloat32(off, yd[i], true); off += 4;
          dv.setFloat32(off, zd[i], true); off += 4;
        }
        const v = labels ? labels[i] : 0;
        const classId = v & 0xffff;
        const instId = v >>> 16;
        const rgb = colorById.get(classId) ?? UNLABELED_RGB;
        buf[off++] = rgb[0];
        buf[off++] = rgb[1];
        buf[off++] = rgb[2];
        dv.setUint16(off, classId, true); off += 2;
        dv.setUint16(off, instId, true);
      }
      await writeAll(fh, buf, batch * recBytes);
    }
  } finally {
    await fh.close();
  }
}

/**
 * Writes a face-labeled binary LE PLY for a mesh (source vertices & source polygons).
 * @param {string} outFile
 * @param {import('./mesh.js').MeshData} mesh
 * @param {Uint32Array | null} labels
 * @param {AbortSignal | undefined} signal
 */
async function writeMeshPly(outFile, mesh, labels, signal) {
  const { vertexCount, faceCount, origin, positions, colors, faceStart, faceVerts } = mesh;
  const [ox, oy, oz] = origin;

  let useDouble = Math.abs(ox) > 1e5 || Math.abs(oy) > 1e5 || Math.abs(oz) > 1e5;
  if (!useDouble) {
    for (let i = 0; i < vertexCount * 3; i += 3) {
      if (
        Math.abs(ox + positions[i]) > 1e5 ||
        Math.abs(oy + positions[i + 1]) > 1e5 ||
        Math.abs(oz + positions[i + 2]) > 1e5
      ) {
        useDouble = true;
        break;
      }
    }
  }

  let maxFaceLen = 0;
  for (let f = 0; f < faceCount; f++) {
    const k = faceStart[f + 1] - faceStart[f];
    if (k > maxFaceLen) maxFaceLen = k;
  }
  const countType = maxFaceLen > 255 ? 'uint' : 'uchar';
  const countSize = maxFaceLen > 255 ? 4 : 1;

  const coordType = useDouble ? 'double' : 'float';
  const coordSize = useDouble ? 8 : 4;
  const vRecBytes = coordSize * 3 + (colors ? 3 : 0);

  const headerLines = [
    'ply',
    'format binary_little_endian 1.0',
    `element vertex ${vertexCount}`,
    `property ${coordType} x`,
    `property ${coordType} y`,
    `property ${coordType} z`,
    ...(colors ? ['property uchar red', 'property uchar green', 'property uchar blue'] : []),
    `element face ${faceCount}`,
    `property list ${countType} int vertex_indices`,
    'property ushort label',
    'property ushort instance',
    'end_header',
  ];
  const header = Buffer.from(headerLines.join('\n') + '\n', 'latin1');

  await mkdir(path.dirname(outFile), { recursive: true });
  const fh = await open(outFile, 'w');
  try {
    await writeAll(fh, header, header.length);

    // Vertices
    const vPerChunk = Math.max(1, Math.floor(CHUNK_BYTES / vRecBytes));
    const vBuf = Buffer.allocUnsafe(Math.min(vertexCount, vPerChunk) * vRecBytes);
    const vDv = new DataView(vBuf.buffer, vBuf.byteOffset, vBuf.byteLength);
    for (let start = 0; start < vertexCount; start += vPerChunk) {
      checkAbort(signal);
      const batch = Math.min(vPerChunk, vertexCount - start);
      for (let r = 0; r < batch; r++) {
        const j = (start + r) * 3;
        let off = r * vRecBytes;
        const x = ox + positions[j];
        const y = oy + positions[j + 1];
        const z = oz + positions[j + 2];
        if (useDouble) {
          vDv.setFloat64(off, x, true); off += 8;
          vDv.setFloat64(off, y, true); off += 8;
          vDv.setFloat64(off, z, true); off += 8;
        } else {
          vDv.setFloat32(off, x, true); off += 4;
          vDv.setFloat32(off, y, true); off += 4;
          vDv.setFloat32(off, z, true); off += 4;
        }
        if (colors) {
          vBuf[off++] = colors[j];
          vBuf[off++] = colors[j + 1];
          vBuf[off++] = colors[j + 2];
        }
      }
      await writeAll(fh, vBuf, batch * vRecBytes);
    }

    // Faces (variable length per face; flush buffer in chunks)
    const fBufCap = Math.max(CHUNK_BYTES, countSize + maxFaceLen * 4 + 4);
    const fBuf = Buffer.allocUnsafe(fBufCap);
    const fDv = new DataView(fBuf.buffer, fBuf.byteOffset, fBuf.byteLength);
    let pos = 0;
    for (let f = 0; f < faceCount; f++) {
      const s = faceStart[f];
      const e = faceStart[f + 1];
      const k = e - s;
      const need = countSize + k * 4 + 4;
      if (pos + need > fBufCap) {
        checkAbort(signal);
        await writeAll(fh, fBuf, pos);
        pos = 0;
      }
      if (countSize === 1) {
        fBuf[pos++] = k;
      } else {
        fDv.setUint32(pos, k, true);
        pos += 4;
      }
      for (let p = s; p < e; p++) {
        fDv.setInt32(pos, faceVerts[p], true);
        pos += 4;
      }
      const val = labels ? labels[f] : 0;
      fDv.setUint16(pos, val & 0xffff, true); pos += 2;
      fDv.setUint16(pos, val >>> 16, true); pos += 2;
    }
    if (pos > 0) await writeAll(fh, fBuf, pos);
  } finally {
    await fh.close();
  }
}

/**
 * Writes `<base>.obj` + `<base>.mtl`, grouping valid polygons per class (`g`/`usemtl`).
 * Skips faces with `< 3` vertices and returns their count.
 * @param {string} outDir
 * @param {string} base
 * @param {import('./mesh.js').MeshData} mesh
 * @param {Uint32Array | null} labels
 * @param {readonly import('./pc3d.js').Pc3dClass[]} classes
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<number>} skipped degenerate faces count
 */
async function writeMeshObj(outDir, base, mesh, labels, classes, signal) {
  await mkdir(outDir, { recursive: true });
  const mtlName = `${base}.mtl`;
  const objFile = path.join(outDir, `${base}.obj`);
  const mtlFile = path.join(outDir, mtlName);

  // Build unique material names per class + unlabeled
  /** @type {Map<number, { name: string, rgb: [number, number, number] }>} */
  const matById = new Map();
  const usedMatNames = new Set(['unlabeled']);
  for (const c of classes) {
    let matName = safeToken(c.name) || `class_${c.id}`;
    if (usedMatNames.has(matName)) matName = `${matName}_${c.id}`;
    usedMatNames.add(matName);
    matById.set(c.id, { name: matName, rgb: parseHexColor(c.color) });
  }

  // Write .mtl
  const mtlLines = [
    'newmtl unlabeled',
    `Kd ${(UNLABELED_RGB[0] / 255).toFixed(4)} ${(UNLABELED_RGB[1] / 255).toFixed(4)} ${(UNLABELED_RGB[2] / 255).toFixed(4)}`,
  ];
  for (const { name, rgb } of matById.values()) {
    mtlLines.push(
      '',
      `newmtl ${name}`,
      `Kd ${(rgb[0] / 255).toFixed(4)} ${(rgb[1] / 255).toFixed(4)} ${(rgb[2] / 255).toFixed(4)}`,
    );
  }
  await writeFile(mtlFile, `${mtlLines.join('\n')}\n`, 'utf8');

  // Group faces by material name (preserving class order, unlabeled first/last as encountered)
  /** @type {Map<string, number[]>} */
  const groups = new Map();
  let degenerate = 0;
  const { vertexCount, faceCount, origin, positions, faceStart, faceVerts } = mesh;
  const [ox, oy, oz] = origin;

  for (let f = 0; f < faceCount; f++) {
    const k = faceStart[f + 1] - faceStart[f];
    if (k < 3) {
      degenerate++;
      continue;
    }
    const classId = labels ? labels[f] & 0xffff : 0;
    const matName = matById.get(classId)?.name ?? 'unlabeled';
    let list = groups.get(matName);
    if (!list) {
      list = [];
      groups.set(matName, list);
    }
    list.push(f);
  }

  // Stream .obj in chunks so large meshes don't exceed V8 string limit
  const fh = await open(objFile, 'w');
  try {
    /** @type {string[]} */
    let chunk = [`mtllib ${mtlName}\n`];
    let chunkLen = chunk[0].length;
    const flush = async () => {
      if (chunk.length === 0) return;
      checkAbort(signal);
      const buf = Buffer.from(chunk.join(''), 'utf8');
      await writeAll(fh, buf, buf.length);
      chunk = [];
      chunkLen = 0;
    };
    /** @param {string} line */
    const pushLine = async (line) => {
      chunk.push(line);
      chunkLen += line.length;
      if (chunkLen >= 1024 * 1024) await flush();
    };

    for (let i = 0; i < vertexCount; i++) {
      const j = i * 3;
      const x = ox + positions[j];
      const y = oy + positions[j + 1];
      const z = oz + positions[j + 2];
      await pushLine(`v ${x} ${y} ${z}\n`);
    }

    for (const [matName, faceList] of groups) {
      await pushLine(`g ${matName}\nusemtl ${matName}\n`);
      for (const f of faceList) {
        const s = faceStart[f];
        const e = faceStart[f + 1];
        let line = 'f';
        for (let p = s; p < e; p++) line += ` ${faceVerts[p] + 1}`;
        line += '\n';
        await pushLine(line);
      }
    }
    await flush();
  } finally {
    await fh.close();
  }

  return degenerate;
}

/**
 * Exports point clouds and/or meshes in the requested formats into a new `pc3d-labels` (`-2`, `-3` ...) folder.
 * @param {readonly Pc3dExportItem[]} items
 * @param {string} parentDir
 * @param {{
 *   formats?: readonly Pc3dExportFormat[],
 *   classes?: readonly import('./pc3d.js').Pc3dClass[],
 *   signal?: AbortSignal,
 *   onProgress?: (done: number, total: number) => void,
 * }} [options]
 * @returns {Promise<{ outDir: string, written: Record<string, number>, skipped: Record<string, number> }>}
 */
export async function exportPc3d(items, parentDir, { formats, classes = [], signal, onProgress } = {}) {
  checkAbort(signal);
  const formatList = formats && formats.length > 0 ? [...new Set(formats)] : [...PC3D_EXPORT_FORMATS];
  for (const f of formatList) {
    if (!/** @type {readonly string[]} */ (PC3D_EXPORT_FORMATS).includes(f)) {
      throw new Error('PC3D_BAD_REQUEST');
    }
  }
  const wanted = new Set(formatList);

  const outDir = await createUniqueDir(path.join(parentDir, 'pc3d-labels'));
  /** @type {Record<string, number>} */
  const written = Object.fromEntries(formatList.map((f) => [f, 0]));
  /** @type {Record<string, number>} */
  const skipped = { noCalib: 0, nonFiniteRows: 0, degenerateFaces: 0, pendingCuboids: 0 };

  const classColorMap = new Map(classes.map((c) => [c.id, parseHexColor(c.color)]));
  const classDenseIndex = new Map(classes.map((c, idx) => [c.id, idx]));

  try {
    // Assign unique case-insensitive base names (`outputBase`, duplicates get `_2`, `_3`, ...).
    const usedBases = new Set();
    const planned = items.map((item) => {
      const srcBase = outputBase(item.file);
      let base = srcBase || 'item';
      if (usedBases.has(base.toLowerCase())) {
        let k = 2;
        while (usedBases.has(`${base}_${k}`.toLowerCase())) k++;
        base = `${base}_${k}`;
      }
      usedBases.add(base.toLowerCase());
      const ext = path.extname(item.file).toLowerCase();
      const kind = item.kind ?? (item.mesh || ext === '.obj' || ext === '.stl' ? 'mesh' : 'cloud');
      return { item, srcBase, base, kind };
    });

    const wantAnyCloud = formatList.some((f) => CLOUD_FORMATS.has(f));
    const wantAnyMesh = formatList.some((f) => MESH_FORMATS.has(f));

    /** @type {string[]} */
    const openpcdetBases = [];
    /** @type {Record<string, unknown>[]} */
    const nuscenesAnnotations = [];
    /** @type {Set<string>} */
    const nuscenesCategories = new Set(classes.map((c) => c.name));
    let anySemanticKitti = false;
    let anyPointcept = false;
    let anyNuscenes = false;

    const total = Math.max(1, planned.length);
    let done = 0;

    for (const { item, srcBase, base, kind } of planned) {
      checkAbort(signal);

      if (kind === 'cloud' && wantAnyCloud) {
        const binCols = item.binColumns ?? (/\.pcd\.bin$/i.test(item.file) ? 5 : 4);
        const cloud = item.cloud ?? (await readPointCloud(item.file, { binColumns: binCols, keepNonFinite: true, signal }));
        let cuboids = item.cuboids;
        let labels = item.labels;
        if (cuboids === undefined && labels === undefined) {
          const read = await readPc3dLabels(item.file, cloud.count);
          cuboids = read.cuboids;
          labels = read.labels;
        }
        const rawCuboids = cuboids ?? [];
        const acceptedCuboids = [];
        for (const c of rawCuboids) {
          if (c.review === 'pending') skipped.pendingCuboids++;
          else acceptedCuboids.push(c);
        }
        const finiteCloud =
          wanted.has('openpcdet') || wanted.has('kitti') ? finiteOnlyCloud(cloud) : null;

        // 1. OpenPCDet
        if (wanted.has('openpcdet')) {
          const root = path.join(outDir, 'openpcdet');
          const lblPath = path.join(root, 'labels', `${base}.txt`);
          const ptsPath = path.join(root, 'points', `${base}.npy`);
          await mkdir(path.dirname(lblPath), { recursive: true });
          await mkdir(path.dirname(ptsPath), { recursive: true });
          const lines = acceptedCuboids.map((c) => {
            const [cx, cy, cz] = c.center;
            const [dx, dy, dz] = c.size;
            return `${cx.toFixed(6)} ${cy.toFixed(6)} ${cz.toFixed(6)} ${dx.toFixed(6)} ${dy.toFixed(6)} ${dz.toFixed(6)} ${c.yaw.toFixed(6)} ${safeToken(c.label)}`;
          });
          await writeFile(lblPath, lines.length ? `${lines.join('\n')}\n` : '', 'utf8');
          await writePointCloud(/** @type {import('./pointcloud.js').Cloud} */ (finiteCloud), ptsPath, 'npy', { signal });
          openpcdetBases.push(base);
          written.openpcdet++;
        }

        // 2. KITTI label_2
        if (wanted.has('kitti')) {
          const folder = path.dirname(item.file);
          const calibSrc = path.join(folder, 'calib', `${srcBase}.txt`);
          let calibText = null;
          try {
            calibText = await readFile(calibSrc, 'utf8');
          } catch {}
          const calib = calibText ? parseKittiCalib(calibText) : null;
          if (!calib) {
            skipped.noCalib++;
          } else {
            const imgSize = await findKittiImageSize(folder, srcBase);
            const root = path.join(outDir, 'kitti');
            const lblPath = path.join(root, 'label_2', `${base}.txt`);
            const calDst = path.join(root, 'calib', `${base}.txt`);
            const velPath = path.join(root, 'velodyne', `${base}.bin`);
            await mkdir(path.dirname(lblPath), { recursive: true });
            await mkdir(path.dirname(calDst), { recursive: true });
            await mkdir(path.dirname(velPath), { recursive: true });

            const lines = acceptedCuboids.map((c) => {
              const k = cuboidToKitti(c, calib, imgSize);
              const [x1, y1, x2, y2] = k.bbox2d;
              const [h, w, l] = k.dims;
              const [lx, ly, lz] = k.loc;
              return `${k.type} 0.00 0 ${k.alpha.toFixed(4)} ${x1.toFixed(4)} ${y1.toFixed(4)} ${x2.toFixed(4)} ${y2.toFixed(4)} ${h.toFixed(4)} ${w.toFixed(4)} ${l.toFixed(4)} ${lx.toFixed(4)} ${ly.toFixed(4)} ${lz.toFixed(4)} ${k.ry.toFixed(4)}`;
            });
            await writeFile(lblPath, lines.length ? `${lines.join('\n')}\n` : '', 'utf8');
            await copyFile(calibSrc, calDst);
            await writePointCloud(/** @type {import('./pointcloud.js').Cloud} */ (finiteCloud), velPath, 'bin', { signal });
            written.kitti++;
          }
        }

        // 3. nuScenes-style JSON
        if (wanted.has('nuscenes')) {
          anyNuscenes = true;
          for (const c of acceptedCuboids) {
            const [dx, dy, dz] = c.size;
            nuscenesCategories.add(c.label);
            nuscenesAnnotations.push({
              token: `${base}_${c.id}`,
              sample_token: base,
              instance_token: String(c.id),
              translation: [c.center[0], c.center[1], c.center[2]],
              size: [dy, dx, dz],
              rotation: [Math.cos(c.yaw * 0.5), 0, 0, Math.sin(c.yaw * 0.5)],
              category_name: c.label,
              frame: 'sensor',
            });
          }
          written.nuscenes++;
        }

        // 4. SemanticKITTI
        if (wanted.has('semantickitti')) {
          anySemanticKitti = true;
          const root = path.join(outDir, 'semantickitti');
          const velPath = path.join(root, 'sequences', '00', 'velodyne', `${base}.bin`);
          const lblPath = path.join(root, 'sequences', '00', 'labels', `${base}.label`);
          await mkdir(path.dirname(velPath), { recursive: true });
          await mkdir(path.dirname(lblPath), { recursive: true });
          await writePointCloud(cloud, velPath, 'bin', { signal });
          const u32 = labels ?? new Uint32Array(cloud.count);
          const buf = Buffer.allocUnsafe(cloud.count * 4);
          if (IS_LE) {
            Buffer.from(u32.buffer, u32.byteOffset, u32.byteLength).copy(buf);
          } else {
            for (let i = 0; i < cloud.count; i++) buf.writeUInt32LE(u32[i], i * 4);
          }
          await writeFile(lblPath, buf);
          written.semantickitti++;
        }

        // 5. Pointcept (finite rows only)
        if (wanted.has('pointcept')) {
          anyPointcept = true;
          const frameDir = path.join(outDir, 'pointcept', base);
          await mkdir(frameDir, { recursive: true });

          const n = cloud.count;
          const xd = cloud.fields[0].data;
          const yd = cloud.fields[1].data;
          const zd = cloud.fields[2].data;
          const fi = cloud.fields.find((f) => f.name === 'intensity');
          const fr = cloud.fields.find((f) => f.name === 'red' && f.type === 'uint8');
          const fg = cloud.fields.find((f) => f.name === 'green' && f.type === 'uint8');
          const fb = cloud.fields.find((f) => f.name === 'blue' && f.type === 'uint8');
          const hasRgb = Boolean(fr && fg && fb);

          let m = 0;
          for (let i = 0; i < n; i++) {
            if (Number.isFinite(xd[i]) && Number.isFinite(yd[i]) && Number.isFinite(zd[i])) m++;
          }
          skipped.nonFiniteRows += n - m;

          const coord = new Float32Array(m * 3);
          const segment = new Int32Array(m);
          const instance = new Int32Array(m);
          const strength = fi ? new Float32Array(m) : null;
          const color = hasRgb ? new Uint8Array(m * 3) : null;

          const idata = fi?.data;
          const rdata = fr?.data, gdata = fg?.data, bdata = fb?.data;
          for (let i = 0, w = 0; i < n; i++) {
            const x = xd[i], y = yd[i], z = zd[i];
            if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) continue;
            const j = w * 3;
            coord[j] = x;
            coord[j + 1] = y;
            coord[j + 2] = z;
            const v = labels ? labels[i] : 0;
            const classId = v & 0xffff;
            const instId = v >>> 16;
            const dense = classDenseIndex.get(classId);
            segment[w] = dense !== undefined ? dense : -1;
            instance[w] = instId > 0 ? instId : -1;
            if (strength && idata) strength[w] = idata[i];
            if (color && rdata && gdata && bdata) {
              color[j] = rdata[i];
              color[j + 1] = gdata[i];
              color[j + 2] = bdata[i];
            }
            w++;
          }

          await writeNpy(path.join(frameDir, 'coord.npy'), coord, '<f4', [m, 3]);
          await writeNpy(path.join(frameDir, 'segment.npy'), segment, '<i4', [m]);
          await writeNpy(path.join(frameDir, 'instance.npy'), instance, '<i4', [m]);
          if (strength) await writeNpy(path.join(frameDir, 'strength.npy'), strength, '<f4', [m, 1]);
          if (color) await writeNpy(path.join(frameDir, 'color.npy'), color, '|u1', [m, 3]);
          written.pointcept++;
        }

        // 6. Labeled PLY
        if (wanted.has('ply-labels')) {
          const outFile = path.join(outDir, 'ply-labels', `${base}.ply`);
          await writePlyLabels(outFile, cloud, labels ?? null, classColorMap, signal);
          written['ply-labels']++;
        }
      } else if (kind === 'mesh' && wantAnyMesh) {
        const mesh = item.mesh ?? (await readMesh(item.file, { signal }));
        let labels = item.labels;
        if (labels === undefined) {
          const read = await readMeshLabels(item.file, mesh.faceCount);
          labels = read.labels;
        }

        // 7. Face-labeled PLY
        if (wanted.has('mesh-ply')) {
          const outFile = path.join(outDir, 'mesh-ply', `${base}.ply`);
          await writeMeshPly(outFile, mesh, labels ?? null, signal);
          written['mesh-ply']++;
        }

        // 8. OBJ + MTL grouped by class
        if (wanted.has('mesh-obj')) {
          const deg = await writeMeshObj(path.join(outDir, 'mesh-obj'), base, mesh, labels ?? null, classes, signal);
          skipped.degenerateFaces += deg;
          written['mesh-obj']++;
        }

        // 9. Mesh NumPy face arrays
        if (wanted.has('mesh-npy')) {
          const root = path.join(outDir, 'mesh-npy');
          const fCount = mesh.faceCount;
          const faceLabels = new Int32Array(fCount);
          const faceInstances = new Int32Array(fCount);
          if (labels) {
            for (let f = 0; f < fCount; f++) {
              faceLabels[f] = labels[f] & 0xffff;
              faceInstances[f] = labels[f] >>> 16;
            }
          }
          await writeNpy(path.join(root, `${base}_face_labels.npy`), faceLabels, '<i4', [fCount]);
          await writeNpy(path.join(root, `${base}_face_instances.npy`), faceInstances, '<i4', [fCount]);
          written['mesh-npy']++;
        }
      }

      done++;
      onProgress?.(done, total);
    }

    // Dataset-level metadata files
    if (wanted.has('openpcdet') && openpcdetBases.length > 0) {
      const imgSetPath = path.join(outDir, 'openpcdet', 'ImageSets', 'all.txt');
      await mkdir(path.dirname(imgSetPath), { recursive: true });
      await writeFile(imgSetPath, `${openpcdetBases.join('\n')}\n`, 'utf8');
    }

    if (wanted.has('nuscenes') && anyNuscenes) {
      const root = path.join(outDir, 'nuscenes');
      await mkdir(root, { recursive: true });
      await writeFile(
        path.join(root, 'sample_annotation.json'),
        `${JSON.stringify(nuscenesAnnotations, null, 2)}\n`,
        'utf8',
      );
      const cats = [...nuscenesCategories].map((name) => ({ token: name, name, description: '' }));
      await writeFile(path.join(root, 'category.json'), `${JSON.stringify(cats, null, 2)}\n`, 'utf8');
    }

    if (wanted.has('semantickitti') && anySemanticKitti) {
      const root = path.join(outDir, 'semantickitti');
      await mkdir(root, { recursive: true });
      /** @type {Record<string, string>} */
      const labelMap = { '0': 'unlabeled' };
      for (const c of classes) labelMap[String(c.id)] = c.name;
      await writeFile(path.join(root, 'label_map.json'), `${JSON.stringify(labelMap, null, 2)}\n`, 'utf8');
    }

    if (wanted.has('pointcept') && anyPointcept) {
      const root = path.join(outDir, 'pointcept');
      await mkdir(root, { recursive: true });
      const classMeta = classes.map((c, index) => ({ index, id: c.id, name: c.name, color: c.color }));
      await writeFile(path.join(root, 'classes.json'), `${JSON.stringify(classMeta, null, 2)}\n`, 'utf8');
    }

    return { outDir, written, skipped };
  } catch (err) {
    await rm(outDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}
