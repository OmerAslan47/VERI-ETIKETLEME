// Semantic segmentation masks for the 2D image editor (Electron-free; tests: semantic.test.js).
// Storage: one 8-bit indexed PNG next to each image (<full image name>.mask.png), no sidecar JSON;
// the folder's class table lives in <folder root>/semantic.json.
// 0 = background, 1..254 = user classes, 255 = ignore.
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { imageSize } from './convert.js';
import { createUniqueDir } from './frames.js';

export const SEMANTIC_SCHEMA_FILE = 'semantic.json';
export const BACKGROUND_ID = 0;
export const IGNORE_ID = 255;
export const MAX_CLASSES = 254;
export const MAX_MASK_SIDE = 16384;
const MAX_SCHEMA_BYTES = 1024 * 1024;
const MAX_NAME = 256;

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** @typedef {{ id: number, name: string, color: string }} SemanticClass */
/** @typedef {{ schemaVersion: 1, classes: SemanticClass[] }} SemanticSchema */
/** @typedef {{ mtimeMs: number, size: number }} MaskStamp */
/** @typedef {{ stamp: MaskStamp | null, width: number, height: number, labels: Uint8Array }} MaskEdit */
/** @typedef {{ size: [number, number], counts: number[] }} CocoRle */

/** @param {string} imageFile */
export const maskPath = (imageFile) => `${imageFile}.mask.png`;

const isPlainObject = (/** @type {unknown} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Standard IEEE 802.3 CRC-32 table for PNG chunks.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

/** @param {Uint8Array} buf @param {number} [start] @param {number} [end] */
export function crc32(buf, start = 0, end = buf.length) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** @param {string} hex @returns {[number, number, number]} */
export function parseHexColor(hex) {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

/** Deterministic PASCAL-VOC-style fallback RGB for class id 1..254. @param {number} id @returns {[number, number, number]} */
function fallbackColor(id) {
  let r = 0, g = 0, b = 0, c = id;
  for (let i = 0; i < 8; i++) {
    r |= ((c >> 0) & 1) << (7 - i);
    g |= ((c >> 1) & 1) << (7 - i);
    b |= ((c >> 2) & 1) << (7 - i);
    c >>= 3;
  }
  return [r, g, b];
}

/**
 * Builds a 256-entry RGB palette (768 bytes): 0 = black (background), 1..254 = class colors (with deterministic
 * fallback for unlisted ids), 255 = neutral gray #c8c8c8 (ignore).
 * @param {readonly SemanticClass[]} [classes]
 */
export function buildPalette(classes = []) {
  const palette = new Uint8Array(256 * 3);
  palette[0] = 0;
  palette[1] = 0;
  palette[2] = 0;
  for (let id = 1; id <= MAX_CLASSES; id++) {
    const [r, g, b] = fallbackColor(id);
    palette[id * 3] = r;
    palette[id * 3 + 1] = g;
    palette[id * 3 + 2] = b;
  }
  for (const cls of classes) {
    if (Number.isInteger(cls.id) && cls.id >= 1 && cls.id <= MAX_CLASSES && HEX_COLOR.test(cls.color)) {
      const [r, g, b] = parseHexColor(cls.color);
      palette[cls.id * 3] = r;
      palette[cls.id * 3 + 1] = g;
      palette[cls.id * 3 + 2] = b;
    }
  }
  palette[IGNORE_ID * 3] = 0xc8;
  palette[IGNORE_ID * 3 + 1] = 0xc8;
  palette[IGNORE_ID * 3 + 2] = 0xc8;
  return palette;
}

/** @param {string} type @param {Uint8Array} data */
function pngChunk(type, data) {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  out.set(data, 8);
  out.writeUInt32BE(crc32(out, 4, 8 + data.length), 8 + data.length);
  return out;
}

/**
 * Encodes a single-channel 8-bit label buffer (width * height) as an 8-bit indexed PNG (colorType 3) with a
 * 256-entry PLTE chunk. Uses only node:zlib.
 * @param {Uint8Array} labels
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} [palette]
 */
export function encodeIndexedPng(labels, width, height, palette = buildPalette()) {
  if (
    !Number.isInteger(width) || width < 1 || width > MAX_MASK_SIDE ||
    !Number.isInteger(height) || height < 1 || height > MAX_MASK_SIDE ||
    !(labels instanceof Uint8Array) || labels.length !== width * height ||
    !(palette instanceof Uint8Array) || palette.length !== 768
  ) {
    throw new Error('IMAGE2D_BAD_REQUEST');
  }
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // indexed color
  ihdr[10] = 0; // deflate compression
  ihdr[11] = 0; // adaptive filter method
  ihdr[12] = 0; // no interlace

  const stride = width + 1;
  const raw = Buffer.allocUnsafe(height * stride);
  for (let y = 0; y < height; y++) {
    const off = y * stride;
    raw[off] = 0; // filter 0 (None): memcpy per row is fast even at 4K and compresses flat masks tightly
    raw.set(labels.subarray(y * width, (y + 1) * width), off + 1);
  }
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIG,
    pngChunk('IHDR', ihdr),
    pngChunk('PLTE', palette),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** PNG RFC 2083 Paeth predictor. @param {number} a @param {number} b @param {number} c */
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Decodes a 1/2/4/8-bit indexed (colorType 3) or grayscale (colorType 0) non-interlaced PNG.
 * Checks signature, chunk CRCs, dimension limits, zip-bomb output ceiling, and supports all 5 PNG filter types.
 * Throws MASK_INVALID on any violation.
 * @param {Uint8Array} input
 */
export function decodeIndexedPng(input) {
  const bad = () => new Error('MASK_INVALID');
  if (!(input instanceof Uint8Array) || input.length < 33) throw bad();
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (!buf.subarray(0, 8).equals(PNG_SIG)) throw bad();

  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let sawIhdr = false;
  let sawIend = false;
  let idatClosed = false;
  /** @type {Uint8Array | null} */
  let palette = null;
  /** @type {Buffer[]} */
  const idats = [];

  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    if (len > 0x7fffffff || off + 12 + len > buf.length) throw bad();
    const type = buf.toString('ascii', off + 4, off + 8);
    const expectedCrc = buf.readUInt32BE(off + 8 + len);
    if (crc32(buf, off + 4, off + 8 + len) !== expectedCrc) throw bad();
    const data = buf.subarray(off + 8, off + 8 + len);
    off += 12 + len;

    if (!sawIhdr) {
      if (type !== 'IHDR' || len !== 13) throw bad();
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      const compression = data[10];
      const filter = data[11];
      const interlace = data[12];
      if (
        width < 1 || width > MAX_MASK_SIDE ||
        height < 1 || height > MAX_MASK_SIDE ||
        (bitDepth !== 1 && bitDepth !== 2 && bitDepth !== 4 && bitDepth !== 8) ||
        (colorType !== 3 && colorType !== 0) ||
        compression !== 0 ||
        filter !== 0 ||
        interlace !== 0
      ) throw bad();
      sawIhdr = true;
      continue;
    }

    if (type === 'IHDR') throw bad();
    if (type === 'PLTE') {
      if (palette !== null || idats.length > 0 || len < 3 || len > 768 || len % 3 !== 0) throw bad();
      palette = new Uint8Array(data);
    } else if (type === 'IDAT') {
      if (idatClosed) throw bad();
      idats.push(data);
    } else if (type === 'IEND') {
      if (len !== 0) throw bad();
      sawIend = true;
      break;
    } else {
      if (idats.length > 0) idatClosed = true;
    }
  }

  if (!sawIhdr || !sawIend || idats.length === 0) throw bad();
  if (colorType === 3 && !palette) throw bad();

  const rowBytes = Math.ceil((width * bitDepth) / 8);
  const stride = rowBytes + 1;
  const expectedRaw = height * stride;
  let raw;
  try {
    raw = inflateSync(Buffer.concat(idats), { maxOutputLength: expectedRaw });
  } catch {
    throw bad();
  }
  if (raw.length !== expectedRaw) throw bad();

  const labels = new Uint8Array(width * height);
  let curRow = bitDepth < 8 ? new Uint8Array(rowBytes) : null;
  let prevRow = bitDepth < 8 ? new Uint8Array(rowBytes) : null;
  const mask = (1 << bitDepth) - 1;
  for (let y = 0; y < height; y++) {
    const f = raw[y * stride];
    const srcOff = y * stride + 1;
    const dstOff = y * width;
    const cur = curRow ?? labels.subarray(dstOff, dstOff + width);
    const prev = prevRow ?? (y > 0 ? labels.subarray((y - 1) * width, dstOff) : null);
    if (f === 0) {
      cur.set(raw.subarray(srcOff, srcOff + rowBytes));
    } else if (f === 1) {
      for (let i = 0; i < rowBytes; i++) {
        const left = i > 0 ? cur[i - 1] : 0;
        cur[i] = (raw[srcOff + i] + left) & 0xff;
      }
    } else if (f === 2) {
      for (let i = 0; i < rowBytes; i++) {
        const up = y > 0 && prev ? prev[i] : 0;
        cur[i] = (raw[srcOff + i] + up) & 0xff;
      }
    } else if (f === 3) {
      for (let i = 0; i < rowBytes; i++) {
        const left = i > 0 ? cur[i - 1] : 0;
        const up = y > 0 && prev ? prev[i] : 0;
        cur[i] = (raw[srcOff + i] + ((left + up) >> 1)) & 0xff;
      }
    } else if (f === 4) {
      for (let i = 0; i < rowBytes; i++) {
        const left = i > 0 ? cur[i - 1] : 0;
        const up = y > 0 && prev ? prev[i] : 0;
        const upLeft = i > 0 && y > 0 && prev ? prev[i - 1] : 0;
        cur[i] = (raw[srcOff + i] + paeth(left, up, upLeft)) & 0xff;
      }
    } else {
      throw bad();
    }
    if (curRow && prevRow) {
      let x = 0;
      for (let i = 0; i < rowBytes; i++) {
        const byte = curRow[i];
        for (let shift = 8 - bitDepth; shift >= 0 && x < width; shift -= bitDepth) {
          labels[dstOff + x++] = (byte >> shift) & mask;
        }
      }
      const tmp = prevRow;
      prevRow = curRow;
      curRow = tmp;
    }
  }

  // An index past the PLTE length is kept as the label: masks are read by index, never by color.
  // Pillow writes such files (Image.new('P') + putpixel without putpalette stores a 1-entry PLTE).
  return { width, height, colorType, palette, labels };
}

/**
 * Validates `<folder>/semantic.json`:
 * `{ schemaVersion: 1, classes: [{ id: 1..254, name, color: "#rrggbb" }] }`.
 * 0 (background) and 255 (ignore) are fixed and forbidden in `classes`.
 * Throws SEMANTIC_SCHEMA_INVALID on any failure.
 * @param {unknown} value
 * @returns {SemanticSchema}
 */
export function checkSemanticSchema(value) {
  const bad = () => new Error('SEMANTIC_SCHEMA_INVALID');
  if (!isPlainObject(value)) throw bad();
  const obj = /** @type {Record<string, unknown>} */ (value);
  if (obj.schemaVersion !== 1 || !Array.isArray(obj.classes)) throw bad();
  for (const key of Object.keys(obj)) {
    if (key !== 'schemaVersion' && key !== 'classes') throw bad();
  }
  const rawClasses = obj.classes;
  if (rawClasses.length > MAX_CLASSES) throw bad();

  /** @type {SemanticClass[]} */
  const classes = [];
  const seenIds = new Set();
  const seenNames = new Set();
  for (let i = 0; i < rawClasses.length; i++) {
    if (!(i in rawClasses)) throw bad();
    const item = rawClasses[i];
    if (!isPlainObject(item)) throw bad();
    const { id, name: rawName, color } = /** @type {Record<string, unknown>} */ (item);
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > MAX_CLASSES || seenIds.has(id)) throw bad();
    if (typeof rawName !== 'string') throw bad();
    const name = rawName.trim();
    if (!name || name.length > MAX_NAME || seenNames.has(name)) throw bad();
    if (typeof color !== 'string' || !HEX_COLOR.test(color)) throw bad();
    seenIds.add(id);
    seenNames.add(name);
    classes.push({ id, name, color: color.toLowerCase() });
  }
  return { schemaVersion: 1, classes };
}

/**
 * Reads `<dir>/semantic.json`. Missing file -> null. Broken / >1 MB / invalid schema -> SEMANTIC_SCHEMA_INVALID.
 * @param {string} dir
 * @returns {Promise<SemanticSchema | null>}
 */
export async function readSemanticSchema(dir) {
  const file = path.join(dir, SEMANTIC_SCHEMA_FILE);
  let text;
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_SCHEMA_BYTES) throw new Error('SEMANTIC_SCHEMA_INVALID');
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return null;
    throw new Error('SEMANTIC_SCHEMA_INVALID');
  }
  if (Buffer.byteLength(text) > MAX_SCHEMA_BYTES) throw new Error('SEMANTIC_SCHEMA_INVALID');
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('SEMANTIC_SCHEMA_INVALID');
  }
  return checkSemanticSchema(data);
}

/**
 * Validates and atomically writes `<dir>/semantic.json` (UTF-8, 2-space indent).
 * @param {string} dir
 * @param {unknown} value
 * @returns {Promise<SemanticSchema>}
 */
export async function writeSemanticSchema(dir, value) {
  const schema = checkSemanticSchema(value);
  const file = path.join(dir, SEMANTIC_SCHEMA_FILE);
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await writeFile(tmp, `${JSON.stringify(schema, null, 2)}\n`, 'utf8');
    await rename(tmp, file);
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    throw new Error('SEMANTIC_SCHEMA_SAVE_FAILED');
  }
  return schema;
}

/**
 * Reads `<imageFile>.mask.png`. Missing file -> `{ labels: null, stamp: null }`.
 * Corrupt PNG, wrong bit depth / color type, or dimensions differing from `expectedWidth`/`expectedHeight` -> MASK_INVALID.
 * @param {string} imageFile
 * @param {number} [expectedWidth]
 * @param {number} [expectedHeight]
 */
export async function readMask(imageFile, expectedWidth, expectedHeight) {
  const file = maskPath(imageFile);
  let info;
  let buf;
  try {
    info = await stat(file);
    if (!info.isFile()) throw new Error('MASK_INVALID');
    buf = await readFile(file);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') {
      return { labels: null, width: expectedWidth ?? 0, height: expectedHeight ?? 0, stamp: null };
    }
    throw new Error('MASK_INVALID');
  }
  const decoded = decodeIndexedPng(buf);
  if (
    expectedWidth !== undefined &&
    expectedHeight !== undefined &&
    (decoded.width !== expectedWidth || decoded.height !== expectedHeight)
  ) {
    throw new Error('MASK_INVALID');
  }
  return {
    labels: decoded.labels,
    width: decoded.width,
    height: decoded.height,
    stamp: /** @type {MaskStamp} */ ({ mtimeMs: info.mtimeMs, size: info.size }),
  };
}

/**
 * Validates a mask save payload from IPC. Throws IMAGE2D_BAD_REQUEST on bad arguments.
 * @param {unknown} raw
 * @returns {MaskEdit}
 */
export function checkMaskEdit(raw) {
  const bad = () => new Error('IMAGE2D_BAD_REQUEST');
  if (!isPlainObject(raw)) throw bad();
  const { stamp, width, height, labels } = /** @type {Record<string, unknown>} */ (raw);
  /** @type {MaskStamp | null} */
  let validStamp = null;
  if (stamp !== null && stamp !== undefined) {
    if (!isPlainObject(stamp)) throw bad();
    const { mtimeMs, size } = /** @type {Record<string, unknown>} */ (stamp);
    if (
      typeof mtimeMs !== 'number' || !Number.isFinite(mtimeMs) ||
      typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0
    ) throw bad();
    validStamp = { mtimeMs, size };
  }
  if (
    typeof width !== 'number' || !Number.isInteger(width) || width < 1 || width > MAX_MASK_SIDE ||
    typeof height !== 'number' || !Number.isInteger(height) || height < 1 || height > MAX_MASK_SIDE ||
    !(labels instanceof Uint8Array) || labels.length !== width * height
  ) throw bad();
  return { stamp: validStamp, width, height, labels };
}

/** @param {Uint8Array} labels */
export function isAllZero(labels) {
  for (let i = 0; i < labels.length; i++) if (labels[i] !== 0) return false;
  return true;
}

/**
 * Writes `<imageFile>.mask.png` after verifying the disk stamp (`mtimeMs` + `size`).
 * - External create, delete or modification -> MASK_CONFLICT (never overwrites).
 * - All-zero mask: writes nothing if no file existed; deletes the file (after conflict check) if one existed.
 * - Non-empty mask: writes 8-bit indexed PNG atomically (tmp + rename) and returns the new stamp.
 * @param {string} imageFile
 * @param {unknown} rawEdit
 * @param {readonly SemanticClass[]} [classes]
 * @returns {Promise<{ stamp: MaskStamp | null }>}
 */
export async function writeMask(imageFile, rawEdit, classes = []) {
  const { stamp, width, height, labels } = checkMaskEdit(rawEdit);
  const file = maskPath(imageFile);

  let diskInfo = null;
  try {
    diskInfo = await stat(file);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') throw new Error('MASK_SAVE_FAILED');
  }

  if (!diskInfo) {
    if (stamp !== null) throw new Error('MASK_CONFLICT');
  } else {
    if (!diskInfo.isFile()) throw new Error('MASK_CONFLICT');
    if (stamp === null || diskInfo.mtimeMs !== stamp.mtimeMs || diskInfo.size !== stamp.size) {
      throw new Error('MASK_CONFLICT');
    }
  }

  if (isAllZero(labels)) {
    if (diskInfo) {
      try {
        await rm(file);
      } catch {
        throw new Error('MASK_SAVE_FAILED');
      }
    }
    return { stamp: null };
  }

  const png = encodeIndexedPng(labels, width, height, buildPalette(classes));
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await writeFile(tmp, png);
    await rename(tmp, file);
    const written = await stat(file);
    return { stamp: { mtimeMs: written.mtimeMs, size: written.size } };
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    throw new Error('MASK_SAVE_FAILED');
  }
}

/**
 * Encodes one class of a label mask as COCO uncompressed RLE (Fortran / column-major order, always starting with
 * a run of 0s, `size: [height, width]`, `iscrowd: 1`). Returns null when the class has 0 pixels.
 * @param {Uint8Array} labels
 * @param {number} width
 * @param {number} height
 * @param {number} classId
 */
export function maskToCocoRle(labels, width, height, classId) {
  /** @type {number[]} */
  const counts = [];
  let curVal = 0;
  let run = 0;
  let area = 0;
  let minX = width, minY = height, maxX = -1, maxY = -1;

  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      const v = labels[y * width + x] === classId ? 1 : 0;
      if (v === 1) {
        area++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (v === curVal) {
        run++;
      } else {
        counts.push(run);
        curVal = v;
        run = 1;
      }
    }
  }
  if (area === 0) return null;
  counts.push(run);
  return {
    segmentation: /** @type {CocoRle} */ ({ size: [height, width], counts }),
    area,
    bbox: /** @type {[number, number, number, number]} */ ([minX, minY, maxX - minX + 1, maxY - minY + 1]),
    iscrowd: /** @type {const} */ (1),
  };
}

/** Perpendicular distance from point p to segment a-b. @param {[number, number]} p @param {[number, number]} a @param {[number, number]} b */
function perpDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Iterative Ramer-Douglas-Peucker simplification for a closed polygon ring. @param {[number, number][]} ring @param {number} epsilon */
function simplifyRing(ring, epsilon) {
  if (ring.length <= 4 || epsilon <= 0) return ring;
  // Split at the two farthest vertices so a closed ring simplifies symmetrically.
  let split = 1, bestD = -1;
  for (let i = 1; i < ring.length; i++) {
    const d = (ring[i][0] - ring[0][0]) ** 2 + (ring[i][1] - ring[0][1]) ** 2;
    if (d > bestD) { bestD = d; split = i; }
  }
  /** @param {[number, number][]} pts */
  const rdp = (pts) => {
    const keep = new Uint8Array(pts.length);
    keep[0] = 1;
    keep[pts.length - 1] = 1;
    /** @type {[number, number][]} */
    const stack = [[0, pts.length - 1]];
    while (stack.length > 0) {
      const [s, e] = /** @type {[number, number]} */ (stack.pop());
      let maxD = 0, idx = -1;
      for (let i = s + 1; i < e; i++) {
        const d = perpDist(pts[i], pts[s], pts[e]);
        if (d > maxD) { maxD = d; idx = i; }
      }
      if (maxD > epsilon && idx > 0) {
        keep[idx] = 1;
        stack.push([s, idx], [idx, e]);
      }
    }
    /** @type {[number, number][]} */
    const out = [];
    for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
    return out;
  };
  const a = rdp(ring.slice(0, split + 1));
  const b = rdp([...ring.slice(split), ring[0]]);
  const merged = [...a.slice(0, -1), ...b.slice(0, -1)];
  return merged.length >= 3 ? merged : ring;
}

// Directions on the (W+1)x(H+1) pixel-crack grid: 0=right, 1=down, 2=left, 3=up.
const DIR_DX = [1, 0, -1, 0];
const DIR_DY = [0, 1, 0, -1];

/**
 * Extracts outer contours for each 4-connected component of `classId` using exact pixel-crack boundary tracing.
 * Inner hole loops (negative signed area) are dropped and counted in `holeDropped`.
 * @param {Uint8Array} labels
 * @param {number} width
 * @param {number} height
 * @param {number} classId
 * @param {{ epsilon?: number }} [options]
 */
export function maskToContours(labels, width, height, classId, { epsilon = 1.0 } = {}) {
  const visited = new Uint8Array(width * height);
  const w1 = width + 1;
  /** @type {[number, number][][]} */
  const contours = [];
  let holeDropped = 0;

  /** @type {number[]} */
  const queue = [];

  for (let sy = 0; sy < height; sy++) {
    for (let sx = 0; sx < width; sx++) {
      const startIdx = sy * width + sx;
      if (visited[startIdx] || labels[startIdx] !== classId) continue;

      // Iterative 4-connected component flood fill.
      visited[startIdx] = 1;
      queue.length = 0;
      queue.push(startIdx);
      /** @type {number[]} */
      const pixels = [];
      while (queue.length > 0) {
        const idx = /** @type {number} */ (queue.pop());
        pixels.push(idx);
        const x = idx % width;
        const y = (idx - x) / width;
        if (x > 0 && !visited[idx - 1] && labels[idx - 1] === classId) { visited[idx - 1] = 1; queue.push(idx - 1); }
        if (x + 1 < width && !visited[idx + 1] && labels[idx + 1] === classId) { visited[idx + 1] = 1; queue.push(idx + 1); }
        if (y > 0 && !visited[idx - width] && labels[idx - width] === classId) { visited[idx - width] = 1; queue.push(idx - width); }
        if (y + 1 < height && !visited[idx + width] && labels[idx + width] === classId) { visited[idx + width] = 1; queue.push(idx + width); }
      }

      // Build directed boundary edges (foreground is always on the right of each directed edge).
      // Each vertex has out-degree 1 or 2; encode outgoing directions as a 4-bit mask per vertex.
      /** @type {Map<number, number>} */
      const outMask = new Map();
      /** @param {number} vx @param {number} vy @param {number} dir */
      const addEdge = (vx, vy, dir) => {
        const key = vy * w1 + vx;
        outMask.set(key, (outMask.get(key) ?? 0) | (1 << dir));
      };
      for (const idx of pixels) {
        const x = idx % width;
        const y = (idx - x) / width;
        if (y === 0 || labels[idx - width] !== classId) addEdge(x, y, 0); // top: right
        if (x + 1 === width || labels[idx + 1] !== classId) addEdge(x + 1, y, 1); // right: down
        if (y + 1 === height || labels[idx + width] !== classId) addEdge(x + 1, y + 1, 2); // bottom: left
        if (x === 0 || labels[idx - 1] !== classId) addEdge(x, y + 1, 3); // left: up
      }

      // Trace all closed boundary loops of this component.
      for (const [startKey] of outMask) {
        while ((outMask.get(startKey) ?? 0) !== 0) {
          let curKey = startKey;
          let mask = /** @type {number} */ (outMask.get(curKey));
          let dir = 0;
          while ((mask & (1 << dir)) === 0) dir++;
          const startDir = dir;

          /** @type {[number, number][]} */
          const rawRing = [];
          let prevDir = -1;
          while (true) {
            const m = outMask.get(curKey) ?? 0;
            if ((m & (1 << dir)) === 0) break;
            outMask.set(curKey, m & ~(1 << dir));
            const vx = curKey % w1;
            const vy = (curKey - vx) / w1;
            if (dir !== prevDir) rawRing.push([vx, vy]);
            prevDir = dir;

            const nx = vx + DIR_DX[dir];
            const ny = vy + DIR_DY[dir];
            curKey = ny * w1 + nx;
            if (curKey === startKey) {
              // If the closing edge continues the same direction as the opening edge, drop the redundant start vertex.
              if (dir === startDir && rawRing.length > 1) rawRing.shift();
              break;
            }
            const nextMask = outMask.get(curKey) ?? 0;
            // At a saddle vertex (2 outgoing edges), turn right (clockwise) so 4-connected foreground pockets
            // stay on the outer boundary rather than splitting into false holes.
            const rightDir = (dir + 1) & 3;
            if (nextMask & (1 << rightDir)) {
              dir = rightDir;
            } else if (nextMask & (1 << dir)) {
              // straight
            } else if (nextMask & (1 << ((dir + 3) & 3))) {
              dir = (dir + 3) & 3;
            } else {
              dir = (dir + 2) & 3;
            }
          }

          if (rawRing.length < 3) continue;
          // Signed area (shoelace in screen coords: y down -> clockwise outer contour has area > 0, hole < 0).
          let twiceArea = 0;
          for (let i = 0; i < rawRing.length; i++) {
            const [x1, y1] = rawRing[i];
            const [x2, y2] = rawRing[(i + 1) % rawRing.length];
            twiceArea += x1 * y2 - x2 * y1;
          }
          if (twiceArea > 0) {
            contours.push(simplifyRing(rawRing, epsilon));
          } else if (twiceArea < 0) {
            holeDropped++;
          }
        }
      }
    }
  }

  return { contours, holeDropped };
}

/** @param {string} rel */
function flatBase(rel) {
  return rel.replace(/\\/g, '/').replace(/\//g, '__');
}

/** @param {Set<string>} used @param {string} stem @param {string} ext */
function uniqueFlat(used, stem, ext) {
  let candidate = `${stem}${ext}`;
  let k = 2;
  while (used.has(candidate.toLowerCase())) candidate = `${stem}_${k++}${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

/** @param {number} n */
const unit = (n) => Math.max(0, Math.min(1, n)).toFixed(6);

/**
 * Exports all readable semantic masks of a folder into a new `semantic-labels` (-2, -3 ...) directory under
 * `parentDir`:
 * - `masks/<rel with / -> __>.png` (8-bit indexed PNG with palette)
 * - `classes.json`
 * - `coco_rle.json` (uncompressed column-major RLE, iscrowd 1, category_id = class id, ignore 255 excluded)
 * - `yolo-seg/labels/*.txt` + `yolo-seg/data.yaml` (outer contours normalized 0-1, holes dropped & counted)
 * Unreadable masks are skipped and counted.
 * @param {string} folderDir
 * @param {readonly { rel: string, file: string }[]} images
 * @param {string} parentDir
 * @param {{ epsilon?: number }} [options]
 */
export async function exportSemantic(folderDir, images, parentDir, { epsilon = 1.0 } = {}) {
  const schema = (await readSemanticSchema(folderDir)) ?? { schemaVersion: 1, classes: [] };
  const classes = schema.classes;
  const palette = buildPalette(classes);
  const classIndex = new Map(classes.map((c, idx) => [c.id, { ...c, yoloIdx: idx }]));

  const outDir = await createUniqueDir(path.join(parentDir, 'semantic-labels'));
  const masksDir = path.join(outDir, 'masks');
  const yoloLabelsDir = path.join(outDir, 'yolo-seg', 'labels');
  await mkdir(masksDir, { recursive: true });
  await mkdir(yoloLabelsDir, { recursive: true });

  await writeFile(
    path.join(outDir, 'classes.json'),
    `${JSON.stringify({ schemaVersion: 1, backgroundId: BACKGROUND_ID, ignoreId: IGNORE_ID, classes }, null, 2)}\n`,
    'utf8',
  );

  /** @type {{ id: number, file_name: string, width: number, height: number }[]} */
  const cocoImages = [];
  /** @type {{ id: number, image_id: number, category_id: number, segmentation: CocoRle, area: number, bbox: [number, number, number, number], iscrowd: 1 }[]} */
  const cocoAnns = [];
  const cocoCategories = classes.map((c) => ({ id: c.id, name: c.name, supercategory: '' }));

  const usedMasks = new Set();
  const usedYolo = new Set();
  let nextImageId = 1;
  let nextAnnId = 1;
  let masks = 0;
  let yoloFiles = 0;
  let skipped = 0;
  const warnings = { holeDropped: 0, unknownClass: 0 };

  for (const image of images) {
    const file = maskPath(image.file);
    let exists = true;
    try {
      await stat(file);
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') exists = false;
      else {
        skipped++;
        continue;
      }
    }
    if (!exists) continue;

    let decoded;
    try {
      const size = await imageSize(image.file).catch(() => null);
      decoded = size ? await readMask(image.file, size.width, size.height) : await readMask(image.file);
    } catch {
      skipped++;
      continue;
    }
    if (!decoded.labels || isAllZero(decoded.labels)) continue;

    const { labels, width, height } = decoded;
    const flat = flatBase(image.rel);
    const maskName = uniqueFlat(usedMasks, flat, '.png');
    await writeFile(path.join(masksDir, maskName), encodeIndexedPng(labels, width, height, palette));
    masks++;

    // Collect distinct class ids present in the mask (excluding 0 background and 255 ignore).
    const present = new Uint8Array(256);
    for (let i = 0; i < labels.length; i++) present[labels[i]] = 1;

    const imageId = nextImageId++;
    cocoImages.push({ id: imageId, file_name: image.rel.replace(/\\/g, '/'), width, height });

    /** @type {string[]} */
    const yoloLines = [];
    for (let id = 1; id <= MAX_CLASSES; id++) {
      if (!present[id]) continue;
      const cls = classIndex.get(id);
      if (!cls) {
        warnings.unknownClass++;
        continue;
      }
      const rle = maskToCocoRle(labels, width, height, id);
      if (rle) {
        cocoAnns.push({
          id: nextAnnId++,
          image_id: imageId,
          category_id: cls.id,
          ...rle,
        });
      }
      const { contours, holeDropped } = maskToContours(labels, width, height, id, { epsilon });
      warnings.holeDropped += holeDropped;
      for (const pts of contours) {
        const coords = pts.map(([x, y]) => `${unit(x / width)} ${unit(y / height)}`).join(' ');
        yoloLines.push(`${cls.yoloIdx} ${coords}`);
      }
    }

    const stem = flat.replace(/\.[^.]+$/, '');
    const yoloName = uniqueFlat(usedYolo, stem || flat, '.txt');
    await writeFile(path.join(yoloLabelsDir, yoloName), yoloLines.length ? `${yoloLines.join('\n')}\n` : '', 'utf8');
    yoloFiles++;
  }

  const coco = { images: cocoImages, annotations: cocoAnns, categories: cocoCategories };
  // ASCII-escaped JSON like convert.js writeCoco so Windows pycocotools (cp1254) never garbles Unicode names.
  const cocoAscii = JSON.stringify(coco).replace(/[^\x00-\x7e]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
  await writeFile(path.join(outDir, 'coco_rle.json'), cocoAscii, 'utf8');

  const yamlNames = classes.map((c, i) => `  ${i}: ${JSON.stringify(c.name)}`).join('\n');
  await writeFile(
    path.join(outDir, 'yolo-seg', 'data.yaml'),
    `# Written by VERI-ETIKETLEME. Add path, train and val (your image folders) before training.\nnc: ${classes.length}\nnames:${yamlNames ? `\n${yamlNames}` : ' {}'}\n`,
    'utf8',
  );

  return {
    outDir,
    masks,
    annotations: cocoAnns.length,
    yoloFiles,
    skipped,
    warnings,
  };
}
