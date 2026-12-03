// Driving-LiDAR point cloud conversion (.bin, .npy, .pcd, .ply) through one columnar intermediate model:
// one reader per format fills a Cloud, one writer per format writes it back. Chunked I/O through FileHandle
// (except PCD binary_compressed, which LZF-decompresses one block). No Electron imports, so Node tests run it.
//
// Cloud: { count: number, fields: Field[], dropped: string[], nonFinite: number, ignored: IgnoredFlag[] }
//   Field: { name: string, type: FieldType, data: TypedArray }  (x, y, z first; first intensity alias normalized)
import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

export const POINT_EXTENSIONS = ['.bin', '.npy', '.pcd', '.ply'];
export const TARGETS = ['bin', 'npy', 'pcd', 'ply'];
export const WARNINGS = [
  'fieldDropped', 'intensityFilled', 'nonFinite', 'typeNarrowed', 'elementsIgnored', 'organized', 'viewpoint', 'duplicateName',
];
const EXT_SET = new Set(POINT_EXTENSIONS), TARGET_SET = new Set(TARGETS);
const KNOWN_ERRORS = new Set(['PC_INVALID', 'PC_UNSUPPORTED', 'PC_BIN_SIZE', 'PC_TOO_LARGE']);
const INTENSITY_ALIASES = new Set(['intensity', 'i', 'reflectance', 'remission', 'scalar_intensity']);
const DEFAULT_CHUNK = 16 * 1024 * 1024, HEAD_MAX = 1024 * 1024;
const IDENTITY_VP = [0, 0, 0, 1, 0, 0, 0], SPECIAL_NUM = /^([+-]?)(nan|inf|infinity)$/i;
const NPY_MAGIC = Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]); // \x93NUMPY
const F32_BUF = new ArrayBuffer(4), F32_VIEW = new Float32Array(F32_BUF), U32_VIEW = new Uint32Array(F32_BUF);
/** @param {number} v */
const floatBits = (v) => ((F32_VIEW[0] = v), U32_VIEW[0]);

/** @typedef {import('node:fs/promises').FileHandle} FH */
/** @typedef {'int8' | 'uint8' | 'int16' | 'uint16' | 'int32' | 'uint32' | 'float32' | 'float64'} FieldType */
/** @typedef {Int8Array | Uint8Array | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array} TypedArray */
/** @typedef {'elements' | 'organized' | 'viewpoint'} IgnoredFlag */
/** @typedef {{ name: string, type: FieldType, data: TypedArray }} Field */
/** @typedef {{ count: number, fields: Field[], dropped: string[], nonFinite: number, ignored: IgnoredFlag[] }} Cloud */
/** @typedef {{ frames: number, points: number, fields: string[], dropped: string[], warnings: Record<string, number> }} Summary */
/** @typedef {{ Ctor: new (n: number) => TypedArray, size: number, pcd: 'I' | 'U' | 'F', ply: string,
 *   get: (dv: DataView, o: number, le: boolean) => number, set: (dv: DataView, o: number, v: number) => void }} TypeInfo */

/** @type {Record<FieldType, TypeInfo>} */
const TYPES = {
  int8:    { Ctor: Int8Array,    size: 1, pcd: 'I', ply: 'char',   get: (d, o) => d.getInt8(o),          set: (d, o, v) => d.setInt8(o, v) },
  uint8:   { Ctor: Uint8Array,   size: 1, pcd: 'U', ply: 'uchar',  get: (d, o) => d.getUint8(o),         set: (d, o, v) => d.setUint8(o, v) },
  int16:   { Ctor: Int16Array,   size: 2, pcd: 'I', ply: 'short',  get: (d, o, l) => d.getInt16(o, l),   set: (d, o, v) => d.setInt16(o, v, true) },
  uint16:  { Ctor: Uint16Array,  size: 2, pcd: 'U', ply: 'ushort', get: (d, o, l) => d.getUint16(o, l),  set: (d, o, v) => d.setUint16(o, v, true) },
  int32:   { Ctor: Int32Array,   size: 4, pcd: 'I', ply: 'int',    get: (d, o, l) => d.getInt32(o, l),   set: (d, o, v) => d.setInt32(o, v, true) },
  uint32:  { Ctor: Uint32Array,  size: 4, pcd: 'U', ply: 'uint',   get: (d, o, l) => d.getUint32(o, l),  set: (d, o, v) => d.setUint32(o, v, true) },
  float32: { Ctor: Float32Array, size: 4, pcd: 'F', ply: 'float',  get: (d, o, l) => d.getFloat32(o, l), set: (d, o, v) => d.setFloat32(o, v, true) },
  float64: { Ctor: Float64Array, size: 8, pcd: 'F', ply: 'double', get: (d, o, l) => d.getFloat64(o, l), set: (d, o, v) => d.setFloat64(o, v, true) },
};
/** @type {Record<string, FieldType>} */
const PCD_TYPE = { I1: 'int8', U1: 'uint8', I2: 'int16', U2: 'uint16', I4: 'int32', U4: 'uint32', F4: 'float32', F8: 'float64' };
/** @type {Record<string, FieldType>} */
const PLY_TYPE = {
  char: 'int8', int8: 'int8', uchar: 'uint8', uint8: 'uint8', short: 'int16', int16: 'int16', ushort: 'uint16', uint16: 'uint16',
  int: 'int32', int32: 'int32', uint: 'uint32', uint32: 'uint32', float: 'float32', float32: 'float32', double: 'float64', float64: 'float64',
};
/** @returns {Record<string, number>} */
const newWarnings = () => Object.fromEntries(WARNINGS.map((w) => [w, 0]));
/** @param {AbortSignal | undefined} signal */
const checkAbort = (signal) => { if (signal?.aborted) throw new Error('CANCELLED'); };
/** @param {string[]} names */
const hasXYZ = (names) => { const s = new Set(names.map((n) => n.toLowerCase())); return s.has('x') && s.has('y') && s.has('z'); };

/** Output stem: strips a trailing '.pcd.bin' (case-insensitive, nuScenes), else the last extension. @param {string} file */
export function outputBase(file) {
  const base = path.basename(file);
  return /\.pcd\.bin$/i.test(base) ? base.slice(0, -8) : path.parse(base).name;
}

/** Regular point cloud files directly in `dir` (no subfolders), absolute paths sorted by name. @param {string} dir */
export async function listPointClouds(dir) {
  const abs = path.resolve(dir);
  const names = (await readdir(abs, { withFileTypes: true }))
    .filter((e) => e.isFile() && EXT_SET.has(path.extname(e.name).toLowerCase()))
    .map((e) => e.name).sort();
  return names.map((n) => path.join(abs, n));
}

/** LZF decompression (liblzf lzf_d.c). Any bounds error or final length mismatch throws PC_INVALID.
 * @param {Uint8Array} input @param {number} outLength */
export function lzfDecompress(input, outLength) {
  if (!Number.isInteger(outLength) || outLength < 0) throw new Error('PC_INVALID');
  const out = new Uint8Array(outLength);
  let ip = 0, op = 0;
  while (ip < input.length) {
    const ctrl = input[ip++];
    if (ctrl < 32) {
      const lit = ctrl + 1;
      if (ip + lit > input.length || op + lit > outLength) throw new Error('PC_INVALID');
      out.set(input.subarray(ip, ip + lit), op);
      ip += lit; op += lit;
    } else {
      let len = ctrl >> 5, ref = op - ((ctrl & 0x1f) << 8) - 1;
      if (len === 7) { if (ip >= input.length) throw new Error('PC_INVALID'); len += input[ip++]; }
      if (ip >= input.length) throw new Error('PC_INVALID');
      ref -= input[ip++];
      len += 2;
      if (ref < 0 || op + len > outLength) throw new Error('PC_INVALID');
      for (let k = 0; k < len; k++) out[op++] = out[ref++]; // byte-by-byte: source and target may overlap
    }
  }
  if (op !== outLength) throw new Error('PC_INVALID');
  return out;
}

/** @param {string} tok */
function parseToken(tok) {
  const n = Number(tok);
  if (!Number.isNaN(n)) return n;
  const m = tok.match(SPECIAL_NUM);
  if (!m) throw new Error('PC_INVALID');
  return m[2].toLowerCase() === 'nan' ? NaN : m[1] === '-' ? -Infinity : Infinity;
}

/** @param {FH} fh @param {number} offset @param {number} len @param {AbortSignal | undefined} [signal] */
async function readExact(fh, offset, len, signal) {
  const buf = Buffer.allocUnsafe(len);
  for (let got = 0; got < len; ) {
    checkAbort(signal);
    const { bytesRead } = await fh.read(buf, got, len - got, offset + got);
    if (bytesRead === 0) throw new Error('PC_INVALID');
    got += bytesRead;
  }
  return buf;
}

/** @param {FH} fh @param {Buffer} buf @param {number} len */
async function writeAll(fh, buf, len) {
  for (let off = 0; off < len; ) off += (await fh.write(buf, off, len - off)).bytesWritten;
}

/** Scans latin1 lines from `head` until `onLine` returns true; returns byte offset right after '\n', or -1.
 * @param {Buffer} head @param {number} fileSize @param {(line: string) => boolean} onLine */
function scanHeader(head, fileSize, onLine) {
  for (let pos = 0; pos < head.length; ) {
    const nl = head.indexOf(0x0a, pos);
    if (nl < 0 && head.length < fileSize) return -1;
    const line = head.toString('latin1', pos, nl < 0 ? head.length : nl).replaceAll('\r', '');
    pos = nl < 0 ? head.length : nl + 1;
    if (onLine(line)) return pos;
  }
  return -1;
}

/** Reads `count` fixed-size binary records in chunks, carrying partial records across chunk borders.
 * @param {FH} fh @param {number} offset @param {number} count @param {number} recBytes @param {number} chunkBytes
 * @param {AbortSignal | undefined} signal @param {((bytes: number) => void) | undefined} onBytes
 * @param {(dv: DataView, recs: number, startIdx: number) => void} onBatch */
async function readBinaryRecords(fh, offset, count, recBytes, chunkBytes, signal, onBytes, onBatch) {
  if (count === 0) return;
  const total = count * recBytes, readSize = Math.max(1, Math.floor(chunkBytes));
  const buf = Buffer.allocUnsafe(recBytes + Math.min(readSize, total));
  for (let carry = 0, pos = offset, rem = total, idx = 0; idx < count; ) {
    checkAbort(signal);
    const { bytesRead } = await fh.read(buf, carry, Math.min(readSize, rem), pos);
    if (bytesRead === 0) throw new Error('PC_INVALID');
    pos += bytesRead; rem -= bytesRead; onBytes?.(pos);
    const avail = carry + bytesRead, recs = Math.floor(avail / recBytes);
    if (recs > 0) { onBatch(new DataView(buf.buffer, buf.byteOffset, recs * recBytes), recs, idx); idx += recs; }
    carry = avail - recs * recBytes;
    if (carry > 0) buf.copy(buf, 0, recs * recBytes, avail);
  }
}

/** Reads `count` non-blank ASCII point lines in chunks, carrying at most one partial line between chunks.
 * @param {FH} fh @param {number} offset @param {number} count @param {number} tokCount @param {number} chunkBytes
 * @param {AbortSignal | undefined} signal @param {((bytes: number) => void) | undefined} onBytes
 * @param {(tokens: string[], row: number) => void} onRow */
async function readAsciiRecords(fh, offset, count, tokCount, chunkBytes, signal, onBytes, onRow) {
  if (count === 0) return;
  const readSize = Math.max(1, Math.floor(chunkBytes)), buf = Buffer.allocUnsafe(readSize);
  let carry = '', pos = offset, row = 0;
  /** @param {string} raw */
  const handle = (raw) => {
    const trimmed = raw.replaceAll('\r', '').trim();
    if (!trimmed) return;
    const tokens = trimmed.split(/\s+/);
    if (tokens.length !== tokCount) throw new Error('PC_INVALID');
    onRow(tokens, row++);
  };
  while (row < count) {
    checkAbort(signal);
    const { bytesRead } = await fh.read(buf, 0, readSize, pos);
    if (bytesRead === 0) break;
    pos += bytesRead; onBytes?.(pos);
    const lines = (carry + buf.toString('latin1', 0, bytesRead)).split('\n');
    carry = lines.pop() ?? '';
    for (const line of lines) { handle(line); if (row === count) break; }
  }
  if (row < count && carry) handle(carry);
  if (row < count) throw new Error('PC_INVALID');
}

/** Reorders x, y, z first, normalizes intensity (preferring an exact 'intensity' field over aliases), and drops points with non-finite x, y or z unless keepNonFinite is true.
 * @param {Field[]} raw @param {number} count @param {string[]} dropped @param {IgnoredFlag[]} ignored @param {boolean} [keepNonFinite] @returns {Cloud} */
function finalizeCloud(raw, count, dropped, ignored, keepNonFinite = false) {
  const xi = raw.findIndex((f) => f.name.toLowerCase() === 'x');
  const yi = raw.findIndex((f) => f.name.toLowerCase() === 'y');
  const zi = raw.findIndex((f) => f.name.toLowerCase() === 'z');
  if (xi < 0 || yi < 0 || zi < 0) throw new Error('PC_UNSUPPORTED');
  /** @type {Field[]} */
  const fields = [{ ...raw[xi], name: 'x' }, { ...raw[yi], name: 'y' }, { ...raw[zi], name: 'z' }];
  const exactInt = raw.findIndex((f) => f.name.toLowerCase() === 'intensity');
  const intIdx = exactInt >= 0 ? exactInt : raw.findIndex((f) => INTENSITY_ALIASES.has(f.name.toLowerCase()));
  for (let k = 0; k < raw.length; k++) {
    if (k === xi || k === yi || k === zi) continue;
    const f = raw[k];
    fields.push(k === intIdx ? { ...f, name: 'intensity' } : f);
  }
  const xd = fields[0].data, yd = fields[1].data, zd = fields[2].data;
  let kept = 0;
  for (let i = 0; i < count; i++) if (Number.isFinite(xd[i]) && Number.isFinite(yd[i]) && Number.isFinite(zd[i])) kept++;
  if (!keepNonFinite && kept < count) {
    for (const f of fields) {
      const dst = new TYPES[f.type].Ctor(kept), src = f.data;
      for (let i = 0, w = 0; i < count; i++) if (Number.isFinite(xd[i]) && Number.isFinite(yd[i]) && Number.isFinite(zd[i])) dst[w++] = src[i];
      f.data = dst;
    }
  }
  return { count: keepNonFinite ? count : kept, fields, dropped, nonFinite: count - kept, ignored };
}

/** Shared reader for flat little-endian numeric matrices (.bin and .npy).
 * @param {FH} fh @param {number} offset @param {number} count @param {FieldType} type @param {string[]} names
 * @param {number} chunkBytes @param {AbortSignal | undefined} signal @param {((bytes: number) => void) | undefined} onBytes @param {boolean} keepNonFinite */
async function readMatrix(fh, offset, count, type, names, chunkBytes, signal, onBytes, keepNonFinite) {
  const { Ctor, size: sz, get } = TYPES[type], cols = names.length, recBytes = cols * sz;
  /** @type {Field[]} */
  const fields = names.map((name) => ({ name, type, data: new Ctor(count) }));
  await readBinaryRecords(fh, offset, count, recBytes, chunkBytes, signal, onBytes, (dv, recs, start) => {
    for (let r = 0; r < recs; r++) {
      const base = r * recBytes, idx = start + r;
      for (let c = 0; c < cols; c++) fields[c].data[idx] = get(dv, base + c * sz, true);
    }
  });
  return finalizeCloud(fields, count, [], [], keepNonFinite);
}

/** @param {FH} fh @param {number} size @param {number} chunkBytes @param {AbortSignal | undefined} signal @param {((bytes: number) => void) | undefined} onBytes @param {boolean} keepNonFinite */
async function readNpy(fh, size, chunkBytes, signal, onBytes, keepNonFinite) {
  const head = await readExact(fh, 0, Math.min(size, HEAD_MAX), signal);
  if (head.length < 10 || !head.subarray(0, 6).equals(NPY_MAGIC) || head[6] === 0) throw new Error('PC_INVALID');
  const major = head[6];
  if (major > 3) throw new Error('PC_UNSUPPORTED');
  if (major > 1 && head.length < 12) throw new Error('PC_INVALID');
  const hStart = major === 1 ? 10 : 12;
  const dataOffset = hStart + (major === 1 ? head.readUInt16LE(8) : head.readUInt32LE(8));
  if (dataOffset > head.length || dataOffset > size) throw new Error('PC_INVALID');
  const body = head.toString(major === 3 ? 'utf8' : 'latin1', hStart, dataOffset).trim().match(/^\{([^{}]*)\}$/)?.[1];
  if (body === undefined) throw new Error('PC_INVALID');
  if (/['"]descr['"]\s*:\s*\[/.test(body)) throw new Error('PC_UNSUPPORTED');
  const descr = body.match(/['"]descr['"]\s*:\s*['"]([^'"]+)['"]/)?.[1];
  const fortran = body.match(/['"]fortran_order['"]\s*:\s*(True|False)\b/)?.[1];
  const shapeRaw = body.match(/['"]shape['"]\s*:\s*\(([^()]*)\)/)?.[1];
  if (!descr || !fortran || shapeRaw === undefined) throw new Error('PC_INVALID');
  const dims = shapeRaw.trim() ? shapeRaw.trim().replace(/,$/, '').split(',').map((s) => s.trim()) : [];
  if (!dims.every((d) => /^\d+L?$/.test(d))) throw new Error('PC_INVALID');
  const nums = dims.map((d) => Number(d.replace(/L$/, '')));
  if ((descr !== '<f4' && descr !== '<f8') || fortran !== 'False' || nums.length !== 2 || nums[1] < 3) throw new Error('PC_UNSUPPORTED');
  /** @type {FieldType} */
  const type = descr === '<f4' ? 'float32' : 'float64';
  if (size !== dataOffset + nums[0] * nums[1] * TYPES[type].size) throw new Error('PC_INVALID');
  onBytes?.(dataOffset);
  return readMatrix(fh, dataOffset, nums[0], type, Array.from({ length: nums[1] }, (_, c) => ['x', 'y', 'z', 'intensity'][c] ?? `col${c}`), chunkBytes, signal, onBytes, keepNonFinite);
}

/** @param {FH} fh @param {number} size @param {number} chunkBytes @param {AbortSignal | undefined} signal @param {((bytes: number) => void) | undefined} onBytes @param {boolean} keepNonFinite */
async function readPcd(fh, size, chunkBytes, signal, onBytes, keepNonFinite) {
  const head = await readExact(fh, 0, Math.min(size, HEAD_MAX), signal);
  /** @type {Record<string, string[]>} */
  const meta = {};
  const dataOffset = scanHeader(head, size, (line) => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return false;
    const [key, ...vals] = t.split(/\s+/), upper = key.toUpperCase();
    meta[upper] = vals;
    return upper === 'DATA';
  });
  if (dataOffset < 0 || !meta.FIELDS?.length || !meta.SIZE || !meta.TYPE || !meta.WIDTH || !meta.HEIGHT || meta.DATA?.length !== 1)
    throw new Error('PC_INVALID');
  const n = meta.FIELDS.length, countsRaw = meta.COUNT ?? new Array(n).fill('1');
  if (meta.SIZE.length !== n || meta.TYPE.length !== n || countsRaw.length !== n) throw new Error('PC_INVALID');
  const posInt = (/** @type {string} */ v) => (/^[1-9]\d*$/.test(v) ? Number(v) : -1);
  const nonNeg = (/** @type {string[]} */ a) => (a.length === 1 && /^\d+$/.test(a[0]) ? Number(a[0]) : -1);
  const sizes = meta.SIZE.map(posInt), counts = countsRaw.map(posInt), width = nonNeg(meta.WIDTH), height = nonNeg(meta.HEIGHT);
  if (sizes.some((s) => s < 0) || counts.some((c) => c < 0) || width < 0 || height < 0) throw new Error('PC_INVALID');
  const count = width * height;
  if (meta.POINTS && nonNeg(meta.POINTS) !== count) throw new Error('PC_INVALID');
  /** @type {IgnoredFlag[]} */
  const ignored = height > 1 ? ['organized'] : [];
  if (meta.VIEWPOINT) {
    const vp = meta.VIEWPOINT.length === 7 ? meta.VIEWPOINT.map(Number) : [NaN];
    if (vp.some((v) => !Number.isFinite(v))) throw new Error('PC_INVALID');
    if (vp.some((v, k) => v !== IDENTITY_VP[k])) ignored.push('viewpoint');
  }
  const mode = meta.DATA[0];
  if (mode !== 'ascii' && mode !== 'binary' && mode !== 'binary_compressed') throw new Error('PC_UNSUPPORTED');

  /** @type {{ kind: 'scalar' | 'rgb' | 'rgba', name: string, tc: string, sz: number, offset: number, tok: number, ft?: FieldType }[]} */
  const specs = [];
  /** @type {string[]} */
  const dropped = [], outNames = [];
  let recBytes = 0, tokTotal = 0;
  for (let k = 0; k < n; k++) {
    const name = meta.FIELDS[k], sz = sizes[k], tc = meta.TYPE[k], cnt = counts[k];
    if (tc !== 'I' && tc !== 'U' && tc !== 'F') throw new Error('PC_INVALID');
    if (name === '_') {
      // padding occupies bytes and tokens but is skipped silently
    } else if (cnt > 1) {
      if (!PCD_TYPE[tc + sz] && !((tc === 'I' || tc === 'U') && sz === 8)) throw new Error('PC_INVALID');
      dropped.push(name);
    } else if ((name === 'rgb' || name === 'rgba') && sz === 4) {
      specs.push({ kind: name, name, tc, sz, offset: recBytes, tok: tokTotal });
      outNames.push('red', 'green', 'blue', ...(name === 'rgba' ? ['alpha'] : []));
    } else {
      if ((tc === 'I' || tc === 'U') && sz === 8) throw new Error('PC_UNSUPPORTED');
      const ft = PCD_TYPE[tc + sz];
      if (!ft) throw new Error('PC_INVALID');
      specs.push({ kind: 'scalar', name, tc, sz, offset: recBytes, tok: tokTotal, ft });
      outNames.push(name);
    }
    recBytes += sz * cnt; tokTotal += cnt;
  }
  if (!hasXYZ(outNames)) throw new Error('PC_UNSUPPORTED');
  if (mode === 'binary' && dataOffset + count * recBytes > size) throw new Error('PC_INVALID');
  if (mode === 'ascii' && count > 0 && size - dataOffset < count * tokTotal * 2 - 1) throw new Error('PC_INVALID');

  /** @type {Uint8Array | null} */
  let rawComp = null;
  if (mode === 'binary_compressed') {
    if (dataOffset + 8 > size) throw new Error('PC_INVALID');
    const hdr = await readExact(fh, dataOffset, 8, signal);
    const compSize = hdr.readUInt32LE(0), uncompSize = hdr.readUInt32LE(4);
    if (uncompSize !== count * recBytes || dataOffset + 8 + compSize > size) throw new Error('PC_INVALID');
    const comp = await readExact(fh, dataOffset + 8, compSize, signal);
    onBytes?.(dataOffset + 8 + compSize);
    checkAbort(signal);
    rawComp = lzfDecompress(comp, uncompSize);
  }
  /** @type {Field[]} */
  const fields = [];
  const active = specs.map((s) => {
    if (s.kind === 'scalar' && s.ft) {
      const info = TYPES[s.ft], d = new info.Ctor(count);
      fields.push({ name: s.name, type: s.ft, data: d });
      return {
        offset: s.offset, tok: s.tok, sz: s.sz,
        bin: (/** @type {DataView} */ dv, /** @type {number} */ o, /** @type {number} */ row) => { d[row] = info.get(dv, o, true); },
        asc: (/** @type {number} */ v, /** @type {number} */ row) => { d[row] = v; },
      };
    }
    const r = new Uint8Array(count), g = new Uint8Array(count), b = new Uint8Array(count);
    const a = s.kind === 'rgba' ? new Uint8Array(count) : null;
    fields.push({ name: 'red', type: 'uint8', data: r }, { name: 'green', type: 'uint8', data: g }, { name: 'blue', type: 'uint8', data: b });
    if (a) fields.push({ name: 'alpha', type: 'uint8', data: a });
    /** @param {number} u @param {number} row */
    const put = (u, row) => { r[row] = (u >>> 16) & 0xff; g[row] = (u >>> 8) & 0xff; b[row] = u & 0xff; if (a) a[row] = (u >>> 24) & 0xff; };
    return {
      offset: s.offset, tok: s.tok, sz: 4,
      bin: (/** @type {DataView} */ dv, /** @type {number} */ o, /** @type {number} */ row) => put(dv.getUint32(o, true), row),
      asc: (/** @type {number} */ v, /** @type {number} */ row) => put(s.tc === 'F' ? floatBits(v) : v >>> 0, row),
    };
  });
  if (rawComp) {
    const dv = new DataView(rawComp.buffer, rawComp.byteOffset, rawComp.byteLength);
    for (const p of active) {
      const base = p.offset * count; // field-major: preceding fields occupy p.offset bytes per point
      for (let i = 0; i < count; i++) p.bin(dv, base + i * p.sz, i);
    }
  } else if (mode === 'ascii') {
    onBytes?.(dataOffset);
    await readAsciiRecords(fh, dataOffset, count, tokTotal, chunkBytes, signal, onBytes, (tokens, row) => {
      const vals = tokens.map(parseToken);
      for (const p of active) p.asc(vals[p.tok], row);
    });
  } else {
    onBytes?.(dataOffset);
    await readBinaryRecords(fh, dataOffset, count, recBytes, chunkBytes, signal, onBytes, (dv, recs, start) => {
      for (let r = 0; r < recs; r++) for (const p of active) p.bin(dv, r * recBytes + p.offset, start + r);
    });
  }
  return finalizeCloud(fields, count, dropped, ignored, keepNonFinite);
}

/** @param {FH} fh @param {number} size @param {number} chunkBytes @param {AbortSignal | undefined} signal @param {((bytes: number) => void) | undefined} onBytes @param {boolean} keepNonFinite */
async function readPly(fh, size, chunkBytes, signal, onBytes, keepNonFinite) {
  const head = await readExact(fh, 0, Math.min(size, HEAD_MAX), signal);
  let first = true, format = '';
  /** @type {{ name: string, count: number, props: { name: string, type: FieldType }[], hasList: boolean }[]} */
  const elements = [];
  const dataOffset = scanHeader(head, size, (line) => {
    const t = line.trim();
    if (first) { first = false; if (t !== 'ply') throw new Error('PC_INVALID'); return false; }
    if (!t) return false;
    const tok = t.split(/\s+/);
    if (tok[0] === 'end_header' && tok.length === 1) return true;
    if (tok[0] === 'comment' || tok[0] === 'obj_info') return false;
    if (tok[0] === 'format') {
      if (format || tok.length !== 3 || tok[2] !== '1.0' || !['ascii', 'binary_little_endian', 'binary_big_endian'].includes(tok[1]))
        throw new Error('PC_INVALID');
      format = tok[1];
    } else if (tok[0] === 'element') {
      if (tok.length !== 3 || !/^\d+$/.test(tok[2])) throw new Error('PC_INVALID');
      elements.push({ name: tok[1], count: Number(tok[2]), props: [], hasList: false });
    } else if (tok[0] === 'property') {
      const cur = elements[elements.length - 1];
      if (!cur) throw new Error('PC_INVALID');
      if (tok[1] === 'list') {
        if (tok.length !== 5 || !PLY_TYPE[tok[2]] || !PLY_TYPE[tok[3]]) throw new Error('PC_INVALID');
        cur.hasList = true;
      } else {
        const ft = tok.length === 3 ? PLY_TYPE[tok[1]] : undefined;
        if (!ft) throw new Error('PC_INVALID');
        cur.props.push({ name: tok[2], type: ft });
      }
    } else throw new Error('PC_INVALID');
    return false;
  });
  if (dataOffset < 0 || !format) throw new Error('PC_INVALID');
  const vertex = elements[0];
  if (!vertex || vertex.name !== 'vertex' || vertex.hasList || !hasXYZ(vertex.props.map((p) => p.name))) throw new Error('PC_UNSUPPORTED');
  /** @type {IgnoredFlag[]} */
  const ignored = elements.slice(1).some((e) => e.count > 0) ? ['elements'] : [];
  const count = vertex.count;
  let recBytes = 0;
  const offsets = vertex.props.map((p) => { const o = recBytes; recBytes += TYPES[p.type].size; return o; });
  if (format !== 'ascii' && dataOffset + count * recBytes > size) throw new Error('PC_INVALID');
  if (format === 'ascii' && count > 0 && size - dataOffset < count * vertex.props.length * 2 - 1) throw new Error('PC_INVALID');
  /** @type {Field[]} */
  const fields = vertex.props.map((p) => ({ name: p.name, type: p.type, data: new TYPES[p.type].Ctor(count) }));
  onBytes?.(dataOffset);
  if (format === 'ascii') {
    await readAsciiRecords(fh, dataOffset, count, fields.length, chunkBytes, signal, onBytes, (tokens, row) => {
      for (let k = 0; k < fields.length; k++) fields[k].data[row] = parseToken(tokens[k]);
    });
  } else {
    const le = format === 'binary_little_endian', getters = fields.map((f) => TYPES[f.type].get);
    await readBinaryRecords(fh, dataOffset, count, recBytes, chunkBytes, signal, onBytes, (dv, recs, start) => {
      for (let r = 0; r < recs; r++) {
        const base = r * recBytes, row = start + r;
        for (let k = 0; k < fields.length; k++) fields[k].data[row] = getters[k](dv, base + offsets[k], le);
      }
    });
  }
  return finalizeCloud(fields, count, [], ignored, keepNonFinite);
}

/** Reads a point cloud frame (.bin, .npy, .pcd, .ply) into the intermediate model.
 * @param {string} file @param {{ binColumns?: 4 | 5, chunkBytes?: number, keepNonFinite?: boolean, signal?: AbortSignal, onBytes?: (bytes: number) => void }} [options]
 * @returns {Promise<Cloud>} */
export async function readPointCloud(file, { binColumns = 4, chunkBytes = DEFAULT_CHUNK, keepNonFinite = false, signal, onBytes } = {}) {
  checkAbort(signal);
  const ext = path.extname(file).toLowerCase();
  if (!EXT_SET.has(ext)) throw new Error('PC_UNSUPPORTED');
  const fh = await open(file, 'r');
  try {
    const { size } = await fh.stat();
    if (ext === '.bin') {
      if (binColumns !== 4 && binColumns !== 5) throw new Error('PC_UNSUPPORTED');
      if (size % (binColumns * 4) !== 0) throw new Error('PC_BIN_SIZE');
      const names = binColumns === 5 ? ['x', 'y', 'z', 'intensity', 'ring'] : ['x', 'y', 'z', 'intensity'];
      return await readMatrix(fh, 0, size / (binColumns * 4), 'float32', names, chunkBytes, signal, onBytes, keepNonFinite);
    }
    if (ext === '.npy') return await readNpy(fh, size, chunkBytes, signal, onBytes, keepNonFinite);
    if (ext === '.pcd') return await readPcd(fh, size, chunkBytes, signal, onBytes, keepNonFinite);
    return await readPly(fh, size, chunkBytes, signal, onBytes, keepNonFinite);
  } catch (err) {
    if (err instanceof RangeError) throw new Error('PC_TOO_LARGE');
    throw err;
  } finally {
    await fh.close();
  }
}

/** Writes `cloud` as .bin, .npy, PCD binary or PLY binary without overwriting existing files ('wx').
 * @param {Cloud} cloud @param {string} file @param {string} target @param {{ chunkBytes?: number, signal?: AbortSignal }} [options] */
export async function writePointCloud(cloud, file, target, { chunkBytes = DEFAULT_CHUNK, signal } = {}) {
  if (!TARGET_SET.has(target)) throw new Error('PC_FAILED');
  checkAbort(signal);
  const fh = await open(file, 'wx');
  try {
    const n = cloud.count;
    let headerBuf = Buffer.alloc(0), intensityFilled = false, narrowed = false;
    /** @type {string[]} */
    let dropped = [];
    /** @type {{ name: string, size: number, write: (dv: DataView, o: number, i: number) => void }[]} */
    let cols = [];
    /** @param {Field} f */
    const scalarCol = (f) => { const info = TYPES[f.type], d = f.data; return { name: f.name, size: info.size, write: (/** @type {DataView} */ dv, /** @type {number} */ o, /** @type {number} */ i) => info.set(dv, o, d[i]) }; };
    if (target === 'bin' || target === 'npy') {
      const fx = cloud.fields.find((f) => f.name === 'x'), fy = cloud.fields.find((f) => f.name === 'y'), fz = cloud.fields.find((f) => f.name === 'z');
      if (!fx || !fy || !fz) throw new Error('PC_UNSUPPORTED');
      const fi = cloud.fields.find((f) => f.name === 'intensity');
      intensityFilled = !fi;
      dropped = cloud.fields.filter((f) => f !== fx && f !== fy && f !== fz && f !== fi).map((f) => f.name);
      /** @param {string} name @param {TypedArray | undefined} d */
      const f32 = (name, d) => ({
        name, size: 4,
        write: (/** @type {DataView} */ dv, /** @type {number} */ o, /** @type {number} */ i) => {
          const v = d ? d[i] : 0;
          if (!narrowed && d && !Object.is(Math.fround(v), v)) narrowed = true;
          dv.setFloat32(o, v, true);
        },
      });
      cols = [f32('x', fx.data), f32('y', fy.data), f32('z', fz.data), f32('intensity', fi?.data)];
      if (target === 'npy') {
        const dict = `{'descr': '<f4', 'fortran_order': False, 'shape': (${n}, 4), }`;
        const hLen = Math.ceil((10 + dict.length + 1) / 64) * 64 - 10;
        headerBuf = Buffer.allocUnsafe(10 + hLen);
        NPY_MAGIC.copy(headerBuf, 0);
        headerBuf[6] = 1; headerBuf[7] = 0;
        headerBuf.writeUInt16LE(hLen, 8);
        headerBuf.write(dict + ' '.repeat(hLen - dict.length - 1) + '\n', 10, 'latin1');
      }
    } else if (target === 'pcd') {
      const fr = cloud.fields.find((f) => f.name === 'red' && f.type === 'uint8');
      const fg = cloud.fields.find((f) => f.name === 'green' && f.type === 'uint8');
      const fb = cloud.fields.find((f) => f.name === 'blue' && f.type === 'uint8');
      const fa = fr && fg && fb ? cloud.fields.find((f) => f.name === 'alpha' && f.type === 'uint8') : undefined;
      /** @type {string[]} */
      const pcdTypes = [];
      for (const f of cloud.fields) {
        if (fr && fg && fb && (f === fg || f === fb || f === fa)) continue;
        if (fr && fg && fb && f === fr) {
          const rd = fr.data, gd = fg.data, bd = fb.data, ad = fa?.data;
          pcdTypes.push(fa ? 'U' : 'F');
          cols.push({
            name: fa ? 'rgba' : 'rgb', size: 4,
            write: (dv, o, i) => dv.setUint32(o, (((ad ? ad[i] : 0) << 24) | (rd[i] << 16) | (gd[i] << 8) | bd[i]) >>> 0, true),
          });
        } else { pcdTypes.push(TYPES[f.type].pcd); cols.push(scalarCol(f)); }
      }
      headerBuf = Buffer.from([
        '# .PCD v0.7 - Point Cloud Data file format', 'VERSION 0.7', `FIELDS ${cols.map((c) => c.name).join(' ')}`,
        `SIZE ${cols.map((c) => c.size).join(' ')}`, `TYPE ${pcdTypes.join(' ')}`, `COUNT ${cols.map(() => '1').join(' ')}`,
        `WIDTH ${n}`, 'HEIGHT 1', 'VIEWPOINT 0 0 0 1 0 0 0', `POINTS ${n}`, 'DATA binary',
      ].join('\n') + '\n', 'latin1');
    } else {
      cols = cloud.fields.map(scalarCol);
      headerBuf = Buffer.from([
        'ply', 'format binary_little_endian 1.0', `element vertex ${n}`,
        ...cloud.fields.map((f) => `property ${TYPES[f.type].ply} ${f.name}`), 'end_header',
      ].join('\n') + '\n', 'latin1');
    }
    if (headerBuf.length) await writeAll(fh, headerBuf, headerBuf.length);
    let recBytes = 0;
    const offsets = cols.map((c) => { const o = recBytes; recBytes += c.size; return o; });
    const perChunk = Math.max(1, Math.floor(chunkBytes / Math.max(1, recBytes)));
    const buf = Buffer.allocUnsafe(Math.min(n, perChunk) * recBytes);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let start = 0; start < n; start += perChunk) {
      checkAbort(signal);
      const batch = Math.min(perChunk, n - start);
      for (let r = 0; r < batch; r++) {
        const base = r * recBytes, idx = start + r;
        for (let c = 0; c < cols.length; c++) cols[c].write(dv, base + offsets[c], idx);
      }
      await writeAll(fh, buf, batch * recBytes);
    }
    return { fields: cols.map((c) => c.name), dropped, intensityFilled, narrowed };
  } catch (err) {
    if (err instanceof RangeError) throw new Error('PC_TOO_LARGE');
    throw err;
  } finally {
    await fh.close();
  }
}

/** Converts point cloud files one frame at a time into `outDir`, throttling progress to at most every 100 ms.
 * @param {string[]} files @param {string} outDir
 * @param {{ target: string, binColumns?: 4 | 5, chunkBytes?: number, signal?: AbortSignal,
 *   onProgress?: (doneBytes: number, totalBytes: number) => void }} options @returns {Promise<Summary>} */
export async function convertPointClouds(files, outDir, { target, binColumns = 4, chunkBytes = DEFAULT_CHUNK, signal, onProgress }) {
  checkAbort(signal);
  if (!TARGET_SET.has(target)) throw new Error('PC_FAILED');
  /** @param {string} file @param {unknown} err */
  const wrapError = (file, err) => {
    if (signal?.aborted || (err instanceof Error && err.message === 'CANCELLED')) return new Error('CANCELLED');
    const code = err instanceof Error && KNOWN_ERRORS.has(err.message) ? err.message : 'PC_FAILED';
    return new Error(`${code}:${path.basename(file)}`);
  };
  /** @type {number[]} */
  const sizes = [];
  let totalBytes = 0;
  for (const file of files) {
    checkAbort(signal);
    try { const { size } = await stat(file); sizes.push(size); totalBytes += size; } catch (err) { throw wrapError(file, err); }
  }
  const warnings = newWarnings();
  /** @type {Set<string>} */
  const seen = new Set(), fieldUnion = new Set(), droppedUnion = new Set();
  let frames = 0, points = 0, doneBefore = 0, lastReport = -Infinity, lastSent = -1;
  /** @param {number} done */
  const report = (done) => {
    if (!onProgress) return;
    const now = performance.now();
    if (now - lastReport >= 100) { lastReport = now; lastSent = done; onProgress(done, totalBytes); }
  };
  for (let i = 0; i < files.length; i++) {
    checkAbort(signal);
    const file = files[i], fileSize = sizes[i], outName = `${outputBase(file)}.${target}`, key = outName.toLowerCase();
    if (seen.has(key)) {
      warnings.duplicateName++;
      doneBefore += fileSize;
      if (i + 1 < files.length) report(doneBefore);
      continue;
    }
    seen.add(key);
    try {
      const cloud = await readPointCloud(file, {
        binColumns, chunkBytes, signal, onBytes: (b) => report(doneBefore + Math.min(b, fileSize)),
      });
      const written = await writePointCloud(cloud, path.join(outDir, outName), target, { chunkBytes, signal });
      frames++;
      points += cloud.count;
      for (const f of written.fields) fieldUnion.add(f);
      for (const d of [...cloud.dropped, ...written.dropped]) droppedUnion.add(d);
      if (cloud.dropped.length || written.dropped.length) warnings.fieldDropped++;
      if (written.intensityFilled) warnings.intensityFilled++;
      warnings.nonFinite += cloud.nonFinite;
      if (written.narrowed) warnings.typeNarrowed++;
      if (cloud.ignored.includes('elements')) warnings.elementsIgnored++;
      if (cloud.ignored.includes('organized')) warnings.organized++;
      if (cloud.ignored.includes('viewpoint')) warnings.viewpoint++;
    } catch (err) {
      throw wrapError(file, err);
    }
    doneBefore += fileSize;
    if (i + 1 < files.length) report(doneBefore);
  }
  checkAbort(signal);
  if (lastSent !== totalBytes) onProgress?.(totalBytes, totalBytes);
  return { frames, points, fields: [...fieldUnion], dropped: [...droppedUnion], warnings };
}
