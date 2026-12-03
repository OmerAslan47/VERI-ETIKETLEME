// 3D mesh reader (PLY ascii/binary LE/BE, OBJ, STL binary/ASCII) and mesh sidecar I/O
// (<mesh full name>.mesh.json + <mesh full name>.facelabel). Electron-free, chunked I/O (no huge strings).
import { open, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  LIMITS,
  checkInstances,
  encodeLabelBinary,
  extractExtra,
  hasNonZeroLabel,
  isRecord,
  makeStamp,
  readLabelBinary,
  unchangedBinaryStamp,
  writeAtomic,
} from './pc3d.js';

export const MESH_FORMAT = 'veri-etiketleme-mesh';
export const MESH_VERSION = 1;
export const MAX_MESH_FACES = 5_000_000;
export const MAX_MESH_VERTICES = 20_000_000;

const DEFAULT_CHUNK = 4 * 1024 * 1024;
const HEAD_MAX = 1024 * 1024;
const OBJ_IGNORED = new Set(['vt', 'vn', 'o', 'g', 's', 'usemtl', 'mtllib', 'l', 'p']);
const MESH_TOP_KNOWN_KEYS = new Set(['format', 'version', 'faces', 'vertices', 'file', 'stamp', 'instances']);

/** @typedef {[number, number, number]} Vec3 */
/** @typedef {{
 *   vertexCount: number,
 *   faceCount: number,
 *   triangleCount: number,
 *   origin: Vec3,
 *   bounds: { min: Vec3, max: Vec3 },
 *   positions: Float32Array,
 *   colors: Uint8Array | null,
 *   faceStart: Uint32Array,
 *   faceVerts: Uint32Array,
 *   indices: Uint32Array,
 *   triFace: Uint32Array,
 *   warnings: string[],
 * }} MeshData */
/** @typedef {{
 *   instances: import('./pc3d.js').Pc3dInstance[],
 *   labels: Uint32Array | null,
 *   faceCount?: number,
 *   vertices?: number,
 * }} MeshEdit */

/** @typedef {'char' | 'uchar' | 'short' | 'ushort' | 'int' | 'uint' | 'float' | 'double'} PlyType */
/** @type {Record<string, PlyType>} */
const PLY_TYPE_ALIAS = {
  char: 'char', int8: 'char',
  uchar: 'uchar', uint8: 'uchar',
  short: 'short', int16: 'short',
  ushort: 'ushort', uint16: 'ushort',
  int: 'int', int32: 'int',
  uint: 'uint', uint32: 'uint',
  float: 'float', float32: 'float',
  double: 'double', float64: 'double',
};
const PLY_INT_TYPES = new Set(['char', 'uchar', 'short', 'ushort', 'int', 'uint']);
/** @type {Record<PlyType, { size: number, get: (dv: DataView, o: number, le: boolean) => number }>} */
const PLY_READERS = {
  char:   { size: 1, get: (d, o) => d.getInt8(o) },
  uchar:  { size: 1, get: (d, o) => d.getUint8(o) },
  short:  { size: 2, get: (d, o, l) => d.getInt16(o, l) },
  ushort: { size: 2, get: (d, o, l) => d.getUint16(o, l) },
  int:    { size: 4, get: (d, o, l) => d.getInt32(o, l) },
  uint:   { size: 4, get: (d, o, l) => d.getUint32(o, l) },
  float:  { size: 4, get: (d, o, l) => d.getFloat32(o, l) },
  double: { size: 8, get: (d, o, l) => d.getFloat64(o, l) },
};

/** @param {string} file */
export const meshJsonPath = (file) => `${file}.mesh.json`;
/** @param {string} file */
export const meshLabelPath = (file) => `${file}.facelabel`;

/** @param {AbortSignal | undefined} signal */
function checkAbort(signal) {
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
}

/** @param {Uint32Array} arr @param {number} needed */
function growU32(arr, needed) {
  let cap = Math.max(16, arr.length);
  while (cap < needed) cap = Math.ceil(cap * 1.5);
  const next = new Uint32Array(cap);
  next.set(arr);
  return next;
}

/** @param {Float64Array} arr @param {number} needed */
function growF64(arr, needed) {
  let cap = Math.max(48, arr.length);
  while (cap < needed) cap = Math.ceil(cap * 1.5);
  const next = new Float64Array(cap);
  next.set(arr);
  return next;
}

/** @param {Uint8Array} arr @param {number} needed */
function growU8(arr, needed) {
  let cap = Math.max(48, arr.length);
  while (cap < needed) cap = Math.ceil(cap * 1.5);
  const next = new Uint8Array(cap);
  next.set(arr);
  return next;
}

/** @param {Uint32Array} arr @param {number} len */
function shrinkU32(arr, len) {
  if (len === arr.length) return arr;
  return len < arr.length * 0.75 ? arr.slice(0, len) : arr.subarray(0, len);
}

/** @param {Float64Array | Float32Array} raw @param {number} vertexCount */
function centerPositions(raw, vertexCount) {
  if (vertexCount === 0) {
    return {
      origin: /** @type {Vec3} */ ([0, 0, 0]),
      bounds: { min: /** @type {Vec3} */ ([0, 0, 0]), max: /** @type {Vec3} */ ([0, 0, 0]) },
      positions: new Float32Array(0),
    };
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const total = vertexCount * 3;
  for (let j = 0; j < total; j += 3) {
    const x = raw[j], y = raw[j + 1], z = raw[j + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw new Error('MESH_INVALID');
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const ox = (minX + maxX) * 0.5;
  const oy = (minY + maxY) * 0.5;
  const oz = (minZ + maxZ) * 0.5;
  const positions = raw instanceof Float32Array && raw.length === total ? raw : new Float32Array(total);
  for (let j = 0; j < total; j += 3) {
    positions[j] = raw[j] - ox;
    positions[j + 1] = raw[j + 1] - oy;
    positions[j + 2] = raw[j + 2] - oz;
  }
  return {
    origin: /** @type {Vec3} */ ([ox, oy, oz]),
    bounds: {
      min: /** @type {Vec3} */ ([minX - ox, minY - oy, minZ - oz]),
      max: /** @type {Vec3} */ ([maxX - ox, maxY - oy, maxZ - oz]),
    },
    positions,
  };
}

/** Buffered binary reader over a FileHandle (zero per-record syscalls). */
class BinaryChunkReader {
  /**
   * @param {import('node:fs/promises').FileHandle} fh
   * @param {number} offset
   * @param {number} fileSize
   * @param {number} chunkBytes
   * @param {AbortSignal | undefined} signal
   * @param {((bytes: number) => void) | undefined} onBytes
   */
  constructor(fh, offset, fileSize, chunkBytes, signal, onBytes) {
    this.fh = fh;
    this.filePos = offset;
    this.fileSize = fileSize;
    this.chunkBytes = Math.max(4096, Math.floor(chunkBytes));
    this.signal = signal;
    this.onBytes = onBytes;
    this.buf = Buffer.allocUnsafe(this.chunkBytes + 65536);
    this.dv = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
    this.pos = 0;
    this.end = 0;
  }

  avail() {
    return this.end - this.pos;
  }

  /** @param {number} need */
  async ensure(need) {
    if (this.end - this.pos >= need) return;
    const rem = this.end - this.pos;
    if (need > this.buf.length) {
      const next = Buffer.allocUnsafe(need + this.chunkBytes);
      if (rem > 0) this.buf.copy(next, 0, this.pos, this.end);
      this.buf = next;
      this.dv = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
    } else if (rem > 0) {
      this.buf.copy(this.buf, 0, this.pos, this.end);
    }
    this.pos = 0;
    this.end = rem;
    while (this.end < need) {
      checkAbort(this.signal);
      const maxRead = Math.min(this.chunkBytes, this.buf.length - this.end);
      const { bytesRead } = await this.fh.read(this.buf, this.end, maxRead, this.filePos);
      if (bytesRead === 0) throw new Error('MESH_INVALID');
      this.filePos += bytesRead;
      this.end += bytesRead;
      this.onBytes?.(this.filePos);
    }
  }

  /** @param {number} n */
  async skip(n) {
    if (n <= 0) return;
    const have = this.end - this.pos;
    if (n <= have) {
      this.pos += n;
      return;
    }
    const extra = n - have;
    this.pos = 0;
    this.end = 0;
    this.filePos += extra;
    if (this.filePos > this.fileSize) throw new Error('MESH_INVALID');
    this.onBytes?.(this.filePos);
  }
}

/** Chunked ASCII line reader (never builds a single huge string). */
class LineChunkReader {
  /**
   * @param {import('node:fs/promises').FileHandle} fh
   * @param {number} offset
   * @param {number} chunkBytes
   * @param {AbortSignal | undefined} signal
   * @param {((bytes: number) => void) | undefined} onBytes
   */
  constructor(fh, offset, chunkBytes, signal, onBytes) {
    this.fh = fh;
    this.filePos = offset;
    this.chunkBytes = Math.max(1024, Math.floor(chunkBytes));
    this.signal = signal;
    this.onBytes = onBytes;
    this.buf = Buffer.allocUnsafe(this.chunkBytes);
    /** @type {string[]} */
    this.lines = [];
    this.lineIdx = 0;
    this.carry = '';
    this.eof = false;
  }

  /** @returns {Promise<string | null>} */
  async nextLine() {
    while (this.lineIdx >= this.lines.length) {
      if (this.eof) {
        if (this.carry.length > 0) {
          const last = this.carry;
          this.carry = '';
          return last;
        }
        return null;
      }
      checkAbort(this.signal);
      const { bytesRead } = await this.fh.read(this.buf, 0, this.chunkBytes, this.filePos);
      if (bytesRead === 0) {
        this.eof = true;
        continue;
      }
      this.filePos += bytesRead;
      this.onBytes?.(this.filePos);
      const text = this.carry + this.buf.toString('latin1', 0, bytesRead);
      const parts = text.split('\n');
      this.carry = parts.pop() ?? '';
      this.lines = parts;
      this.lineIdx = 0;
    }
    const line = this.lines[this.lineIdx++];
    return line.endsWith('\r') ? line.slice(0, -1) : line;
  }
}

/** @param {string} tok */
function parseFiniteFloat(tok) {
  if (!tok) throw new Error('MESH_INVALID');
  const v = Number(tok);
  if (!Number.isFinite(v)) throw new Error('MESH_INVALID');
  return v;
}

/** @param {string} tok */
function parseIntStrict(tok) {
  if (!/^[+-]?\d+$/.test(tok)) throw new Error('MESH_INVALID');
  const v = Number(tok);
  if (!Number.isSafeInteger(v)) throw new Error('MESH_INVALID');
  return v;
}

// ---------- PLY mesh reader ----------

/**
 * @param {import('node:fs/promises').FileHandle} fh
 * @param {number} fileSize
 * @param {number} chunkBytes
 * @param {AbortSignal | undefined} signal
 * @param {((bytes: number) => void) | undefined} onBytes
 * @returns {Promise<MeshData>}
 */
async function readPlyMesh(fh, fileSize, chunkBytes, signal, onBytes) {
  const headLen = Math.min(fileSize, HEAD_MAX);
  const head = Buffer.allocUnsafe(headLen);
  for (let got = 0; got < headLen; ) {
    checkAbort(signal);
    const { bytesRead } = await fh.read(head, got, headLen - got, got);
    if (bytesRead === 0) throw new Error('MESH_INVALID');
    got += bytesRead;
  }

  /** @typedef {{ kind: 'scalar', name: string, type: PlyType } | { kind: 'list', name: string, countType: PlyType, itemType: PlyType }} PlyProp */
  /** @typedef {{ name: string, count: number, props: PlyProp[] }} PlyElement */

  let format = '';
  /** @type {PlyElement[]} */
  const elements = [];
  let dataOffset = -1;
  let first = true;

  for (let pos = 0; pos < head.length; ) {
    const nl = head.indexOf(0x0a, pos);
    if (nl < 0 && head.length < fileSize) throw new Error('MESH_INVALID');
    const rawLine = head.toString('latin1', pos, nl < 0 ? head.length : nl).replaceAll('\r', '');
    pos = nl < 0 ? head.length : nl + 1;
    const t = rawLine.trim();
    if (first) {
      first = false;
      if (t !== 'ply') throw new Error('MESH_INVALID');
      continue;
    }
    if (!t) continue;
    const tok = t.split(/\s+/);
    if (tok[0] === 'end_header' && tok.length === 1) {
      dataOffset = pos;
      break;
    }
    if (tok[0] === 'comment' || tok[0] === 'obj_info') continue;
    if (tok[0] === 'format') {
      if (
        format ||
        tok.length !== 3 ||
        tok[2] !== '1.0' ||
        (tok[1] !== 'ascii' && tok[1] !== 'binary_little_endian' && tok[1] !== 'binary_big_endian')
      ) {
        throw new Error('MESH_INVALID');
      }
      format = tok[1];
    } else if (tok[0] === 'element') {
      if (tok.length !== 3 || !/^\d+$/.test(tok[2])) throw new Error('MESH_INVALID');
      elements.push({ name: tok[1], count: Number(tok[2]), props: [] });
    } else if (tok[0] === 'property') {
      const cur = elements[elements.length - 1];
      if (!cur) throw new Error('MESH_INVALID');
      if (tok[1] === 'list') {
        if (tok.length !== 5) throw new Error('MESH_INVALID');
        const ct = PLY_TYPE_ALIAS[tok[2]];
        const it = PLY_TYPE_ALIAS[tok[3]];
        if (!ct || !it || !PLY_INT_TYPES.has(ct)) throw new Error('MESH_INVALID');
        cur.props.push({ kind: 'list', name: tok[4], countType: ct, itemType: it });
      } else {
        if (tok.length !== 3) throw new Error('MESH_INVALID');
        const ft = PLY_TYPE_ALIAS[tok[1]];
        if (!ft) throw new Error('MESH_INVALID');
        cur.props.push({ kind: 'scalar', name: tok[2], type: ft });
      }
    } else {
      throw new Error('MESH_INVALID');
    }
  }

  if (dataOffset < 0 || !format) throw new Error('MESH_INVALID');

  const vertexEl = elements.find((e) => e.name === 'vertex');
  const faceEl = elements.find((e) => e.name === 'face');
  if (!vertexEl || !faceEl) throw new Error('MESH_INVALID');
  if (vertexEl.count > MAX_MESH_VERTICES || faceEl.count > MAX_MESH_FACES) throw new Error('MESH_TOO_LARGE');

  const vProps = vertexEl.props;
  const xi = vProps.findIndex((p) => p.kind === 'scalar' && p.name.toLowerCase() === 'x');
  const yi = vProps.findIndex((p) => p.kind === 'scalar' && p.name.toLowerCase() === 'y');
  const zi = vProps.findIndex((p) => p.kind === 'scalar' && p.name.toLowerCase() === 'z');
  if (xi < 0 || yi < 0 || zi < 0) throw new Error('MESH_INVALID');

  const ri = vProps.findIndex((p) => p.kind === 'scalar' && p.name.toLowerCase() === 'red' && p.type === 'uchar');
  const gi = vProps.findIndex((p) => p.kind === 'scalar' && p.name.toLowerCase() === 'green' && p.type === 'uchar');
  const bi = vProps.findIndex((p) => p.kind === 'scalar' && p.name.toLowerCase() === 'blue' && p.type === 'uchar');
  const hasColors = ri >= 0 && gi >= 0 && bi >= 0;

  const faceIdxProp = faceEl.props.findIndex(
    (p) => p.kind === 'list' && (p.name === 'vertex_indices' || p.name === 'vertex_index') && PLY_INT_TYPES.has(p.itemType),
  );
  if (faceIdxProp < 0) throw new Error('MESH_INVALID');

  /** @type {Set<string>} */
  const warningSet = new Set();
  for (const el of elements) {
    if (el !== vertexEl && el !== faceEl) warningSet.add('extraElements');
  }
  const usedVProps = new Set([xi, yi, zi, ...(hasColors ? [ri, gi, bi] : [])]);
  if (vProps.length > usedVProps.size) warningSet.add('extraProperties');
  if (faceEl.props.length > 1) warningSet.add('extraProperties');

  const vertexCount = vertexEl.count;
  const faceCount = faceEl.count;

  const xProp = /** @type {{ kind: 'scalar', name: string, type: PlyType }} */ (vProps[xi]);
  const yProp = /** @type {{ kind: 'scalar', name: string, type: PlyType }} */ (vProps[yi]);
  const zProp = /** @type {{ kind: 'scalar', name: string, type: PlyType }} */ (vProps[zi]);
  const useF64 = format === 'ascii' || xProp.type === 'double' || yProp.type === 'double' || zProp.type === 'double';

  const rawPos = useF64 ? new Float64Array(vertexCount * 3) : new Float32Array(vertexCount * 3);
  const colors = hasColors ? new Uint8Array(vertexCount * 3) : null;
  const faceStart = new Uint32Array(faceCount + 1);
  let faceVerts = new Uint32Array(Math.max(16, faceCount * 3));
  let indices = new Uint32Array(Math.max(16, faceCount * 3));
  let triFace = new Uint32Array(Math.max(16, faceCount));
  let fvLen = 0;
  let triLen = 0;

  onBytes?.(dataOffset);

  if (format === 'ascii') {
    const lr = new LineChunkReader(fh, dataOffset, chunkBytes, signal, onBytes);
    const nextNonEmpty = async () => {
      for (;;) {
        const line = await lr.nextLine();
        if (line === null) throw new Error('MESH_INVALID');
        const trimmed = line.trim();
        if (trimmed) return trimmed;
      }
    };

    for (const el of elements) {
      if (el === vertexEl) {
        const hasVertexList = vProps.some((p) => p.kind === 'list');
        for (let i = 0; i < vertexCount; i++) {
          const tokens = (await nextNonEmpty()).split(/\s+/);
          if (!hasVertexList) {
            if (tokens.length < vProps.length) throw new Error('MESH_INVALID');
            const j = i * 3;
            rawPos[j] = parseFiniteFloat(tokens[xi]);
            rawPos[j + 1] = parseFiniteFloat(tokens[yi]);
            rawPos[j + 2] = parseFiniteFloat(tokens[zi]);
            if (colors) {
              colors[j] = parseIntStrict(tokens[ri]) & 0xff;
              colors[j + 1] = parseIntStrict(tokens[gi]) & 0xff;
              colors[j + 2] = parseIntStrict(tokens[bi]) & 0xff;
            }
          } else {
            let ti = 0;
            const j = i * 3;
            for (let p = 0; p < vProps.length; p++) {
              const prop = vProps[p];
              if (prop.kind === 'list') {
                if (ti >= tokens.length) throw new Error('MESH_INVALID');
                const cnt = parseIntStrict(tokens[ti++]);
                if (cnt < 0 || ti + cnt > tokens.length) throw new Error('MESH_INVALID');
                ti += cnt;
              } else {
                if (ti >= tokens.length) throw new Error('MESH_INVALID');
                const tok = tokens[ti++];
                if (p === xi) rawPos[j] = parseFiniteFloat(tok);
                else if (p === yi) rawPos[j + 1] = parseFiniteFloat(tok);
                else if (p === zi) rawPos[j + 2] = parseFiniteFloat(tok);
                else if (colors && p === ri) colors[j] = parseIntStrict(tok) & 0xff;
                else if (colors && p === gi) colors[j + 1] = parseIntStrict(tok) & 0xff;
                else if (colors && p === bi) colors[j + 2] = parseIntStrict(tok) & 0xff;
              }
            }
          }
        }
      } else if (el === faceEl) {
        for (let f = 0; f < faceCount; f++) {
          const tokens = (await nextNonEmpty()).split(/\s+/);
          let ti = 0;
          faceStart[f] = fvLen;
          for (let p = 0; p < faceEl.props.length; p++) {
            const prop = faceEl.props[p];
            if (prop.kind === 'list') {
              if (ti >= tokens.length) throw new Error('MESH_INVALID');
              const k = parseIntStrict(tokens[ti++]);
              if (k < 0 || ti + k > tokens.length) throw new Error('MESH_INVALID');
              if (p === faceIdxProp) {
                if (fvLen + k > faceVerts.length) faceVerts = growU32(faceVerts, fvLen + k);
                const base = fvLen;
                for (let c = 0; c < k; c++) {
                  const idx = parseIntStrict(tokens[ti + c]);
                  if (idx < 0 || idx >= vertexCount) throw new Error('MESH_INVALID');
                  faceVerts[fvLen++] = idx;
                }
                if (k < 3) {
                  warningSet.add('degenerateFaces');
                } else {
                  const tris = k - 2;
                  if ((triLen + tris) * 3 > indices.length) indices = growU32(indices, (triLen + tris) * 3);
                  if (triLen + tris > triFace.length) triFace = growU32(triFace, triLen + tris);
                  const v0 = faceVerts[base];
                  for (let t = 0; t < tris; t++) {
                    const o = triLen * 3;
                    indices[o] = v0;
                    indices[o + 1] = faceVerts[base + t + 1];
                    indices[o + 2] = faceVerts[base + t + 2];
                    triFace[triLen++] = f;
                  }
                }
              }
              ti += k;
            } else {
              if (ti >= tokens.length) throw new Error('MESH_INVALID');
              ti++;
            }
          }
          faceStart[f + 1] = fvLen;
        }
      } else {
        for (let i = 0; i < el.count; i++) await nextNonEmpty();
      }
    }
  } else {
    const le = format === 'binary_little_endian';
    const br = new BinaryChunkReader(fh, dataOffset, fileSize, chunkBytes, signal, onBytes);

    /** @param {PlyProp[]} props @param {number} count */
    const skipBinaryElement = async (props, count) => {
      if (count === 0) return;
      const hasList = props.some((p) => p.kind === 'list');
      if (!hasList) {
        let recBytes = 0;
        for (const p of props) recBytes += PLY_READERS[/** @type {{ type: PlyType }} */ (p).type].size;
        await br.skip(recBytes * count);
        return;
      }
      for (let i = 0; i < count; i++) {
        for (const p of props) {
          if (p.kind === 'scalar') {
            await br.skip(PLY_READERS[p.type].size);
          } else {
            const ct = PLY_READERS[p.countType];
            await br.ensure(ct.size);
            const k = ct.get(br.dv, br.pos, le);
            br.pos += ct.size;
            if (k < 0) throw new Error('MESH_INVALID');
            await br.skip(k * PLY_READERS[p.itemType].size);
          }
        }
      }
    };

    for (const el of elements) {
      if (el === vertexEl) {
        const hasVertexList = vProps.some((p) => p.kind === 'list');
        if (!hasVertexList) {
          let recBytes = 0;
          const offsets = vProps.map((p) => {
            const o = recBytes;
            recBytes += PLY_READERS[/** @type {{ type: PlyType }} */ (p).type].size;
            return o;
          });
          const getX = PLY_READERS[xProp.type].get;
          const getY = PLY_READERS[yProp.type].get;
          const getZ = PLY_READERS[zProp.type].get;
          const ox = offsets[xi], oy = offsets[yi], oz = offsets[zi];
          const or = hasColors ? offsets[ri] : 0;
          const og = hasColors ? offsets[gi] : 0;
          const ob = hasColors ? offsets[bi] : 0;

          let i = 0;
          while (i < vertexCount) {
            if (br.avail() < recBytes) await br.ensure(recBytes);
            const batch = Math.min(vertexCount - i, Math.floor(br.avail() / recBytes));
            const dv = br.dv;
            const buf = br.buf;
            let off = br.pos;
            if (!colors) {
              for (let r = 0; r < batch; r++, off += recBytes) {
                const j = (i + r) * 3;
                rawPos[j] = getX(dv, off + ox, le);
                rawPos[j + 1] = getY(dv, off + oy, le);
                rawPos[j + 2] = getZ(dv, off + oz, le);
              }
            } else {
              for (let r = 0; r < batch; r++, off += recBytes) {
                const j = (i + r) * 3;
                rawPos[j] = getX(dv, off + ox, le);
                rawPos[j + 1] = getY(dv, off + oy, le);
                rawPos[j + 2] = getZ(dv, off + oz, le);
                colors[j] = buf[off + or];
                colors[j + 1] = buf[off + og];
                colors[j + 2] = buf[off + ob];
              }
            }
            br.pos = off;
            i += batch;
          }
        } else {
          for (let i = 0; i < vertexCount; i++) {
            const j = i * 3;
            for (let p = 0; p < vProps.length; p++) {
              const prop = vProps[p];
              if (prop.kind === 'list') {
                const ct = PLY_READERS[prop.countType];
                await br.ensure(ct.size);
                const k = ct.get(br.dv, br.pos, le);
                br.pos += ct.size;
                if (k < 0) throw new Error('MESH_INVALID');
                await br.skip(k * PLY_READERS[prop.itemType].size);
              } else {
                const info = PLY_READERS[prop.type];
                await br.ensure(info.size);
                const v = info.get(br.dv, br.pos, le);
                br.pos += info.size;
                if (p === xi) rawPos[j] = v;
                else if (p === yi) rawPos[j + 1] = v;
                else if (p === zi) rawPos[j + 2] = v;
                else if (colors && p === ri) colors[j] = v & 0xff;
                else if (colors && p === gi) colors[j + 1] = v & 0xff;
                else if (colors && p === bi) colors[j + 2] = v & 0xff;
              }
            }
          }
        }
      } else if (el === faceEl) {
        const idxProp = /** @type {{ kind: 'list', name: string, countType: PlyType, itemType: PlyType }} */ (
          faceEl.props[faceIdxProp]
        );
        const ct = PLY_READERS[idxProp.countType];
        const it = PLY_READERS[idxProp.itemType];
        const simpleFaces = faceEl.props.length === 1;

        if (simpleFaces) {
          const ctSize = ct.size;
          const itSize = it.size;
          const getCount = ct.get;
          const getItem = it.get;
          for (let f = 0; f < faceCount; f++) {
            if (br.avail() < ctSize) await br.ensure(ctSize);
            const k = getCount(br.dv, br.pos, le);
            br.pos += ctSize;
            if (k < 0) throw new Error('MESH_INVALID');
            const need = k * itSize;
            if (br.avail() < need) await br.ensure(need);
            faceStart[f] = fvLen;
            if (fvLen + k > faceVerts.length) faceVerts = growU32(faceVerts, fvLen + k);
            const base = fvLen;
            const dv = br.dv;
            let off = br.pos;
            for (let c = 0; c < k; c++, off += itSize) {
              const idx = getItem(dv, off, le);
              if (idx < 0 || idx >= vertexCount) throw new Error('MESH_INVALID');
              faceVerts[fvLen++] = idx;
            }
            br.pos = off;
            if (k < 3) {
              warningSet.add('degenerateFaces');
            } else {
              const tris = k - 2;
              if ((triLen + tris) * 3 > indices.length) indices = growU32(indices, (triLen + tris) * 3);
              if (triLen + tris > triFace.length) triFace = growU32(triFace, triLen + tris);
              const v0 = faceVerts[base];
              for (let t = 0; t < tris; t++) {
                const o = triLen * 3;
                indices[o] = v0;
                indices[o + 1] = faceVerts[base + t + 1];
                indices[o + 2] = faceVerts[base + t + 2];
                triFace[triLen++] = f;
              }
            }
            faceStart[f + 1] = fvLen;
          }
        } else {
          for (let f = 0; f < faceCount; f++) {
            faceStart[f] = fvLen;
            for (let p = 0; p < faceEl.props.length; p++) {
              const prop = faceEl.props[p];
              if (prop.kind === 'scalar') {
                await br.skip(PLY_READERS[prop.type].size);
              } else {
                const pct = PLY_READERS[prop.countType];
                const pit = PLY_READERS[prop.itemType];
                if (br.avail() < pct.size) await br.ensure(pct.size);
                const k = pct.get(br.dv, br.pos, le);
                br.pos += pct.size;
                if (k < 0) throw new Error('MESH_INVALID');
                const need = k * pit.size;
                if (p === faceIdxProp) {
                  if (br.avail() < need) await br.ensure(need);
                  if (fvLen + k > faceVerts.length) faceVerts = growU32(faceVerts, fvLen + k);
                  const base = fvLen;
                  const dv = br.dv;
                  let off = br.pos;
                  for (let c = 0; c < k; c++, off += pit.size) {
                    const idx = pit.get(dv, off, le);
                    if (idx < 0 || idx >= vertexCount) throw new Error('MESH_INVALID');
                    faceVerts[fvLen++] = idx;
                  }
                  br.pos = off;
                  if (k < 3) {
                    warningSet.add('degenerateFaces');
                  } else {
                    const tris = k - 2;
                    if ((triLen + tris) * 3 > indices.length) indices = growU32(indices, (triLen + tris) * 3);
                    if (triLen + tris > triFace.length) triFace = growU32(triFace, triLen + tris);
                    const v0 = faceVerts[base];
                    for (let t = 0; t < tris; t++) {
                      const o = triLen * 3;
                      indices[o] = v0;
                      indices[o + 1] = faceVerts[base + t + 1];
                      indices[o + 2] = faceVerts[base + t + 2];
                      triFace[triLen++] = f;
                    }
                  }
                } else {
                  await br.skip(need);
                }
              }
            }
            faceStart[f + 1] = fvLen;
          }
        }
      } else {
        await skipBinaryElement(el.props, el.count);
      }
    }
  }

  const { origin, bounds, positions } = centerPositions(rawPos, vertexCount);
  return {
    vertexCount,
    faceCount,
    triangleCount: triLen,
    origin,
    bounds,
    positions,
    colors,
    faceStart,
    faceVerts: shrinkU32(faceVerts, fvLen),
    indices: shrinkU32(indices, triLen * 3),
    triFace: shrinkU32(triFace, triLen),
    warnings: [...warningSet],
  };
}

// ---------- OBJ mesh reader ----------

/**
 * @param {import('node:fs/promises').FileHandle} fh
 * @param {number} chunkBytes
 * @param {AbortSignal | undefined} signal
 * @param {((bytes: number) => void) | undefined} onBytes
 * @returns {Promise<MeshData>}
 */
async function readObjMesh(fh, chunkBytes, signal, onBytes) {
  const lr = new LineChunkReader(fh, 0, chunkBytes, signal, onBytes);
  let rawPos = new Float64Array(192);
  /** @type {Uint8Array | null} */
  let rawColors = null;
  let faceStart = new Uint32Array(65);
  let faceVerts = new Uint32Array(192);
  let indices = new Uint32Array(192);
  let triFace = new Uint32Array(64);
  let vertexCount = 0;
  let faceCount = 0;
  let fvLen = 0;
  let triLen = 0;
  let unknownCount = 0;
  let hasDegenerate = false;
  let maxPositiveIndex = -1;

  for (;;) {
    const line = await lr.nextLine();
    if (line === null) break;
    const hash = line.indexOf('#');
    const clean = (hash >= 0 ? line.slice(0, hash) : line).trim();
    if (!clean) continue;
    const tokens = clean.split(/\s+/);
    const cmd = tokens[0];

    if (cmd === 'v') {
      if (tokens.length < 4) throw new Error('MESH_INVALID');
      if (vertexCount >= MAX_MESH_VERTICES) throw new Error('MESH_TOO_LARGE');
      const x = parseFiniteFloat(tokens[1]);
      const y = parseFiniteFloat(tokens[2]);
      const z = parseFiniteFloat(tokens[3]);
      const j = vertexCount * 3;
      if (j + 3 > rawPos.length) rawPos = growF64(rawPos, j + 3);
      rawPos[j] = x;
      rawPos[j + 1] = y;
      rawPos[j + 2] = z;

      if (tokens.length >= 7) {
        const r = parseFiniteFloat(tokens[4]);
        const g = parseFiniteFloat(tokens[5]);
        const b = parseFiniteFloat(tokens[6]);
        if (!rawColors) {
          rawColors = new Uint8Array(Math.max(192, (vertexCount + 1) * 3));
          rawColors.fill(255, 0, j);
        } else if (j + 3 > rawColors.length) {
          rawColors = growU8(rawColors, j + 3);
        }
        rawColors[j] = Math.round(Math.max(0, Math.min(1, r)) * 255);
        rawColors[j + 1] = Math.round(Math.max(0, Math.min(1, g)) * 255);
        rawColors[j + 2] = Math.round(Math.max(0, Math.min(1, b)) * 255);
      } else if (rawColors) {
        if (j + 3 > rawColors.length) rawColors = growU8(rawColors, j + 3);
        rawColors[j] = 255;
        rawColors[j + 1] = 255;
        rawColors[j + 2] = 255;
      }
      vertexCount++;
    } else if (cmd === 'f') {
      if (faceCount >= MAX_MESH_FACES) throw new Error('MESH_TOO_LARGE');
      const k = tokens.length - 1;
      if (faceCount + 2 > faceStart.length) faceStart = growU32(faceStart, faceCount + 2);
      if (fvLen + k > faceVerts.length) faceVerts = growU32(faceVerts, fvLen + k);
      faceStart[faceCount] = fvLen;
      const base = fvLen;
      for (let c = 0; c < k; c++) {
        const part = tokens[c + 1];
        const slash = part.indexOf('/');
        const idxStr = slash >= 0 ? part.slice(0, slash) : part;
        const rawIdx = parseIntStrict(idxStr);
        if (rawIdx === 0) throw new Error('MESH_INVALID');
        let idx;
        if (rawIdx < 0) {
          idx = vertexCount + rawIdx;
          if (idx < 0 || idx >= vertexCount) throw new Error('MESH_INVALID');
        } else {
          idx = rawIdx - 1;
          if (idx > maxPositiveIndex) maxPositiveIndex = idx;
        }
        faceVerts[fvLen++] = idx;
      }
      if (k < 3) {
        hasDegenerate = true;
      } else {
        const tris = k - 2;
        if ((triLen + tris) * 3 > indices.length) indices = growU32(indices, (triLen + tris) * 3);
        if (triLen + tris > triFace.length) triFace = growU32(triFace, triLen + tris);
        const v0 = faceVerts[base];
        for (let t = 0; t < tris; t++) {
          const o = triLen * 3;
          indices[o] = v0;
          indices[o + 1] = faceVerts[base + t + 1];
          indices[o + 2] = faceVerts[base + t + 2];
          triFace[triLen++] = faceCount;
        }
      }
      faceCount++;
      faceStart[faceCount] = fvLen;
    } else if (!OBJ_IGNORED.has(cmd)) {
      unknownCount++;
    }
  }

  if (maxPositiveIndex >= vertexCount) throw new Error('MESH_INVALID');
  if (vertexCount === 0 && faceCount === 0 && unknownCount > 0) throw new Error('MESH_INVALID');

  const { origin, bounds, positions } = centerPositions(rawPos, vertexCount);
  const colors = rawColors ? rawColors.slice(0, vertexCount * 3) : null;
  /** @type {string[]} */
  const warnings = [];
  if (hasDegenerate) warnings.push('degenerateFaces');
  if (unknownCount > 0) warnings.push(`unknownLines:${unknownCount}`);

  return {
    vertexCount,
    faceCount,
    triangleCount: triLen,
    origin,
    bounds,
    positions,
    colors,
    faceStart: shrinkU32(faceStart, faceCount + 1),
    faceVerts: shrinkU32(faceVerts, fvLen),
    indices: shrinkU32(indices, triLen * 3),
    triFace: shrinkU32(triFace, triLen),
    warnings,
  };
}

// ---------- STL mesh reader ----------

/**
 * @param {import('node:fs/promises').FileHandle} fh
 * @param {number} fileSize
 * @param {number} chunkBytes
 * @param {AbortSignal | undefined} signal
 * @param {((bytes: number) => void) | undefined} onBytes
 * @returns {Promise<MeshData>}
 */
async function readStlMesh(fh, fileSize, chunkBytes, signal, onBytes) {
  let isBinary = false;
  let binaryCount = 0;
  if (fileSize >= 84) {
    const hdr = Buffer.allocUnsafe(84);
    for (let got = 0; got < 84; ) {
      checkAbort(signal);
      const { bytesRead } = await fh.read(hdr, got, 84 - got, got);
      if (bytesRead === 0) throw new Error('MESH_INVALID');
      got += bytesRead;
    }
    const n = hdr.readUInt32LE(80);
    if (84 + 50 * n === fileSize) {
      isBinary = true;
      binaryCount = n;
    }
  }

  if (isBinary) {
    const faceCount = binaryCount;
    const vertexCount = faceCount * 3;
    if (faceCount > MAX_MESH_FACES || vertexCount > MAX_MESH_VERTICES) throw new Error('MESH_TOO_LARGE');

    const rawPos = new Float32Array(vertexCount * 3);
    const faceStart = new Uint32Array(faceCount + 1);
    const faceVerts = new Uint32Array(vertexCount);
    const indices = new Uint32Array(vertexCount);
    const triFace = new Uint32Array(faceCount);

    onBytes?.(84);
    const br = new BinaryChunkReader(fh, 84, fileSize, chunkBytes, signal, onBytes);
    let f = 0;
    while (f < faceCount) {
      if (br.avail() < 50) await br.ensure(50);
      const batch = Math.min(faceCount - f, Math.floor(br.avail() / 50));
      const dv = br.dv;
      let off = br.pos;
      for (let r = 0; r < batch; r++, off += 50) {
        const fi = f + r;
        const vBase = fi * 3;
        const pBase = vBase * 3;
        // Skip 12-byte normal; read 3 vertices (36 bytes); skip 2-byte attribute count.
        rawPos[pBase]     = dv.getFloat32(off + 12, true);
        rawPos[pBase + 1] = dv.getFloat32(off + 16, true);
        rawPos[pBase + 2] = dv.getFloat32(off + 20, true);
        rawPos[pBase + 3] = dv.getFloat32(off + 24, true);
        rawPos[pBase + 4] = dv.getFloat32(off + 28, true);
        rawPos[pBase + 5] = dv.getFloat32(off + 32, true);
        rawPos[pBase + 6] = dv.getFloat32(off + 36, true);
        rawPos[pBase + 7] = dv.getFloat32(off + 40, true);
        rawPos[pBase + 8] = dv.getFloat32(off + 44, true);

        faceStart[fi] = vBase;
        faceVerts[vBase] = vBase;
        faceVerts[vBase + 1] = vBase + 1;
        faceVerts[vBase + 2] = vBase + 2;
        indices[vBase] = vBase;
        indices[vBase + 1] = vBase + 1;
        indices[vBase + 2] = vBase + 2;
        triFace[fi] = fi;
      }
      br.pos = off;
      f += batch;
    }
    faceStart[faceCount] = vertexCount;

    const { origin, bounds, positions } = centerPositions(rawPos, vertexCount);
    return {
      vertexCount,
      faceCount,
      triangleCount: faceCount,
      origin,
      bounds,
      positions,
      colors: null,
      faceStart,
      faceVerts,
      indices,
      triFace,
      warnings: [],
    };
  }

  // ASCII STL
  const lr = new LineChunkReader(fh, 0, chunkBytes, signal, onBytes);
  let sawSolid = false;
  let sawEndSolid = false;
  let inFacet = false;
  let inLoop = false;
  let loopVerts = 0;

  let rawPos = new Float64Array(192);
  let vertexCount = 0;
  let faceCount = 0;

  for (;;) {
    const line = await lr.nextLine();
    if (line === null) break;
    const t = line.trim();
    if (!t) continue;

    if (!sawSolid) {
      if (!/^solid(\s|$)/i.test(t)) throw new Error('MESH_INVALID');
      sawSolid = true;
      continue;
    }

    const lower = t.toLowerCase();
    if (lower === 'endsolid' || lower.startsWith('endsolid ')) {
      if (inFacet || inLoop) throw new Error('MESH_INVALID');
      sawEndSolid = true;
      break;
    }
    if (lower.startsWith('facet ')) {
      if (inFacet) throw new Error('MESH_INVALID');
      inFacet = true;
      loopVerts = 0;
    } else if (lower === 'outer loop') {
      if (!inFacet || inLoop) throw new Error('MESH_INVALID');
      inLoop = true;
      loopVerts = 0;
    } else if (lower.startsWith('vertex ')) {
      if (!inLoop) throw new Error('MESH_INVALID');
      const tok = t.split(/\s+/);
      if (tok.length !== 4) throw new Error('MESH_INVALID');
      if (vertexCount >= MAX_MESH_VERTICES) throw new Error('MESH_TOO_LARGE');
      const j = vertexCount * 3;
      if (j + 3 > rawPos.length) rawPos = growF64(rawPos, j + 3);
      rawPos[j] = parseFiniteFloat(tok[1]);
      rawPos[j + 1] = parseFiniteFloat(tok[2]);
      rawPos[j + 2] = parseFiniteFloat(tok[3]);
      vertexCount++;
      loopVerts++;
    } else if (lower === 'endloop') {
      if (!inLoop || loopVerts !== 3) throw new Error('MESH_INVALID');
      inLoop = false;
    } else if (lower === 'endfacet') {
      if (!inFacet || inLoop || loopVerts !== 3) throw new Error('MESH_INVALID');
      if (faceCount >= MAX_MESH_FACES) throw new Error('MESH_TOO_LARGE');
      inFacet = false;
      faceCount++;
    } else {
      throw new Error('MESH_INVALID');
    }
  }

  if (!sawSolid || !sawEndSolid || inFacet || inLoop) throw new Error('MESH_INVALID');

  const faceStart = new Uint32Array(faceCount + 1);
  const faceVerts = new Uint32Array(vertexCount);
  const indices = new Uint32Array(vertexCount);
  const triFace = new Uint32Array(faceCount);
  for (let f = 0; f < faceCount; f++) {
    const v = f * 3;
    faceStart[f] = v;
    faceVerts[v] = v;
    faceVerts[v + 1] = v + 1;
    faceVerts[v + 2] = v + 2;
    indices[v] = v;
    indices[v + 1] = v + 1;
    indices[v + 2] = v + 2;
    triFace[f] = f;
  }
  faceStart[faceCount] = vertexCount;

  const { origin, bounds, positions } = centerPositions(rawPos, vertexCount);
  return {
    vertexCount,
    faceCount,
    triangleCount: faceCount,
    origin,
    bounds,
    positions,
    colors: null,
    faceStart,
    faceVerts,
    indices,
    triFace,
    warnings: [],
  };
}

/**
 * Reads a PLY, OBJ, or STL mesh in chunks into origin-relative GPU-ready typed arrays + source-polygon CSR.
 * @param {string} file
 * @param {{ signal?: AbortSignal, onBytes?: (bytes: number) => void, chunkBytes?: number }} [options]
 * @returns {Promise<MeshData>}
 */
export async function readMesh(file, { signal, onBytes, chunkBytes = DEFAULT_CHUNK } = {}) {
  checkAbort(signal);
  const ext = path.extname(file).toLowerCase();
  if (ext !== '.ply' && ext !== '.obj' && ext !== '.stl') throw new Error('MESH_UNSUPPORTED');
  const fh = await open(file, 'r');
  try {
    const { size } = await fh.stat();
    if (ext === '.ply') return await readPlyMesh(fh, size, chunkBytes, signal, onBytes);
    if (ext === '.obj') return await readObjMesh(fh, chunkBytes, signal, onBytes);
    return await readStlMesh(fh, size, chunkBytes, signal, onBytes);
  } catch (err) {
    if (err instanceof RangeError) throw new Error('MESH_TOO_LARGE');
    throw err;
  } finally {
    await fh.close();
  }
}

// ---------- Mesh sidecar (<mesh full name>.mesh.json + .facelabel) ----------

/** @param {string} jsonFile */
async function readCurrentMeshJson(jsonFile) {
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
  if (!isRecord(data) || data.format !== MESH_FORMAT || data.version !== MESH_VERSION) {
    throw new Error('LABEL_INVALID');
  }
  return { stamp: makeStamp(st), rawText, data };
}

/**
 * Reads a mesh sidecar (`<mesh>.mesh.json` + optional `<mesh>.facelabel`).
 * Throws `LABEL_INVALID` on wrong format/version, `faces` mismatch, or `.facelabel` size mismatch.
 * @param {string} file
 * @param {number} [faceCount]
 * @returns {Promise<{ instances: import('./pc3d.js').Pc3dInstance[], labels: Uint32Array | null, stamp: string | null, extra: Record<string, unknown> }>}
 */
export async function readMeshLabels(file, faceCount) {
  const { stamp, data } = await readCurrentMeshJson(meshJsonPath(file));
  if (!data) {
    return { instances: [], labels: null, stamp: null, extra: {} };
  }
  if (typeof data.faces !== 'number' || !Number.isInteger(data.faces) || data.faces < 0) {
    throw new Error('LABEL_INVALID');
  }
  if (faceCount !== undefined && data.faces !== faceCount) {
    throw new Error('LABEL_INVALID');
  }
  const expectedFaces = faceCount ?? data.faces;

  const instances = checkInstances(data.instances ?? [], 'LABEL_INVALID');
  /** @type {Uint32Array | null} */
  let labels = null;
  if (data.file !== undefined && data.file !== null) {
    const expectedName = path.basename(meshLabelPath(file));
    if (typeof data.file !== 'string' || data.file !== expectedName) throw new Error('LABEL_INVALID');
    labels = await readLabelBinary(meshLabelPath(file), expectedFaces);
  }

  return {
    instances,
    labels,
    stamp,
    extra: extractExtra(data, MESH_TOP_KNOWN_KEYS),
  };
}

/**
 * Validates page edit input for a mesh file.
 * @param {unknown} value
 * @param {number} faceCount
 * @returns {{ instances: import('./pc3d.js').Pc3dInstance[], labels: Uint32Array | null, faceCount: number, vertices?: number }}
 */
export function checkMeshEdit(value, faceCount) {
  const errCode = 'PC3D_BAD_REQUEST';
  if (!isRecord(value)) throw new Error(errCode);
  if (!Number.isInteger(faceCount) || faceCount < 0) throw new Error(errCode);

  const instances = checkInstances(value.instances ?? [], errCode);
  /** @type {Uint32Array | null} */
  let labels = null;
  if (value.labels !== null && value.labels !== undefined) {
    if (!(value.labels instanceof Uint32Array) || value.labels.length !== faceCount) throw new Error(errCode);
    const arr = value.labels;
    for (let i = 0; i < faceCount; i++) {
      if ((arr[i] & 0xffff) > LIMITS.MAX_CLASSES) throw new Error(errCode);
    }
    labels = arr;
  }

  let vertices;
  if (value.vertices !== undefined) {
    if (typeof value.vertices !== 'number' || !Number.isInteger(value.vertices) || value.vertices < 0) {
      throw new Error(errCode);
    }
    vertices = value.vertices;
  }

  return {
    instances,
    labels,
    faceCount,
    ...(vertices !== undefined ? { vertices } : {}),
  };
}

/**
 * Atomically writes mesh sidecar (`.facelabel` first, then `.mesh.json`).
 * Re-reads JSON stamp first (`LABEL_CONFLICT` on mismatch), preserves unknown top-level fields,
 * skips creating files for empty unlabeled meshes, and empties (without deleting) an existing sidecar.
 * @param {string} file
 * @param {MeshEdit} edit
 * @param {string | null} baseStamp
 * @returns {Promise<{ stamp: string | null }>}
 */
export async function writeMeshLabels(file, edit, baseStamp) {
  const jsonFile = meshJsonPath(file);
  const labelFile = meshLabelPath(file);
  const { stamp: currentStamp, rawText, data } = await readCurrentMeshJson(jsonFile).catch((err) => {
    if (err instanceof Error && err.message === 'LABEL_INVALID') throw err;
    throw new Error('LABEL_SAVE_FAILED');
  });

  if (currentStamp !== baseStamp) throw new Error('LABEL_CONFLICT');

  const faceCount = edit.faceCount ?? (edit.labels ? edit.labels.length : typeof data?.faces === 'number' ? data.faces : undefined);
  if (faceCount === undefined || !Number.isInteger(faceCount) || faceCount < 0) throw new Error('PC3D_BAD_REQUEST');
  if (data && data.faces !== faceCount) throw new Error('LABEL_INVALID');
  const checked = checkMeshEdit(edit, faceCount);

  const prevLabelFile = typeof data?.file === 'string' ? data.file : null;
  const prevLabelStamp = typeof data?.stamp === 'string' ? data.stamp : null;
  const labelsNonZero = checked.labels ? hasNonZeroLabel(checked.labels) : false;

  if (!data && checked.instances.length === 0 && !labelsNonZero) {
    return { stamp: null };
  }

  /** @type {string | null} */
  let outFile = null;
  /** @type {string | null} */
  let outStamp = null;

  if (checked.labels !== null) {
    if (labelsNonZero || prevLabelFile) {
      const bytes = encodeLabelBinary(checked.labels);
      const unchanged = prevLabelFile ? await unchangedBinaryStamp(labelFile, bytes) : null;
      outStamp = unchanged ?? (await writeAtomic(labelFile, bytes, 'LABEL_SAVE_FAILED'));
      outFile = path.basename(labelFile);
    }
  } else if (prevLabelFile) {
    outFile = prevLabelFile;
    outStamp = prevLabelStamp;
  }

  const vertices =
    checked.vertices ?? (typeof data?.vertices === 'number' && Number.isInteger(data.vertices) ? data.vertices : 0);

  /** @type {Record<string, unknown>} */
  const out = {
    ...(data ?? {}),
    format: MESH_FORMAT,
    version: MESH_VERSION,
    faces: faceCount,
    vertices,
  };
  if (outFile !== null) out.file = outFile;
  else delete out.file;
  if (outStamp !== null) out.stamp = outStamp;
  else delete out.stamp;
  out.instances = checked.instances;

  const text = `${JSON.stringify(out, null, 2)}\n`;
  if (rawText !== null && text === rawText) {
    return { stamp: currentStamp };
  }

  const newStamp = await writeAtomic(jsonFile, text, 'LABEL_SAVE_FAILED');
  return { stamp: newStamp };
}
