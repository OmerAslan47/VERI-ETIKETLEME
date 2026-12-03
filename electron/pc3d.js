// 3D labeling core (Electron-free, Node-tested): folder listing, class schema (pc3d-classes.json),
// GPU buffer packing (origin-subtracted Float32Array), and cloud sidecar read/validate/write
// (<cloud full name>.pc3d.json + <cloud full name>.label).
import { link, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const CLOUD_EXTENSIONS = /** @type {const} */ (['.bin', '.npy', '.pcd', '.ply']);
export const MESH_EXTENSIONS = /** @type {const} */ (['.ply', '.obj', '.stl']);
export const PC3D_FORMAT = 'veri-etiketleme-pc3d';
export const PC3D_VERSION = 1;
export const CLASSES_FORMAT = 'veri-etiketleme-pc3d-classes';
export const CLASSES_VERSION = 1;
export const CLASSES_FILENAME = 'pc3d-classes.json';

export const LIMITS = {
  MAX_FILES: 100_000,
  MAX_CLASSES: 255,
  MAX_CLASSES_BYTES: 1024 * 1024,
  MAX_CLASS_NAME: 64,
  MAX_CUBOIDS: 10_000,
  MAX_CUBOID_SIZE: 1000,
  MAX_INSTANCES: 65_535,
  MAX_EDITOR_POINTS: 20_000_000,
};

const CLOUD_EXT_SET = new Set(/** @type {readonly string[]} */ (CLOUD_EXTENSIONS));
const MESH_EXT_SET = new Set(/** @type {readonly string[]} */ (MESH_EXTENSIONS));
const SIDECAR_SUFFIXES = ['.pc3d.json', '.label', '.mesh.json', '.facelabel'];
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const IS_LE = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** @type {readonly Pc3dClass[]} */
export const DEFAULT_CLASSES_TEMPLATE = [
  { id: 1, name: 'car', color: '#e6194b' },
  { id: 2, name: 'truck', color: '#f58231' },
  { id: 3, name: 'bus', color: '#ffe119' },
  { id: 4, name: 'pedestrian', color: '#3cb44b' },
  { id: 5, name: 'cyclist', color: '#42d4f4' },
  { id: 6, name: 'road', color: '#4363d8' },
  { id: 7, name: 'sidewalk', color: '#911eb4' },
  { id: 8, name: 'building', color: '#f032e6' },
  { id: 9, name: 'vegetation', color: '#bfef45' },
  { id: 10, name: 'pole', color: '#fabed4' },
  { id: 11, name: 'ground', color: '#9a6324' },
  { id: 12, name: 'other', color: '#808080' },
];

/** @typedef {{ id: number, name: string, color: string }} Pc3dClass */
/** @typedef {{ id: number, classId: number }} Pc3dInstance */
/** @typedef {[number, number, number]} Vec3 */
/** @typedef {{
 *   id: number,
 *   label: string,
 *   center: Vec3,
 *   size: Vec3,
 *   yaw: number,
 *   score?: number,
 *   source?: 'manual' | 'auto',
 *   review?: 'accepted' | 'pending',
 *   [key: string]: unknown,
 * }} Pc3dCuboid */
/** @typedef {{
 *   rows: number,
 *   origin: Vec3,
 *   bounds: { min: Vec3, max: Vec3 },
 *   positions: Float32Array,
 *   hidden: Uint8Array | null,
 *   intensity: Float32Array | null,
 *   rgb: Uint8Array | null,
 *   fields: string[],
 * }} PackedCloud */
/** @typedef {{
 *   cuboids: Pc3dCuboid[],
 *   instances: Pc3dInstance[],
 *   labels: Uint32Array | null,
 *   rows?: number,
 * }} Pc3dEdit */
/** @typedef {{ name: string, size: number, labeled: boolean }} Pc3dFolderEntry */

/** @param {unknown} v @returns {v is Record<string, unknown>} */
export const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v @returns {v is number} */
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
/** @param {{ mtimeMs: number, size: number }} st */
export const makeStamp = (st) => `${st.mtimeMs}:${st.size}`;

/** @param {string} file */
export const pc3dJsonPath = (file) => `${file}.pc3d.json`;
/** @param {string} file */
export const pc3dLabelPath = (file) => `${file}.label`;
/** @param {string} dir */
export const classesPath = (dir) => path.join(dir, CLASSES_FILENAME);

/** Normalizes an angle in radians into (-PI, PI]. @param {number} yaw */
export function normalizeYaw(yaw) {
  let a = (((yaw + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  if (a <= -Math.PI) a += 2 * Math.PI;
  if (Object.is(a, -0)) a = 0;
  return a;
}

/** Parses `#rrggbb` into `[r, g, b]`. @param {string} hex @returns {[number, number, number]} */
export function parseHexColor(hex) {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

/** Natural filename comparison (numeric, locale-independent fallback). @param {string} a @param {string} b */
export function compareNames(a, b) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) || a.localeCompare(b);
}

/** @param {string} name */
function isSidecarName(name) {
  const lower = name.toLowerCase();
  if (lower === CLASSES_FILENAME) return true;
  return SIDECAR_SUFFIXES.some((s) => lower.endsWith(s));
}

/** Atomic write via temp file in same directory + rename. @param {string} file @param {string | Uint8Array} data @param {string} errCode */
export async function writeAtomic(file, data, errCode = 'LABEL_SAVE_FAILED') {
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    if (typeof data === 'string') await writeFile(tmp, data, 'utf8');
    else await writeFile(tmp, data);
    await rename(tmp, file);
    const st = await stat(file);
    return makeStamp(st);
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    throw new Error(errCode);
  }
}

/** Reads a little-endian uint32 binary label file of exact length `count * 4`.
 * @param {string} file @param {number} count @returns {Promise<Uint32Array>} */
export async function readLabelBinary(file, count) {
  let st;
  try {
    st = await stat(file);
  } catch {
    throw new Error('LABEL_INVALID');
  }
  if (!st.isFile() || st.size !== count * 4) throw new Error('LABEL_INVALID');
  let buf;
  try {
    buf = await readFile(file);
  } catch {
    throw new Error('LABEL_UNREADABLE');
  }
  if (buf.length !== count * 4) throw new Error('LABEL_INVALID');
  const ab = new ArrayBuffer(count * 4);
  if (IS_LE) {
    new Uint8Array(ab).set(buf);
    return new Uint32Array(ab);
  }
  const out = new Uint32Array(ab);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = 0; i < count; i++) out[i] = dv.getUint32(i * 4, true);
  return out;
}

/** Encodes a Uint32Array into little-endian bytes. @param {Uint32Array} labels @returns {Uint8Array} */
export function encodeLabelBinary(labels) {
  if (IS_LE) {
    return new Uint8Array(labels.buffer, labels.byteOffset, labels.byteLength);
  }
  const buf = new Uint8Array(labels.length * 4);
  const dv = new DataView(buf.buffer);
  for (let i = 0; i < labels.length; i++) dv.setUint32(i * 4, labels[i], true);
  return buf;
}

/** Returns true if any entry in `labels` is non-zero. @param {Uint32Array} labels */
export function hasNonZeroLabel(labels) {
  for (let i = 0; i < labels.length; i++) if (labels[i] !== 0) return true;
  return false;
}

/** Checks whether an existing binary label file on disk already has identical bytes.
 * @param {string} file @param {Uint8Array} bytes @returns {Promise<string | null>} */
export async function unchangedBinaryStamp(file, bytes) {
  try {
    const st = await stat(file);
    if (!st.isFile() || st.size !== bytes.byteLength) return null;
    const disk = await readFile(file);
    if (disk.length !== bytes.byteLength) return null;
    if (Buffer.compare(disk, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)) === 0) {
      return makeStamp(st);
    }
  } catch {}
  return null;
}

/** Extracts own enumerable keys not in `known`.
 * @param {Record<string, unknown>} obj @param {Set<string>} known @returns {Record<string, unknown>} */
export function extractExtra(obj, known) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of Object.keys(obj)) {
    if (!known.has(key) && !FORBIDDEN_KEYS.has(key)) out[key] = obj[key];
  }
  return out;
}

// ---------- Folder listing ----------

/**
 * Lists top-level point cloud or mesh files in `dir` in natural sort order, skipping our sidecars.
 * @param {string} dir
 * @param {'cloud' | 'mesh'} kind
 * @returns {Promise<{ files: Pc3dFolderEntry[], truncated: boolean }>}
 */
export async function listPc3dFolder(dir, kind) {
  if (kind !== 'cloud' && kind !== 'mesh') throw new Error('PC3D_BAD_REQUEST');
  const abs = path.resolve(dir);
  let entries;
  try {
    entries = await readdir(abs, { withFileTypes: true });
  } catch {
    throw new Error('PC3D_FOLDER_UNREADABLE');
  }

  const extSet = kind === 'cloud' ? CLOUD_EXT_SET : MESH_EXT_SET;
  const sidecarSuffix = kind === 'cloud' ? '.pc3d.json' : '.mesh.json';
  const ci = process.platform === 'win32';
  const existingFiles = new Set();
  /** @type {string[]} */
  const matched = [];

  for (const e of entries) {
    if (!e.isFile()) continue;
    existingFiles.add(ci ? e.name.toLowerCase() : e.name);
    if (isSidecarName(e.name)) continue;
    const ext = path.extname(e.name).toLowerCase();
    if (extSet.has(ext)) matched.push(e.name);
  }

  matched.sort(compareNames);
  const truncated = matched.length > LIMITS.MAX_FILES;
  const names = truncated ? matched.slice(0, LIMITS.MAX_FILES) : matched;

  /** @type {Pc3dFolderEntry[]} */
  const files = [];
  const BATCH = 64;
  for (let i = 0; i < names.length; i += BATCH) {
    const slice = names.slice(i, i + BATCH);
    const results = await Promise.all(
      slice.map(async (name) => {
        try {
          const st = await stat(path.join(abs, name));
          if (!st.isFile()) return null;
          const sc = `${name}${sidecarSuffix}`;
          return { name, size: st.size, labeled: existingFiles.has(ci ? sc.toLowerCase() : sc) };
        } catch {
          return null;
        }
      }),
    );
    for (const item of results) if (item) files.push(item);
  }

  return { files, truncated };
}

// ---------- Class schema (pc3d-classes.json) ----------

/**
 * Validates class list (or full `pc3d-classes.json` object).
 * 1..255 classes, unique integer ids 1..255, unique trimmed names 1..64 chars, `#rrggbb` colors.
 * @param {unknown} value
 * @returns {Pc3dClass[]}
 */
export function checkClasses(value) {
  let rawList;
  if (Array.isArray(value)) {
    rawList = value;
  } else if (
    isRecord(value) &&
    value.format === CLASSES_FORMAT &&
    value.version === CLASSES_VERSION &&
    Array.isArray(value.classes)
  ) {
    rawList = value.classes;
  } else {
    throw new Error('CLASSES_INVALID');
  }

  if (rawList.length < 1 || rawList.length > LIMITS.MAX_CLASSES) throw new Error('CLASSES_INVALID');

  const seenIds = new Set();
  const seenNames = new Set();
  /** @type {Pc3dClass[]} */
  const out = [];
  for (let i = 0; i < rawList.length; i++) {
    if (!(i in rawList)) throw new Error('CLASSES_INVALID');
    const item = rawList[i];
    if (!isRecord(item)) throw new Error('CLASSES_INVALID');
    const { id, name, color } = item;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > LIMITS.MAX_CLASSES) {
      throw new Error('CLASSES_INVALID');
    }
    if (seenIds.has(id)) throw new Error('CLASSES_INVALID');
    if (typeof name !== 'string') throw new Error('CLASSES_INVALID');
    const trimmed = name.trim();
    if (trimmed.length < 1 || trimmed.length > LIMITS.MAX_CLASS_NAME || seenNames.has(trimmed)) {
      throw new Error('CLASSES_INVALID');
    }
    if (typeof color !== 'string' || !COLOR_RE.test(color)) throw new Error('CLASSES_INVALID');
    seenIds.add(id);
    seenNames.add(trimmed);
    out.push({ id, name: trimmed, color: color.toLowerCase() });
  }
  return out;
}

/**
 * Reads `pc3d-classes.json` from `dir`. Missing -> `null`; malformed, wrong format, or > 1 MB -> `CLASSES_INVALID`.
 * @param {string} dir
 * @returns {Promise<Pc3dClass[] | null>}
 */
export async function readClasses(dir) {
  const file = classesPath(dir);
  let st;
  try {
    st = await stat(file);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return null;
    throw new Error('CLASSES_INVALID');
  }
  if (!st.isFile() || st.size > LIMITS.MAX_CLASSES_BYTES) throw new Error('CLASSES_INVALID');
  let data;
  try {
    const raw = await readFile(file, 'utf8');
    data = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('CLASSES_INVALID');
  }
  if (!isRecord(data) || data.format !== CLASSES_FORMAT || data.version !== CLASSES_VERSION || !Array.isArray(data.classes)) {
    throw new Error('CLASSES_INVALID');
  }
  return checkClasses(data.classes);
}

/**
 * Atomically writes `pc3d-classes.json` in `dir`.
 * @param {string} dir
 * @param {unknown} classes
 * @returns {Promise<Pc3dClass[]>}
 */
export async function writeClasses(dir, classes) {
  const checked = checkClasses(classes);
  const file = classesPath(dir);
  const text = `${JSON.stringify({ format: CLASSES_FORMAT, version: CLASSES_VERSION, classes: checked }, null, 2)}\n`;
  await writeAtomic(file, text, 'CLASSES_SAVE_FAILED');
  return checked;
}

/**
 * Creates the default driving template `pc3d-classes.json` in `dir` without overwriting an existing file (`CLASSES_EXISTS`).
 * @param {string} dir
 * @returns {Promise<Pc3dClass[]>}
 */
export async function createClassesTemplate(dir) {
  const file = classesPath(dir);
  const classes = DEFAULT_CLASSES_TEMPLATE.map((c) => ({ ...c }));
  const text = `${JSON.stringify({ format: CLASSES_FORMAT, version: CLASSES_VERSION, classes }, null, 2)}\n`;
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmp, text, 'utf8');
    await link(tmp, file);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'EEXIST') throw new Error('CLASSES_EXISTS');
    throw new Error('CLASSES_SAVE_FAILED');
  } finally {
    await unlink(tmp).catch(() => {});
  }
  return classes;
}

// ---------- Cloud packing ----------

/**
 * Packs a `Cloud` (from `readPointCloud(..., { keepNonFinite: true })`) into GPU-ready typed arrays:
 * float64 bbox center `origin`, origin-relative `Float32Array` positions, non-finite mask `hidden`,
 * optional `intensity` and interleaved uint8 `rgb`.
 * @param {import('./pointcloud.js').Cloud} cloud
 * @param {number} [rows]
 * @returns {PackedCloud}
 */
export function packCloud(cloud, rows = cloud.count) {
  const fx = cloud.fields.find((f) => f.name === 'x');
  const fy = cloud.fields.find((f) => f.name === 'y');
  const fz = cloud.fields.find((f) => f.name === 'z');
  if (!fx || !fy || !fz) throw new Error('PC_UNSUPPORTED');
  const xd = fx.data;
  const yd = fy.data;
  const zd = fz.data;
  if (rows > xd.length || rows < 0 || !Number.isInteger(rows)) throw new Error('PC_INVALID');

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let nonFinite = 0;

  for (let i = 0; i < rows; i++) {
    const x = xd[i];
    const y = yd[i];
    const z = zd[i];
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    } else {
      nonFinite++;
    }
  }

  /** @type {Vec3} */
  let origin;
  /** @type {{ min: Vec3, max: Vec3 }} */
  let bounds;
  if (nonFinite === rows) {
    origin = [0, 0, 0];
    bounds = { min: [0, 0, 0], max: [0, 0, 0] };
  } else {
    const ox = (minX + maxX) * 0.5;
    const oy = (minY + maxY) * 0.5;
    const oz = (minZ + maxZ) * 0.5;
    origin = [ox, oy, oz];
    bounds = {
      min: [minX - ox, minY - oy, minZ - oz],
      max: [maxX - ox, maxY - oy, maxZ - oz],
    };
  }

  const positions = new Float32Array(rows * 3);
  const hidden = nonFinite > 0 ? new Uint8Array(rows) : null;
  const [ox, oy, oz] = origin;

  if (hidden === null) {
    for (let i = 0, j = 0; i < rows; i++, j += 3) {
      positions[j] = xd[i] - ox;
      positions[j + 1] = yd[i] - oy;
      positions[j + 2] = zd[i] - oz;
    }
  } else {
    for (let i = 0, j = 0; i < rows; i++, j += 3) {
      const x = xd[i];
      const y = yd[i];
      const z = zd[i];
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        positions[j] = x - ox;
        positions[j + 1] = y - oy;
        positions[j + 2] = z - oz;
      } else {
        hidden[i] = 1;
      }
    }
  }

  const fi = cloud.fields.find((f) => f.name === 'intensity');
  /** @type {Float32Array | null} */
  let intensity = null;
  if (fi) {
    if (fi.data instanceof Float32Array && fi.data.length === rows) {
      intensity = fi.data;
    } else {
      intensity = new Float32Array(rows);
      const src = fi.data;
      for (let i = 0; i < rows; i++) intensity[i] = src[i];
    }
  }

  const fr = cloud.fields.find((f) => f.name === 'red' && f.type === 'uint8');
  const fg = cloud.fields.find((f) => f.name === 'green' && f.type === 'uint8');
  const fb = cloud.fields.find((f) => f.name === 'blue' && f.type === 'uint8');
  /** @type {Uint8Array | null} */
  let rgb = null;
  if (fr && fg && fb) {
    rgb = new Uint8Array(rows * 3);
    const rd = fr.data, gd = fg.data, bd = fb.data;
    for (let i = 0, j = 0; i < rows; i++, j += 3) {
      rgb[j] = rd[i];
      rgb[j + 1] = gd[i];
      rgb[j + 2] = bd[i];
    }
  }

  return {
    rows,
    origin,
    bounds,
    positions,
    hidden,
    intensity,
    rgb,
    fields: cloud.fields.map((f) => f.name),
  };
}

// ---------- Sidecar validation & I/O ----------

const CUBOID_KNOWN_KEYS = new Set(['id', 'label', 'center', 'size', 'yaw', 'score', 'source', 'review']);
const CLOUD_TOP_KNOWN_KEYS = new Set(['format', 'version', 'frame', 'points', 'cuboids', 'segmentation']);

/**
 * Validates an instances array (`<= 65535`, unique `id: 1..65535`, `classId: 1..255`).
 * @param {unknown} raw
 * @param {string} errCode
 * @returns {Pc3dInstance[]}
 */
export function checkInstances(raw, errCode = 'PC3D_BAD_REQUEST') {
  if (!Array.isArray(raw) || raw.length > LIMITS.MAX_INSTANCES) throw new Error(errCode);
  const seen = new Set();
  /** @type {Pc3dInstance[]} */
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    if (!(i in raw)) throw new Error(errCode);
    const item = raw[i];
    if (!isRecord(item)) throw new Error(errCode);
    const { id, classId } = item;
    if (
      typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > LIMITS.MAX_INSTANCES || seen.has(id) ||
      typeof classId !== 'number' || !Number.isInteger(classId) || classId < 1 || classId > LIMITS.MAX_CLASSES
    ) {
      throw new Error(errCode);
    }
    seen.add(id);
    out.push({ id, classId });
  }
  return out;
}

/**
 * Validates a single cuboid, normalizing yaw into `(-PI, PI]` and preserving unknown fields.
 * @param {unknown} raw
 * @param {Set<number>} seenIds
 * @param {string} errCode
 * @returns {Pc3dCuboid}
 */
function checkCuboid(raw, seenIds, errCode) {
  if (!isRecord(raw)) throw new Error(errCode);
  const { id, label, center, size, yaw, score, source, review } = raw;
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > Number.MAX_SAFE_INTEGER || seenIds.has(id)) {
    throw new Error(errCode);
  }
  if (typeof label !== 'string') throw new Error(errCode);
  const trimmedLabel = label.trim();
  if (trimmedLabel.length < 1 || trimmedLabel.length > LIMITS.MAX_CLASS_NAME) throw new Error(errCode);

  if (!Array.isArray(center) || center.length !== 3 || !center.every(finite)) throw new Error(errCode);
  if (
    !Array.isArray(size) ||
    size.length !== 3 ||
    !size.every((v) => finite(v) && v > 0 && v <= LIMITS.MAX_CUBOID_SIZE)
  ) {
    throw new Error(errCode);
  }
  if (!finite(yaw)) throw new Error(errCode);
  if (score !== undefined && (!finite(score) || score < 0 || score > 1)) throw new Error(errCode);
  if (source !== undefined && source !== 'manual' && source !== 'auto') throw new Error(errCode);
  if (review !== undefined && review !== 'accepted' && review !== 'pending') throw new Error(errCode);

  seenIds.add(id);
  const extra = extractExtra(raw, CUBOID_KNOWN_KEYS);
  /** @type {Pc3dCuboid} */
  const cuboid = {
    id,
    label: trimmedLabel,
    center: [center[0], center[1], center[2]],
    size: [size[0], size[1], size[2]],
    yaw: normalizeYaw(yaw),
    ...(score !== undefined ? { score } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(review !== undefined ? { review } : {}),
    ...extra,
  };
  return cuboid;
}

/**
 * Validates page edit input for a point cloud frame.
 * @param {unknown} value
 * @param {number} rows
 * @returns {{ cuboids: Pc3dCuboid[], instances: Pc3dInstance[], labels: Uint32Array | null, rows: number }}
 */
export function checkPc3dEdit(value, rows) {
  const errCode = 'PC3D_BAD_REQUEST';
  if (!isRecord(value)) throw new Error(errCode);
  if (!Number.isInteger(rows) || rows < 0) throw new Error(errCode);

  const rawCuboids = value.cuboids ?? [];
  if (!Array.isArray(rawCuboids) || rawCuboids.length > LIMITS.MAX_CUBOIDS) throw new Error(errCode);
  const seenIds = new Set();
  /** @type {Pc3dCuboid[]} */
  const cuboids = [];
  for (let i = 0; i < rawCuboids.length; i++) {
    if (!(i in rawCuboids)) throw new Error(errCode);
    cuboids.push(checkCuboid(rawCuboids[i], seenIds, errCode));
  }

  const instances = checkInstances(value.instances ?? [], errCode);

  /** @type {Uint32Array | null} */
  let labels = null;
  if (value.labels !== null && value.labels !== undefined) {
    if (!(value.labels instanceof Uint32Array) || value.labels.length !== rows) throw new Error(errCode);
    const arr = value.labels;
    for (let i = 0; i < rows; i++) {
      if ((arr[i] & 0xffff) > LIMITS.MAX_CLASSES) throw new Error(errCode);
    }
    labels = arr;
  }

  return { cuboids, instances, labels, rows };
}

/** @param {string} jsonFile */
async function readCurrentCloudJson(jsonFile) {
  let st;
  try {
    st = await stat(jsonFile);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') {
      return { stamp: null, rawText: null, data: null };
    }
    throw new Error('LABEL_UNREADABLE');
  }
  if (!st.isFile()) throw new Error('LABEL_INVALID');
  let rawText;
  try {
    rawText = await readFile(jsonFile, 'utf8');
  } catch {
    throw new Error('LABEL_UNREADABLE');
  }
  let data;
  try {
    data = JSON.parse(rawText.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('LABEL_INVALID');
  }
  if (!isRecord(data) || data.format !== PC3D_FORMAT || data.version !== PC3D_VERSION) {
    throw new Error('LABEL_INVALID');
  }
  return { stamp: makeStamp(st), rawText, data };
}

/**
 * Reads a point cloud's sidecar (`<file>.pc3d.json` + optional `<file>.label`).
 * Throws `LABEL_INVALID` on wrong format/version, `points` mismatch, or `.label` size mismatch.
 * @param {string} file
 * @param {number} [rows]
 * @returns {Promise<{ cuboids: Pc3dCuboid[], instances: Pc3dInstance[], labels: Uint32Array | null, stamp: string | null, extra: Record<string, unknown> }>}
 */
export async function readPc3dLabels(file, rows) {
  const { stamp, data } = await readCurrentCloudJson(pc3dJsonPath(file));
  if (!data) {
    return { cuboids: [], instances: [], labels: null, stamp: null, extra: {} };
  }

  if (typeof data.points !== 'number' || !Number.isInteger(data.points) || data.points < 0) {
    throw new Error('LABEL_INVALID');
  }
  if (rows !== undefined && data.points !== rows) {
    throw new Error('LABEL_INVALID');
  }
  const expectedRows = rows ?? data.points;

  const rawCuboids = data.cuboids ?? [];
  if (!Array.isArray(rawCuboids) || rawCuboids.length > LIMITS.MAX_CUBOIDS) throw new Error('LABEL_INVALID');
  const seenIds = new Set();
  /** @type {Pc3dCuboid[]} */
  const cuboids = [];
  for (let i = 0; i < rawCuboids.length; i++) {
    if (!(i in rawCuboids)) throw new Error('LABEL_INVALID');
    cuboids.push(checkCuboid(rawCuboids[i], seenIds, 'LABEL_INVALID'));
  }

  /** @type {Pc3dInstance[]} */
  let instances = [];
  /** @type {Uint32Array | null} */
  let labels = null;
  if (data.segmentation !== undefined && data.segmentation !== null) {
    if (!isRecord(data.segmentation)) throw new Error('LABEL_INVALID');
    const seg = data.segmentation;
    instances = checkInstances(seg.instances ?? [], 'LABEL_INVALID');
    if (seg.file !== undefined && seg.file !== null) {
      const expectedName = path.basename(pc3dLabelPath(file));
      if (typeof seg.file !== 'string' || seg.file !== expectedName) throw new Error('LABEL_INVALID');
      labels = await readLabelBinary(pc3dLabelPath(file), expectedRows);
    }
  }

  return {
    cuboids,
    instances,
    labels,
    stamp,
    extra: extractExtra(data, CLOUD_TOP_KNOWN_KEYS),
  };
}

/**
 * Atomically writes point cloud sidecar (`.label` first, then `.pc3d.json`).
 * Re-reads JSON stamp first (`LABEL_CONFLICT` on mismatch). Preserves unknown top-level and cuboid fields.
 * Does not create files for empty unlabeled frames; empties (does not delete) an existing sidecar.
 * @param {string} file
 * @param {Pc3dEdit} edit
 * @param {string | null} baseStamp
 * @returns {Promise<{ stamp: string | null }>}
 */
export async function writePc3dLabels(file, edit, baseStamp) {
  const jsonFile = pc3dJsonPath(file);
  const labelFile = pc3dLabelPath(file);
  const { stamp: currentStamp, rawText, data } = await readCurrentCloudJson(jsonFile).catch((err) => {
    if (err instanceof Error && err.message === 'LABEL_INVALID') throw err;
    throw new Error('LABEL_SAVE_FAILED');
  });

  if (currentStamp !== baseStamp) throw new Error('LABEL_CONFLICT');

  const rows = edit.rows ?? (edit.labels ? edit.labels.length : typeof data?.points === 'number' ? data.points : undefined);
  if (rows === undefined || !Number.isInteger(rows) || rows < 0) throw new Error('PC3D_BAD_REQUEST');
  if (data && data.points !== rows) throw new Error('LABEL_INVALID');
  const checked = checkPc3dEdit(edit, rows);

  // Preserve unknown per-cuboid fields and key order from disk when not overwritten by edit.
  /** @type {Map<number, Record<string, unknown>>} */
  const storedCuboids = new Map();
  if (data && Array.isArray(data.cuboids)) {
    for (const raw of data.cuboids) {
      if (isRecord(raw) && typeof raw.id === 'number') {
        storedCuboids.set(raw.id, raw);
      }
    }
  }
  const mergedCuboids = checked.cuboids.map((c) => {
    const prevRaw = storedCuboids.get(c.id);
    if (!prevRaw) return c;
    /** @type {Record<string, unknown>} */
    const merged = { ...prevRaw, ...c };
    if (c.score === undefined) delete merged.score;
    if (c.source === undefined) delete merged.source;
    if (c.review === undefined) delete merged.review;
    return merged;
  });

  const prevSeg = isRecord(data?.segmentation) ? data.segmentation : null;
  const prevSegFile = typeof prevSeg?.file === 'string' ? prevSeg.file : null;
  const prevSegStamp = typeof prevSeg?.stamp === 'string' ? prevSeg.stamp : null;
  const prevSegExtra = prevSeg ? extractExtra(prevSeg, new Set(['file', 'stamp', 'instances'])) : {};

  const labelsNonZero = checked.labels ? hasNonZeroLabel(checked.labels) : false;

  // Never create sidecar files for a brand-new frame with nothing labeled.
  if (!data && mergedCuboids.length === 0 && checked.instances.length === 0 && !labelsNonZero) {
    return { stamp: null };
  }

  /** @type {Record<string, unknown> | undefined} */
  let segmentation;
  if (checked.labels !== null) {
    if (labelsNonZero || prevSegFile) {
      const bytes = encodeLabelBinary(checked.labels);
      const unchanged = prevSegFile ? await unchangedBinaryStamp(labelFile, bytes) : null;
      const labelStamp = unchanged ?? (await writeAtomic(labelFile, bytes, 'LABEL_SAVE_FAILED'));
      segmentation = {
        ...(prevSeg ?? {}),
        file: path.basename(labelFile),
        stamp: labelStamp,
        instances: checked.instances,
        ...prevSegExtra,
      };
    } else if (checked.instances.length > 0) {
      segmentation = {
        ...prevSegExtra,
        instances: checked.instances,
      };
    }
  } else if (prevSegFile) {
    segmentation = {
      ...(prevSeg ?? {}),
      file: prevSegFile,
      ...(prevSegStamp !== null ? { stamp: prevSegStamp } : {}),
      instances: checked.instances,
    };
  } else if (checked.instances.length > 0) {
    segmentation = {
      ...prevSegExtra,
      instances: checked.instances,
    };
  }

  /** @type {Record<string, unknown>} */
  const out = {
    ...(data ?? {}),
    format: PC3D_FORMAT,
    version: PC3D_VERSION,
    frame: 'lidar',
    points: rows,
    cuboids: mergedCuboids,
  };
  if (segmentation) out.segmentation = segmentation;
  else delete out.segmentation;

  const text = `${JSON.stringify(out, null, 2)}\n`;
  if (rawText !== null && text === rawText) {
    return { stamp: currentStamp };
  }

  const newStamp = await writeAtomic(jsonFile, text, 'LABEL_SAVE_FAILED');
  return { stamp: newStamp };
}
