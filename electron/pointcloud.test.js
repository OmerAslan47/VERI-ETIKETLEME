// Driving-LiDAR point cloud reader, writer and batch converter tests; all test files are generated in os.tmpdir().
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import {
  POINT_EXTENSIONS, TARGETS, WARNINGS,
  convertPointClouds, listPointClouds, lzfDecompress, outputBase, readPointCloud, writePointCloud,
} from './pointcloud.js';

const root = mkdtempSync(path.join(tmpdir(), 'pointcloud-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

let seq = 0;
/** @param {string} name */
const tmp = (name) => path.join(root, `${++seq}-${name}`);

/** Literal-only LZF encoder (runs of up to 32 bytes). @param {Uint8Array} data */
function lzfEncodeLiterals(data) {
  /** @type {number[]} */
  const out = [];
  for (let i = 0; i < data.length; i += 32) {
    const len = Math.min(32, data.length - i);
    out.push(len - 1);
    for (let j = 0; j < len; j++) out.push(data[i + j]);
  }
  return Buffer.from(out);
}

/** Packs float32 rows into a little-endian .bin buffer. @param {number[][]} rows */
function makeBin(rows) {
  const cols = rows[0]?.length ?? 4;
  const buf = Buffer.alloc(rows.length * cols * 4);
  for (let r = 0; r < rows.length; r++)
    for (let c = 0; c < cols; c++) buf.writeFloatLE(rows[r][c], (r * cols + c) * 4);
  return buf;
}

/** Builds an .npy file buffer (version 1, 2 or 3).
 * @param {number[][]} rows @param {{ descr?: string, fortran?: boolean, shape?: number[], version?: 1 | 2 | 3 }} [opts] */
function makeNpy(rows, { descr = '<f4', fortran = false, shape, version = 1 } = {}) {
  const cols = rows[0]?.length ?? 4;
  const dims = shape ?? [rows.length, cols];
  const shapeStr = dims.length === 1 ? `(${dims[0]},)` : `(${dims.join(', ')})`;
  const dict = `{'descr': '${descr}', 'fortran_order': ${fortran ? 'True' : 'False'}, 'shape': ${shapeStr}, }`;
  const hStart = version === 1 ? 10 : 12;
  const hLen = Math.ceil((hStart + dict.length + 1) / 64) * 64 - hStart;
  const head = Buffer.alloc(hStart + hLen);
  Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]).copy(head, 0);
  head[6] = version;
  head[7] = 0;
  if (version === 1) head.writeUInt16LE(hLen, 8);
  else head.writeUInt32LE(hLen, 8);
  head.write(dict + ' '.repeat(hLen - dict.length - 1) + '\n', hStart, 'latin1');
  const item = descr.endsWith('8') ? 8 : 4;
  const data = Buffer.alloc(rows.length * cols * item);
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < cols; c++) {
      const off = (r * cols + c) * item;
      if (descr === '<f8') data.writeDoubleLE(rows[r][c], off);
      else if (descr === '<f4') data.writeFloatLE(rows[r][c], off);
      else data.writeInt32LE(rows[r][c], off);
    }
  }
  return Buffer.concat([head, data]);
}

/** Builds a PCD file in ascii, binary or binary_compressed mode.
 * @param {{ name: string, size: number, type: 'I' | 'U' | 'F', count?: number }[]} cols
 * @param {number[][]} rows @param {'ascii' | 'binary' | 'binary_compressed'} mode
 * @param {{ height?: number, viewpoint?: string, crlf?: boolean, omitPoints?: boolean }} [opts] */
function makePcd(cols, rows, mode, { height = 1, viewpoint = '0 0 0 1 0 0 0', crlf = false, omitPoints = false } = {}) {
  const nl = crlf ? '\r\n' : '\n';
  const width = height > 0 ? rows.length / height : 0;
  const headerLines = [
    '# .PCD v0.7 - Point Cloud Data file format',
    'VERSION 0.7',
    `FIELDS ${cols.map((c) => c.name).join(' ')}`,
    `SIZE ${cols.map((c) => c.size).join(' ')}`,
    `TYPE ${cols.map((c) => c.type).join(' ')}`,
    `COUNT ${cols.map((c) => c.count ?? 1).join(' ')}`,
    `WIDTH ${width}`,
    `HEIGHT ${height}`,
    ...(viewpoint ? [`VIEWPOINT ${viewpoint}`] : []),
    ...(!omitPoints ? [`POINTS ${rows.length}`] : []),
    `DATA ${mode}`,
  ];
  const head = Buffer.from(headerLines.join(nl) + nl, 'latin1');
  /** @param {DataView} dv @param {number} off @param {'I' | 'U' | 'F'} tc @param {number} sz @param {number} val */
  const put = (dv, off, tc, sz, val) => {
    if (tc === 'F') { if (sz === 4) dv.setFloat32(off, val, true); else dv.setFloat64(off, val, true); }
    else if (tc === 'I') { if (sz === 1) dv.setInt8(off, val); else if (sz === 2) dv.setInt16(off, val, true); else dv.setInt32(off, val, true); }
    else { if (sz === 1) dv.setUint8(off, val); else if (sz === 2) dv.setUint16(off, val, true); else dv.setUint32(off, val, true); }
  };
  if (mode === 'ascii') {
    const body = rows.map((row) => row.join(' ')).join(nl) + (rows.length ? nl : '');
    return Buffer.concat([head, Buffer.from(body, 'latin1')]);
  }
  const recBytes = cols.reduce((s, c) => s + c.size * (c.count ?? 1), 0);
  if (mode === 'binary') {
    const data = Buffer.alloc(rows.length * recBytes);
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let r = 0; r < rows.length; r++) {
      let off = r * recBytes, k = 0;
      for (const c of cols) {
        for (let j = 0; j < (c.count ?? 1); j++) { put(dv, off, c.type, c.size, rows[r][k++]); off += c.size; }
      }
    }
    return Buffer.concat([head, data]);
  }
  // binary_compressed: field-major order, then literal-only LZF
  const raw = Buffer.alloc(rows.length * recBytes);
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let fieldOff = 0, tokOff = 0;
  for (const c of cols) {
    const cnt = c.count ?? 1;
    for (let r = 0; r < rows.length; r++) {
      for (let j = 0; j < cnt; j++) put(dv, fieldOff + (r * cnt + j) * c.size, c.type, c.size, rows[r][tokOff + j]);
    }
    fieldOff += rows.length * c.size * cnt;
    tokOff += cnt;
  }
  const comp = lzfEncodeLiterals(raw);
  const sizes = Buffer.alloc(8);
  sizes.writeUInt32LE(comp.length, 0);
  sizes.writeUInt32LE(raw.length, 4);
  return Buffer.concat([head, sizes, comp]);
}

/** Builds a PLY file in ascii, binary_little_endian or binary_big_endian format.
 * @param {{ name: string, type: string }[]} props @param {number[][]} rows
 * @param {'ascii' | 'binary_little_endian' | 'binary_big_endian'} format
 * @param {{ extra?: string[], extraBody?: string, crlf?: boolean }} [opts] */
function makePly(props, rows, format, { extra = [], extraBody = '', crlf = false } = {}) {
  const nl = crlf ? '\r\n' : '\n';
  const head = Buffer.from([
    'ply',
    `format ${format} 1.0`,
    'comment generated for test',
    'obj_info test-info',
    `element vertex ${rows.length}`,
    ...props.map((p) => `property ${p.type} ${p.name}`),
    ...extra,
    'end_header',
  ].join(nl) + nl, 'latin1');
  if (format === 'ascii') {
    const body = rows.map((r) => r.join(' ')).join(nl) + (rows.length ? nl : '') + extraBody;
    return Buffer.concat([head, Buffer.from(body, 'latin1')]);
  }
  const le = format === 'binary_little_endian';
  /** @type {Record<string, number>} */
  const szMap = { char: 1, int8: 1, uchar: 1, uint8: 1, short: 2, int16: 2, ushort: 2, uint16: 2, int: 4, int32: 4, uint: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
  const recBytes = props.reduce((s, p) => s + szMap[p.type], 0);
  const data = Buffer.alloc(rows.length * recBytes);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let r = 0; r < rows.length; r++) {
    let off = r * recBytes;
    for (let k = 0; k < props.length; k++) {
      const t = props[k].type, v = rows[r][k];
      if (t === 'char' || t === 'int8') dv.setInt8(off, v);
      else if (t === 'uchar' || t === 'uint8') dv.setUint8(off, v);
      else if (t === 'short' || t === 'int16') dv.setInt16(off, v, le);
      else if (t === 'ushort' || t === 'uint16') dv.setUint16(off, v, le);
      else if (t === 'int' || t === 'int32') dv.setInt32(off, v, le);
      else if (t === 'uint' || t === 'uint32') dv.setUint32(off, v, le);
      else if (t === 'float' || t === 'float32') dv.setFloat32(off, v, le);
      else dv.setFloat64(off, v, le);
      off += szMap[t];
    }
  }
  return Buffer.concat([head, data, Buffer.from(extraBody, 'latin1')]);
}

/** @param {import('./pointcloud.js').Cloud} cloud @param {string} name */
const col = (cloud, name) => {
  const f = cloud.fields.find((x) => x.name === name);
  assert.ok(f, `missing field ${name}`);
  return Array.from(f.data);
};

test('exports and outputBase match specification', () => {
  assert.deepEqual(POINT_EXTENSIONS, ['.bin', '.npy', '.pcd', '.ply']);
  assert.deepEqual(TARGETS, ['bin', 'npy', 'pcd', 'ply']);
  assert.deepEqual(WARNINGS, [
    'fieldDropped', 'intensityFilled', 'nonFinite', 'typeNarrowed',
    'elementsIgnored', 'organized', 'viewpoint', 'duplicateName',
  ]);
  assert.equal(outputBase('000001.bin'), '000001');
  assert.equal(outputBase('n015__LIDAR_TOP__1532.pcd.bin'), 'n015__LIDAR_TOP__1532');
  assert.equal(outputBase('/a/b/n015__LIDAR_TOP__1532.PCD.BIN'), 'n015__LIDAR_TOP__1532');
  assert.equal(outputBase('scan.PLY'), 'scan');
  assert.equal(outputBase('dir/a.b.ply'), 'a.b');
});

test('every source format x every target round-trips with equal values', async () => {
  // Exact binary-representable values so float32 and float64 compare equal.
  const pts4 = [[1.5, -2.25, 0.5, 12.5], [3.0, 4.0, -1.75, 0.25], [-0.5, 0.125, 8.0, 1.0]];
  const pts5 = [[1.5, -2.25, 0.5, 12.5, 3], [3.0, 4.0, -1.75, 0.25, 15], [-0.5, 0.125, 8.0, 1.0, 31]];
  const pcdCols = [
    { name: 'x', size: 4, type: /** @type {'F'} */ ('F') },
    { name: 'y', size: 4, type: /** @type {'F'} */ ('F') },
    { name: 'z', size: 4, type: /** @type {'F'} */ ('F') },
    { name: 'intensity', size: 4, type: /** @type {'F'} */ ('F') },
  ];
  const plyProps = [{ name: 'x', type: 'float' }, { name: 'y', type: 'float' }, { name: 'z', type: 'float' }, { name: 'intensity', type: 'float' }];

  /** @type {{ label: string, file: string, binColumns?: 4 | 5, expectRing?: boolean }[]} */
  const sources = [
    { label: 'bin4', file: tmp('src4.bin'), binColumns: 4 },
    { label: 'bin5', file: tmp('src5.bin'), binColumns: 5, expectRing: true },
    { label: 'npy-f4', file: tmp('src-f4.npy') },
    { label: 'npy-f8', file: tmp('src-f8.npy') },
    { label: 'pcd-ascii', file: tmp('src-a.pcd') },
    { label: 'pcd-binary', file: tmp('src-b.pcd') },
    { label: 'pcd-compressed', file: tmp('src-c.pcd') },
    { label: 'ply-ascii', file: tmp('src-a.ply') },
    { label: 'ply-le', file: tmp('src-le.ply') },
    { label: 'ply-be', file: tmp('src-be.ply') },
  ];
  writeFileSync(sources[0].file, makeBin(pts4));
  writeFileSync(sources[1].file, makeBin(pts5));
  writeFileSync(sources[2].file, makeNpy(pts4, { descr: '<f4' }));
  writeFileSync(sources[3].file, makeNpy(pts4, { descr: '<f8' }));
  writeFileSync(sources[4].file, makePcd(pcdCols, pts4, 'ascii'));
  writeFileSync(sources[5].file, makePcd(pcdCols, pts4, 'binary'));
  writeFileSync(sources[6].file, makePcd(pcdCols, pts4, 'binary_compressed'));
  writeFileSync(sources[7].file, makePly(plyProps, pts4, 'ascii'));
  writeFileSync(sources[8].file, makePly(plyProps, pts4, 'binary_little_endian'));
  writeFileSync(sources[9].file, makePly(plyProps, pts4, 'binary_big_endian'));

  for (const src of sources) {
    const cloud = await readPointCloud(src.file, src.binColumns ? { binColumns: src.binColumns } : undefined);
    assert.equal(cloud.count, 3, src.label);
    for (const target of TARGETS) {
      const out = tmp(`${src.label}-to.${target}`);
      const wr = await writePointCloud(cloud, out, target);
      const back = await readPointCloud(out);
      assert.equal(back.count, 3, `${src.label}->${target}`);
      assert.deepEqual(col(back, 'x'), pts4.map((p) => p[0]), `${src.label}->${target} x`);
      assert.deepEqual(col(back, 'y'), pts4.map((p) => p[1]), `${src.label}->${target} y`);
      assert.deepEqual(col(back, 'z'), pts4.map((p) => p[2]), `${src.label}->${target} z`);
      assert.deepEqual(col(back, 'intensity'), pts4.map((p) => p[3]), `${src.label}->${target} intensity`);
      if (src.expectRing) {
        if (target === 'bin' || target === 'npy') {
          assert.deepEqual(wr.dropped, ['ring'], `${src.label}->${target} dropped`);
        } else {
          assert.deepEqual(col(back, 'ring'), pts5.map((p) => p[4]), `${src.label}->${target} ring`);
        }
      }
    }
  }
});

test('lzfDecompress passes verified vectors and rejects corrupt streams', () => {
  assert.equal(Buffer.from(lzfDecompress(new Uint8Array([2, 97, 98, 99, 32, 2]), 6)).toString('ascii'), 'abcabc');
  assert.equal(Buffer.from(lzfDecompress(new Uint8Array([2, 97, 98, 99, 224, 0, 2]), 12)).toString('ascii'), 'abcabcabcabc');
  assert.equal(lzfDecompress(new Uint8Array([]), 0).length, 0);
  // Corrupt cases: short literal, truncated backref, negative ref, overflow outLength, short output, truncated extended len
  const bad = [
    [new Uint8Array([5, 97, 98]), 6],
    [new Uint8Array([2, 97, 98, 99, 32]), 6],
    [new Uint8Array([0, 97, 32, 5]), 4],
    [new Uint8Array([2, 97, 98, 99, 32, 2]), 5],
    [new Uint8Array([2, 97, 98, 99, 32, 2]), 7],
    [new Uint8Array([2, 97, 98, 99, 224, 0]), 12],
  ];
  for (const [inp, len] of /** @type {[Uint8Array, number][]} */ (bad)) {
    assert.throws(() => lzfDecompress(inp, len), { message: 'PC_INVALID' });
  }
});

test('PCD: all 8 types, _ padding, COUNT 3 dropped, rgb F ascii/binary, rgba U, HEIGHT 2, VIEWPOINT, nan, CRLF', async () => {
  const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
  u32[0] = 0x00ab3456;
  const rgbFloat = f32[0];
  const cols = [
    { name: 'x', size: 4, type: /** @type {'F'} */ ('F') },
    { name: 'y', size: 4, type: /** @type {'F'} */ ('F') },
    { name: 'z', size: 4, type: /** @type {'F'} */ ('F') },
    { name: '_', size: 1, type: /** @type {'U'} */ ('U'), count: 4 },
    { name: 'vec3', size: 4, type: /** @type {'F'} */ ('F'), count: 3 },
    { name: 'a_i8', size: 1, type: /** @type {'I'} */ ('I') },
    { name: 'a_u8', size: 1, type: /** @type {'U'} */ ('U') },
    { name: 'a_i16', size: 2, type: /** @type {'I'} */ ('I') },
    { name: 'a_u16', size: 2, type: /** @type {'U'} */ ('U') },
    { name: 'a_i32', size: 4, type: /** @type {'I'} */ ('I') },
    { name: 'a_u32', size: 4, type: /** @type {'U'} */ ('U') },
    { name: 'a_f32', size: 4, type: /** @type {'F'} */ ('F') },
    { name: 'a_f64', size: 8, type: /** @type {'F'} */ ('F') },
    { name: 'rgb', size: 4, type: /** @type {'F'} */ ('F') },
  ];
  const rows = [
    [1, 2, 3, 0, 0, 0, 0, 9, 8, 7, -120, 250, -30000, 60000, -1000000, 3000000000, 1.5, 1e-12, rgbFloat],
    [4, 5, 6, 1, 2, 3, 4, 6, 5, 4, 127, 0, 32000, 1, 1000000, 42, -2.5, 3.141592653589793, rgbFloat],
  ];
  for (const mode of /** @type {const} */ (['ascii', 'binary', 'binary_compressed'])) {
    const file = tmp(`all-${mode}.pcd`);
    writeFileSync(file, makePcd(cols, rows, mode, { height: 2, viewpoint: '1 2 3 1 0 0 0', crlf: true }));
    const cloud = await readPointCloud(file);
    assert.equal(cloud.count, 2, mode);
    assert.deepEqual(cloud.dropped, ['vec3'], mode);
    assert.deepEqual(cloud.ignored, ['organized', 'viewpoint'], mode);
    assert.ok(!cloud.fields.some((f) => f.name === '_'), mode);
    assert.deepEqual(col(cloud, 'a_i8'), [-120, 127], mode);
    assert.deepEqual(col(cloud, 'a_u8'), [250, 0], mode);
    assert.deepEqual(col(cloud, 'a_i16'), [-30000, 32000], mode);
    assert.deepEqual(col(cloud, 'a_u16'), [60000, 1], mode);
    assert.deepEqual(col(cloud, 'a_i32'), [-1000000, 1000000], mode);
    assert.deepEqual(col(cloud, 'a_u32'), [3000000000, 42], mode);
    assert.deepEqual(col(cloud, 'a_f32'), [1.5, -2.5], mode);
    assert.deepEqual(col(cloud, 'a_f64'), [1e-12, 3.141592653589793], mode);
    assert.deepEqual(col(cloud, 'red'), [0xab, 0xab], mode);
    assert.deepEqual(col(cloud, 'green'), [0x34, 0x34], mode);
    assert.deepEqual(col(cloud, 'blue'), [0x56, 0x56], mode);
  }
  // rgba U + nan tokens + CRLF + binary trailing bytes + numeric identity viewpoint
  const rgbaCols = [
    { name: 'x', size: 4, type: /** @type {'F'} */ ('F') },
    { name: 'y', size: 4, type: /** @type {'F'} */ ('F') },
    { name: 'z', size: 4, type: /** @type {'F'} */ ('F') },
    { name: 'rgba', size: 4, type: /** @type {'U'} */ ('U') },
  ];
  const rgbaBin = tmp('rgba.pcd');
  const rgbaBuf = makePcd(rgbaCols, [[1, 2, 3, 0xcd112233]], 'binary', { viewpoint: '0.0 0.0 0.0 1.0 0.0 0.0 0.0' });
  writeFileSync(rgbaBin, Buffer.concat([rgbaBuf, Buffer.from([9, 9, 9])])); // trailing bytes ignored
  const rc = await readPointCloud(rgbaBin);
  assert.deepEqual(rc.ignored, []);
  assert.deepEqual([col(rc, 'red'), col(rc, 'green'), col(rc, 'blue'), col(rc, 'alpha')], [[0x11], [0x22], [0x33], [0xcd]]);
  // Write back as PCD -> packed as 'rgba' TYPE U SIZE 4
  const rgbaOut = tmp('rgba-out.pcd');
  const wr = await writePointCloud(rc, rgbaOut, 'pcd');
  assert.deepEqual(wr.fields, ['x', 'y', 'z', 'rgba']);
  assert.match(readFileSync(rgbaOut, 'latin1'), /FIELDS x y z rgba\nSIZE 4 4 4 4\nTYPE F F F U\n/);
  const backRgba = await readPointCloud(rgbaOut);
  assert.deepEqual([col(backRgba, 'red'), col(backRgba, 'green'), col(backRgba, 'blue'), col(backRgba, 'alpha')], [[0x11], [0x22], [0x33], [0xcd]]);

  // ASCII PCD with nan / +inf / -inf tokens removed and counted
  const nanFile = tmp('nan.pcd');
  writeFileSync(nanFile, [
    'VERSION 0.7', 'FIELDS x y z rgba', 'SIZE 4 4 4 4', 'TYPE F F F U', 'WIDTH 4', 'HEIGHT 1', 'DATA ascii',
    '1 2 3 4278255615', 'nan 2 3 0', '1 +inf 3 0', '1 2 -Infinity 0',
  ].join('\r\n') + '\r\n');
  const nc = await readPointCloud(nanFile);
  assert.equal(nc.count, 1);
  assert.equal(nc.nonFinite, 3);
  assert.deepEqual([col(nc, 'red'), col(nc, 'green'), col(nc, 'blue'), col(nc, 'alpha')], [[0x00], [0xff], [0xff], [0xff]]);

  // PCD unsupported variants: I8, U8, unknown DATA, missing z
  const i8 = tmp('i8.pcd');
  writeFileSync(i8, 'FIELDS x y z ts\nSIZE 4 4 4 8\nTYPE F F F U\nWIDTH 0\nHEIGHT 1\nDATA binary\n');
  await assert.rejects(readPointCloud(i8), { message: 'PC_UNSUPPORTED' });
  const badData = tmp('unk.pcd');
  writeFileSync(badData, 'FIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nWIDTH 0\nHEIGHT 1\nDATA lz4\n');
  await assert.rejects(readPointCloud(badData), { message: 'PC_UNSUPPORTED' });
  const noZ = tmp('noz.pcd');
  writeFileSync(noZ, 'FIELDS x y\nSIZE 4 4\nTYPE F F\nWIDTH 0\nHEIGHT 1\nDATA binary\n');
  await assert.rejects(readPointCloud(noZ), { message: 'PC_UNSUPPORTED' });
});

test('PLY: face element, list/order errors, scalar_intensity alias, uchar RGB packed to PCD rgb', async () => {
  const file = tmp('mesh.ply');
  const props = [
    { name: 'Z', type: 'float32' }, { name: 'Y', type: 'float32' }, { name: 'X', type: 'float32' },
    { name: 'scalar_intensity', type: 'float32' }, { name: 'remission', type: 'float32' },
    { name: 'red', type: 'uchar' }, { name: 'green', type: 'uchar' }, { name: 'blue', type: 'uchar' },
  ];
  const rows = [[3, 2, 1, 0.75, 9, 10, 20, 30], [6, 5, 4, 0.25, 8, 255, 128, 0]];
  writeFileSync(file, makePly(props, rows, 'ascii', {
    extra: ['element face 1', 'property list uchar int vertex_indices'],
    extraBody: '3 0 1 0\n',
    crlf: true,
  }));
  const cloud = await readPointCloud(file);
  assert.deepEqual(cloud.ignored, ['elements']);
  assert.deepEqual(cloud.fields.map((f) => f.name), ['x', 'y', 'z', 'intensity', 'remission', 'red', 'green', 'blue']);
  assert.deepEqual(col(cloud, 'x'), [1, 4]);
  assert.deepEqual(col(cloud, 'intensity'), [0.75, 0.25]);
  assert.deepEqual(col(cloud, 'remission'), [9, 8]); // only first intensity alias renamed
  assert.deepEqual([col(cloud, 'red'), col(cloud, 'green'), col(cloud, 'blue')], [[10, 255], [20, 128], [30, 0]]);

  // Write as PCD -> red/green/blue packed into 'rgb' TYPE F SIZE 4 where red was
  const pcdOut = tmp('packed.pcd');
  const wr = await writePointCloud(cloud, pcdOut, 'pcd');
  assert.deepEqual(wr.fields, ['x', 'y', 'z', 'intensity', 'remission', 'rgb']);
  assert.match(readFileSync(pcdOut, 'latin1'), /FIELDS x y z intensity remission rgb\nSIZE 4 4 4 4 4 4\nTYPE F F F F F F\n/);
  const back = await readPointCloud(pcdOut);
  assert.deepEqual([col(back, 'red'), col(back, 'green'), col(back, 'blue')], [[10, 255], [20, 128], [30, 0]]);

  // List property in vertex -> PC_UNSUPPORTED
  const listV = tmp('listv.ply');
  writeFileSync(listV, 'ply\nformat ascii 1.0\nelement vertex 0\nproperty float x\nproperty float y\nproperty float z\nproperty list uchar int idx\nend_header\n');
  await assert.rejects(readPointCloud(listV), { message: 'PC_UNSUPPORTED' });
  // Vertex not first -> PC_UNSUPPORTED
  const notFirst = tmp('notfirst.ply');
  writeFileSync(notFirst, 'ply\nformat ascii 1.0\nelement face 0\nproperty list uchar int idx\nelement vertex 0\nproperty float x\nproperty float y\nproperty float z\nend_header\n');
  await assert.rejects(readPointCloud(notFirst), { message: 'PC_UNSUPPORTED' });
});

test('.bin size check, .npy v2.0, fortran_order, C=3 intensityFilled, f8 narrowed, and written npy header', async () => {
  const badBin = tmp('bad.bin');
  writeFileSync(badBin, Buffer.alloc(18));
  await assert.rejects(readPointCloud(badBin), { message: 'PC_BIN_SIZE' });
  await assert.rejects(readPointCloud(badBin, { binColumns: 5 }), { message: 'PC_BIN_SIZE' });

  const fortranNpy = tmp('fortran.npy');
  writeFileSync(fortranNpy, makeNpy([[1, 2, 3, 4]], { fortran: true }));
  await assert.rejects(readPointCloud(fortranNpy), { message: 'PC_UNSUPPORTED' });

  const structNpy = tmp('struct.npy');
  const sDict = "{'descr': [('x', '<f4'), ('y', '<f4'), ('z', '<f4')], 'fortran_order': False, 'shape': (1,), }\n";
  const sHead = Buffer.alloc(10 + sDict.length);
  Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]).copy(sHead, 0);
  sHead[6] = 1;
  sHead.writeUInt16LE(sDict.length, 8);
  sHead.write(sDict, 10, 'latin1');
  writeFileSync(structNpy, Buffer.concat([sHead, Buffer.alloc(12)]));
  await assert.rejects(readPointCloud(structNpy), { message: 'PC_UNSUPPORTED' });

  // NPY v2.0 read + C=5 column names
  const v2 = tmp('v2.npy');
  writeFileSync(v2, makeNpy([[1, 2, 3, 4, 5], [6, 7, 8, 9, 10]], { version: 2 }));
  const c2 = await readPointCloud(v2);
  assert.deepEqual(c2.fields.map((f) => f.name), ['x', 'y', 'z', 'intensity', 'col4']);
  assert.deepEqual(col(c2, 'col4'), [5, 10]);

  // C=3 f8 with non-float32-exact value -> intensityFilled + narrowed + exact written npy header
  const c3 = tmp('c3-f8.npy');
  writeFileSync(c3, makeNpy([[0.1, 2.0, 3.0], [4.5, 5.5, 6.5]], { descr: '<f8' }));
  const cloud3 = await readPointCloud(c3);
  assert.deepEqual(cloud3.fields.map((f) => f.name), ['x', 'y', 'z']);
  const outNpy = tmp('written.npy');
  const wr = await writePointCloud(cloud3, outNpy, 'npy');
  assert.equal(wr.intensityFilled, true);
  assert.equal(wr.narrowed, true);
  assert.deepEqual(wr.fields, ['x', 'y', 'z', 'intensity']);
  const raw = readFileSync(outNpy);
  assert.equal(raw[6], 1);
  assert.equal(raw[7], 0);
  const hLen = raw.readUInt16LE(8);
  assert.equal((10 + hLen) % 64, 0);
  const hText = raw.toString('latin1', 10, 10 + hLen);
  assert.ok(hText.endsWith('\n'));
  assert.equal(hText.trimEnd(), "{'descr': '<f4', 'fortran_order': False, 'shape': (2, 4), }");
  assert.equal(raw.length, 10 + hLen + 2 * 16);
  const back = await readPointCloud(outNpy);
  assert.deepEqual(col(back, 'intensity'), [0, 0]);
});

test('non-finite points are removed from every field and counted; empty clouds round-trip', async () => {
  const file = tmp('nonfin.bin');
  writeFileSync(file, makeBin([[1, 2, 3, 10], [NaN, 2, 3, 20], [4, Infinity, 6, 30], [7, 8, -Infinity, 40], [9, 10, 11, 50]]));
  const cloud = await readPointCloud(file);
  assert.equal(cloud.count, 2);
  assert.equal(cloud.nonFinite, 3);
  assert.deepEqual(col(cloud, 'x'), [1, 9]);
  assert.deepEqual(col(cloud, 'intensity'), [10, 50]);

  const emptyBin = tmp('empty.bin');
  writeFileSync(emptyBin, Buffer.alloc(0));
  const empty = await readPointCloud(emptyBin);
  assert.equal(empty.count, 0);
  for (const target of TARGETS) {
    const out = tmp(`empty-out.${target}`);
    await writePointCloud(empty, out, target);
    const back = await readPointCloud(out);
    assert.equal(back.count, 0, target);
    assert.deepEqual(back.fields.map((f) => f.name), ['x', 'y', 'z', 'intensity'], target);
  }
});

test('chunkBytes 7, 64 and default produce identical clouds for ascii and binary files', async () => {
  const rows = Array.from({ length: 15 }, (_, i) => [i + 0.5, -i * 1.25, i * 0.25, i * 10]);
  const pcdCols = ['x', 'y', 'z', 'intensity'].map((name) => ({ name, size: 4, type: /** @type {'F'} */ ('F') }));
  const plyProps = ['x', 'y', 'z', 'intensity'].map((name) => ({ name, type: 'float' }));
  const files = [
    [tmp('chunk.bin'), makeBin(rows)],
    [tmp('chunk.npy'), makeNpy(rows)],
    [tmp('chunk-a.pcd'), makePcd(pcdCols, rows, 'ascii')],
    [tmp('chunk-b.pcd'), makePcd(pcdCols, rows, 'binary')],
    [tmp('chunk-a.ply'), makePly(plyProps, rows, 'ascii')],
    [tmp('chunk-b.ply'), makePly(plyProps, rows, 'binary_big_endian')],
  ];
  for (const [f, data] of /** @type {[string, Buffer][]} */ (files)) {
    writeFileSync(f, data);
    const base = await readPointCloud(f);
    for (const chunkBytes of [7, 64]) {
      const got = await readPointCloud(f, { chunkBytes });
      assert.deepEqual(got, base, `${path.basename(f)} chunkBytes=${chunkBytes}`);
    }
  }
});

test('corrupt and truncated inputs throw PC_INVALID; unsupported ext throws PC_UNSUPPORTED', async () => {
  const truncBin = tmp('trunc.pcd');
  const goodPcd = makePcd([{ name: 'x', size: 4, type: 'F' }, { name: 'y', size: 4, type: 'F' }, { name: 'z', size: 4, type: 'F' }], [[1, 2, 3], [4, 5, 6]], 'binary');
  writeFileSync(truncBin, goodPcd.subarray(0, goodPcd.length - 5));
  await assert.rejects(readPointCloud(truncBin), { message: 'PC_INVALID' });

  const missLines = tmp('miss.ply');
  writeFileSync(missLines, 'ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nend_header\n1 2 3\n4 5 6\n');
  await assert.rejects(readPointCloud(missLines), { message: 'PC_INVALID' });

  const badTok = tmp('badtok.pcd');
  writeFileSync(badTok, 'FIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nWIDTH 1\nHEIGHT 1\nDATA ascii\n1 nope 3\n');
  await assert.rejects(readPointCloud(badTok), { message: 'PC_INVALID' });

  const noEnd = tmp('noend.ply');
  writeFileSync(noEnd, 'ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\n');
  await assert.rejects(readPointCloud(noEnd), { message: 'PC_INVALID' });

  const badMagic = tmp('bad.npy');
  writeFileSync(badMagic, Buffer.from('NOTNUMPY00000000'));
  await assert.rejects(readPointCloud(badMagic), { message: 'PC_INVALID' });

  const badPts = tmp('badpts.pcd');
  writeFileSync(badPts, 'FIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nWIDTH 2\nHEIGHT 1\nPOINTS 3\nDATA ascii\n1 2 3\n4 5 6\n');
  await assert.rejects(readPointCloud(badPts), { message: 'PC_INVALID' });

  const badExt = tmp('cloud.las');
  writeFileSync(badExt, Buffer.alloc(16));
  await assert.rejects(readPointCloud(badExt), { message: 'PC_UNSUPPORTED' });
});

test('listPointClouds, writePointCloud wx guard, and convertPointClouds batch/progress/cancel/errors', async () => {
  // listPointClouds: skips subfolders and other extensions, sorts by name
  const dir = tmp('list-dir');
  mkdirSync(path.join(dir, 'sub.bin'), { recursive: true });
  writeFileSync(path.join(dir, 'b.pcd'), '');
  writeFileSync(path.join(dir, 'a.PLY'), '');
  writeFileSync(path.join(dir, 'c.txt'), '');
  writeFileSync(path.join(dir, '0.bin'), '');
  writeFileSync(path.join(dir, 'sub.bin', 'inner.bin'), '');
  assert.deepEqual(await listPointClouds(dir), [
    path.join(dir, '0.bin'), path.join(dir, 'a.PLY'), path.join(dir, 'b.pcd'),
  ]);

  // writePointCloud refuses existing file and unknown target
  const existing = tmp('exists.bin');
  writeFileSync(existing, Buffer.alloc(0));
  const tiny = await readPointCloud(existing);
  await assert.rejects(writePointCloud(tiny, existing, 'bin'), { code: 'EEXIST' });
  await assert.rejects(writePointCloud(tiny, tmp('badtarget.xyz'), 'las'), { message: 'PC_FAILED' });

  // convertPointClouds: 3 files including a case-insensitive duplicate (corrupt duplicate is skipped without reading)
  const f1 = tmp('n015__LIDAR_TOP__1.pcd.bin');
  const f2 = tmp('frame2.npy');
  const f3 = path.join(path.dirname(f1), path.basename(f1).replace('.pcd.bin', '.PLY').toUpperCase());
  writeFileSync(f1, makeBin([[1, 2, 3, 4], [5, 6, 7, 8]]));
  writeFileSync(f2, makeNpy([[0.1, 2, 3]], { descr: '<f8' }));
  writeFileSync(f3, 'this is corrupt but duplicate name skips without reading');
  const outDir = tmp('batch-out');
  mkdirSync(outDir);
  /** @type {[number, number][]} */
  const progress = [];
  const summary = await convertPointClouds([f1, f2, f3], outDir, {
    target: 'bin',
    onProgress: (d, t) => progress.push([d, t]),
  });
  assert.equal(summary.frames, 2);
  assert.equal(summary.points, 3);
  assert.deepEqual(summary.fields, ['x', 'y', 'z', 'intensity']);
  assert.equal(summary.warnings.duplicateName, 1);
  assert.equal(summary.warnings.intensityFilled, 1);
  assert.equal(summary.warnings.typeNarrowed, 1);
  assert.ok(progress.length >= 1);
  assert.equal(progress[progress.length - 1][0], progress[progress.length - 1][1]);
  assert.ok(progress[progress.length - 1][1] > 0);
  // Output file from .pcd.bin stripped both extensions
  assert.equal((await readPointCloud(path.join(outDir, `${outputBase(f1)}.bin`))).count, 2);

  // Abort before the run
  const ac1 = new AbortController();
  ac1.abort();
  await assert.rejects(convertPointClouds([f1], tmp('ab1'), { target: 'ply', signal: ac1.signal }), { message: 'CANCELLED' });

  // Abort in the middle (via onProgress on chunked read)
  const bigBin = tmp('big.bin');
  writeFileSync(bigBin, makeBin(Array.from({ length: 100 }, (_, i) => [i, i, i, 1])));
  const ac2 = new AbortController();
  const outMid = tmp('ab2');
  mkdirSync(outMid);
  await assert.rejects(
    convertPointClouds([bigBin, f2], outMid, { target: 'ply', chunkBytes: 32, signal: ac2.signal, onProgress: () => ac2.abort() }),
    { message: 'CANCELLED' },
  );

  // Error text 'PC_BIN_SIZE:<name>'
  const badSize = path.join(root, 'broken-size.bin');
  writeFileSync(badSize, Buffer.alloc(10));
  const outErr = tmp('err-out');
  mkdirSync(outErr);
  await assert.rejects(convertPointClouds([badSize], outErr, { target: 'pcd' }), { message: 'PC_BIN_SIZE:broken-size.bin' });

  // Error texts for PC_INVALID, PC_UNSUPPORTED, PC_FAILED (missing file), and binColumns applies to .bin only
  const badPcd = path.join(root, 'corrupt.pcd');
  writeFileSync(badPcd, 'not a pcd\n');
  await assert.rejects(convertPointClouds([badPcd], outErr, { target: 'ply' }), { message: 'PC_INVALID:corrupt.pcd' });
  const badExtFile = path.join(root, 'unsupported.las');
  writeFileSync(badExtFile, Buffer.alloc(8));
  await assert.rejects(convertPointClouds([badExtFile], outErr, { target: 'ply' }), { message: 'PC_UNSUPPORTED:unsupported.las' });
  await assert.rejects(convertPointClouds([path.join(root, 'missing-file.bin')], outErr, { target: 'ply' }), { message: 'PC_FAILED:missing-file.bin' });
});

test('extra edge cases: >1 MiB no-header, fs ENOENT propagation, all warnings & dropped union, binColumns only on .bin, mid-write cancel', async () => {
  // Missing file in readPointCloud propagates raw fs ENOENT
  await assert.rejects(readPointCloud(path.join(root, 'does-not-exist.bin')), { code: 'ENOENT' });

  // Header end past 1 MiB -> PC_INVALID
  const bigHeader = tmp('hugehead.ply');
  writeFileSync(bigHeader, 'ply\nformat ascii 1.0\n' + 'comment ' + 'x'.repeat(1024 * 1024 + 32) + '\nelement vertex 0\nend_header\n');
  await assert.rejects(readPointCloud(bigHeader), { message: 'PC_INVALID' });

  // NPY trailing byte -> PC_INVALID; NPY v3.0 read; NPY 1D shape and C=2 -> PC_UNSUPPORTED
  const npyExtra = tmp('extra.npy');
  writeFileSync(npyExtra, Buffer.concat([makeNpy([[1, 2, 3]]), Buffer.from([0])]));
  await assert.rejects(readPointCloud(npyExtra), { message: 'PC_INVALID' });
  const npyV3 = tmp('v3.npy');
  writeFileSync(npyV3, makeNpy([[1, 2, 3, 4]], { version: 3 }));
  assert.equal((await readPointCloud(npyV3)).count, 1);
  const npy1d = tmp('d1.npy');
  writeFileSync(npy1d, makeNpy([[1, 2, 3]], { shape: [3] }));
  await assert.rejects(readPointCloud(npy1d), { message: 'PC_UNSUPPORTED' });
  const npyC2 = tmp('c2.npy');
  writeFileSync(npyC2, makeNpy([[1, 2]]));
  await assert.rejects(readPointCloud(npyC2), { message: 'PC_UNSUPPORTED' });

  // PLY with zero-count face element does NOT set ignored 'elements'; alternate type names work
  const plyZero = tmp('zeroface.ply');
  const altProps = [
    { name: 'x', type: 'float64' }, { name: 'y', type: 'float64' }, { name: 'z', type: 'float64' },
    { name: 'REFLECTANCE', type: 'float32' },
    { name: 'c1', type: 'int8' }, { name: 'c2', type: 'uint8' }, { name: 'c3', type: 'int16' },
    { name: 'c4', type: 'uint16' }, { name: 'c5', type: 'int32' }, { name: 'c6', type: 'uint32' },
  ];
  writeFileSync(plyZero, makePly(altProps, [[1, 2, 3, 0.5, -5, 200, -500, 50000, -70000, 70000]], 'binary_little_endian', {
    extra: ['element face 0', 'property list uchar int vertex_indices'],
  }));
  const pz = await readPointCloud(plyZero);
  assert.deepEqual(pz.ignored, []);
  assert.deepEqual(col(pz, 'intensity'), [0.5]);
  assert.deepEqual([col(pz, 'c1'), col(pz, 'c2'), col(pz, 'c3'), col(pz, 'c4'), col(pz, 'c5'), col(pz, 'c6')], [[-5], [200], [-500], [50000], [-70000], [70000]]);

  // convertPointClouds: binColumns=5 applies to .bin only; all warnings and first-seen dropped union verified
  const bin5 = tmp('mix1.bin');
  writeFileSync(bin5, makeBin([[1, 2, 3, 4, 7]]));
  const pcdOrg = tmp('mix2.pcd');
  writeFileSync(pcdOrg, [
    'FIELDS x y z vec3 extra1', 'SIZE 4 4 4 4 4', 'TYPE F F F F F', 'COUNT 1 1 1 3 1',
    'WIDTH 2', 'HEIGHT 2', 'VIEWPOINT 0 0 1 1 0 0 0', 'DATA ascii',
    '1 2 3 0 0 0 9', 'nan 2 3 0 0 0 9', '4 5 6 0 0 0 8', '7 inf 9 0 0 0 8',
  ].join('\n') + '\n');
  const plyFace = tmp('mix3.ply');
  writeFileSync(plyFace, makePly(
    [{ name: 'x', type: 'double' }, { name: 'y', type: 'double' }, { name: 'z', type: 'double' }, { name: 'intensity', type: 'float' }, { name: 'extra1', type: 'float' }, { name: 'extra2', type: 'float' }],
    [[0.1, 2, 3, 1, 5, 6]],
    'binary_little_endian',
    { extra: ['element face 1', 'property list uchar int vertex_indices'], extraBody: '\x03\x00\x00\x00\x00' },
  ));
  const outAll = tmp('all-warn-out');
  mkdirSync(outAll);
  const sum = await convertPointClouds([bin5, pcdOrg, plyFace], outAll, { target: 'bin', binColumns: 5 });
  assert.equal(sum.frames, 3);
  assert.equal(sum.points, 4);
  assert.deepEqual(sum.fields, ['x', 'y', 'z', 'intensity']);
  assert.deepEqual(sum.dropped, ['ring', 'vec3', 'extra1', 'extra2']);
  assert.deepEqual(sum.warnings, {
    fieldDropped: 3, intensityFilled: 1, nonFinite: 2, typeNarrowed: 1,
    elementsIgnored: 1, organized: 1, viewpoint: 1, duplicateName: 0,
  });

  // writePointCloud aborts before write when signal already aborted
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(writePointCloud(pz, tmp('never.ply'), 'ply', { signal: ac.signal }), { message: 'CANCELLED' });
});

test('finalizeCloud prefers exact intensity (any case) over earlier alias and keeps field names unique', async () => {
  const pcd = tmp('alias-before-int.pcd');
  writeFileSync(pcd, [
    'VERSION 0.7',
    'FIELDS x y z reflectance intensity',
    'SIZE 4 4 4 4 4',
    'TYPE F F F F F',
    'COUNT 1 1 1 1 1',
    'WIDTH 2',
    'HEIGHT 1',
    'POINTS 2',
    'DATA ascii',
    '1 2 3 0.1 0.9',
    '4 5 6 0.2 0.8',
  ].join('\n') + '\n');
  const cloud = await readPointCloud(pcd);
  assert.deepEqual(cloud.fields.map((f) => f.name), ['x', 'y', 'z', 'reflectance', 'intensity']);
  assert.deepEqual(col(cloud, 'reflectance').map((v) => Math.round(v * 10)), [1, 2]);
  assert.deepEqual(col(cloud, 'intensity').map((v) => Math.round(v * 10)), [9, 8]);

  const outPcd = tmp('alias-before-int-out.pcd');
  await writePointCloud(cloud, outPcd, 'pcd');
  assert.match(readFileSync(outPcd, 'latin1'), /FIELDS x y z reflectance intensity\n/);

  const outPly = tmp('alias-before-int-out.ply');
  await writePointCloud(cloud, outPly, 'ply');
  assert.match(readFileSync(outPly, 'latin1'), /property float reflectance\nproperty float intensity\n/);

  const outBinDir = tmp('alias-before-int-bin');
  mkdirSync(outBinDir);
  const sum = await convertPointClouds([pcd], outBinDir, { target: 'bin' });
  assert.deepEqual(sum.fields, ['x', 'y', 'z', 'intensity']);
  assert.deepEqual(sum.dropped, ['reflectance']);
  const backBin = await readPointCloud(path.join(outBinDir, `${outputBase(pcd)}.bin`));
  assert.deepEqual(col(backBin, 'intensity').map((v) => Math.round(v * 10)), [9, 8]);

  const outNpy = tmp('alias-before-int-out.npy');
  const wrNpy = await writePointCloud(cloud, outNpy, 'npy');
  assert.deepEqual(wrNpy.fields, ['x', 'y', 'z', 'intensity']);
  assert.deepEqual(wrNpy.dropped, ['reflectance']);
  const backNpy = await readPointCloud(outNpy);
  assert.deepEqual(col(backNpy, 'intensity').map((v) => Math.round(v * 10)), [9, 8]);

  // Case-insensitive exact 'INTENSITY' after alias 'i'
  const ply = tmp('alias-before-upper-int.ply');
  writeFileSync(ply, makePly(
    [
      { name: 'x', type: 'float' }, { name: 'y', type: 'float' }, { name: 'z', type: 'float' },
      { name: 'i', type: 'float' }, { name: 'INTENSITY', type: 'float' },
    ],
    [[1, 2, 3, 5, 42]],
    'ascii',
  ));
  const cloudUpper = await readPointCloud(ply);
  assert.deepEqual(cloudUpper.fields.map((f) => f.name), ['x', 'y', 'z', 'i', 'intensity']);
  assert.deepEqual(col(cloudUpper, 'i'), [5]);
  assert.deepEqual(col(cloudUpper, 'intensity'), [42]);
});

test('readPointCloud keepNonFinite preserves row order and still counts nonFinite', async () => {
  const pcd = tmp('keep-nan.pcd');
  writeFileSync(pcd, [
    'VERSION 0.7', 'FIELDS x y z intensity', 'SIZE 4 4 4 4', 'TYPE F F F F',
    'WIDTH 5', 'HEIGHT 1', 'DATA ascii',
    '1 2 3 0.1', 'nan 2 3 0.2', '4 5 6 0.3', '7 inf 9 0.4', '10 11 12 0.5',
  ].join('\n') + '\n');

  // Default behavior drops non-finite rows
  const dropped = await readPointCloud(pcd);
  assert.equal(dropped.count, 3);
  assert.equal(dropped.nonFinite, 2);
  assert.deepEqual(col(dropped, 'x'), [1, 4, 10]);

  // keepNonFinite keeps all 5 rows in original order
  const kept = await readPointCloud(pcd, { keepNonFinite: true });
  assert.equal(kept.count, 5);
  assert.equal(kept.nonFinite, 2);
  const xs = kept.fields[0].data;
  const ys = kept.fields[1].data;
  const ints = kept.fields[3].data;
  assert.equal(xs[0], 1);
  assert.ok(Number.isNaN(xs[1]));
  assert.equal(xs[2], 4);
  assert.equal(ys[3], Infinity);
  assert.equal(xs[4], 10);
  assert.equal(Math.round(ints[1] * 10), 2);
  assert.equal(Math.round(ints[3] * 10), 4);
});
