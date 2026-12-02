// Semantic segmentation masks: PNG encode/decode (all 5 filters, zip-bomb guard, CRC), semantic.json schema,
// .mask.png read/write/conflict/all-zero deletion, scanner exclusions, COCO RLE, YOLO-seg contours and export.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { listImages as listConvertImages } from './convert.js';
import { listImages as listLabelmeImages } from './labelme.js';
import {
  buildPalette,
  checkSemanticSchema,
  crc32,
  decodeIndexedPng,
  encodeIndexedPng,
  exportSemantic,
  maskPath,
  maskToCocoRle,
  maskToContours,
  readMask,
  readSemanticSchema,
  writeMask,
  writeSemanticSchema,
} from './semantic.js';

const root = mkdtempSync(path.join(tmpdir(), 'semantic-test-'));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = path.join(root, `t${++n}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

/** Helper to craft raw PNGs with custom filter types, color types or corruptions for decoder tests.
 * @param {string} type @param {Uint8Array} data */
function makeChunk(type, data) {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  out.set(data, 8);
  out.writeUInt32BE(crc32(out, 4, 8 + data.length), 8 + data.length);
  return out;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** @param {number} a @param {number} b @param {number} c */
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Encodes a valid 8-bit PNG using a specific filter type per row (0..4) and colorType (0 or 3).
 * @param {Uint8Array} labels @param {number} width @param {number} height @param {number[]} rowFilters @param {0 | 3} colorType */
function craftPng(labels, width, height, rowFilters, colorType) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const stride = width + 1;
  const raw = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const f = rowFilters[y % rowFilters.length];
    raw[y * stride] = f;
    for (let x = 0; x < width; x++) {
      const cur = labels[y * width + x];
      const left = x > 0 ? labels[y * width + x - 1] : 0;
      const up = y > 0 ? labels[(y - 1) * width + x] : 0;
      const upLeft = x > 0 && y > 0 ? labels[(y - 1) * width + x - 1] : 0;
      let enc = cur;
      if (f === 1) enc = (cur - left) & 0xff;
      else if (f === 2) enc = (cur - up) & 0xff;
      else if (f === 3) enc = (cur - ((left + up) >> 1)) & 0xff;
      else if (f === 4) enc = (cur - paeth(left, up, upLeft)) & 0xff;
      raw[y * stride + 1 + x] = enc;
    }
  }
  const chunks = [PNG_SIG, makeChunk('IHDR', ihdr)];
  if (colorType === 3) chunks.push(makeChunk('PLTE', buildPalette()));
  chunks.push(makeChunk('IDAT', deflateSync(raw)), makeChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

test('PNG encode/decode round-trip: 16x12 and 4K (3840x2160) with signature, colorType=3, 768-byte PLTE', () => {
  const classes = [
    { id: 1, name: 'yol', color: '#804080' },
    { id: 2, name: 'araba', color: '#00008e' },
  ];
  const palette = buildPalette(classes);
  assert.equal(palette.length, 768);
  assert.deepEqual([...palette.subarray(3, 6)], [0x80, 0x40, 0x80]);
  assert.deepEqual([...palette.subarray(255 * 3, 256 * 3)], [0xc8, 0xc8, 0xc8]);

  const small = new Uint8Array(16 * 12);
  small.fill(1, 0, 40);
  small.fill(2, 40, 90);
  small.fill(255, 120, 150);
  const pngSmall = encodeIndexedPng(small, 16, 12, palette);
  assert.deepEqual([...pngSmall.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const decSmall = decodeIndexedPng(pngSmall);
  assert.equal(decSmall.width, 16);
  assert.equal(decSmall.height, 12);
  assert.equal(decSmall.colorType, 3);
  assert.equal(decSmall.palette?.length, 768);
  assert.deepEqual(decSmall.labels, small);

  // 4K round-trip
  const w = 3840, h = 2160;
  const big = new Uint8Array(w * h);
  for (let y = 100; y < 500; y++) big.fill(1, y * w + 200, y * w + 1200);
  for (let y = 600; y < 900; y++) big.fill(2, y * w + 500, y * w + 1500);
  for (let y = 1800; y < 2000; y++) big.fill(255, y * w + 100, y * w + 400);
  const pngBig = encodeIndexedPng(big, w, h, palette);
  assert.ok(pngBig.length < 200_000, `4K mask PNG should compress tightly, got ${pngBig.length}`);
  const decBig = decodeIndexedPng(pngBig);
  assert.equal(decBig.width, w);
  assert.equal(decBig.height, h);
  assert.ok(Buffer.from(decBig.labels).equals(Buffer.from(big)));
});

test('PNG decoder handles all 5 filter types (None, Sub, Up, Average, Paeth) and 8-bit grayscale', () => {
  const w = 25, h = 15;
  const data = new Uint8Array(w * h);
  for (let i = 0; i < data.length; i++) data[i] = (i * 37 + (i % 7) * 19) & 0xff;
  // Indexed with mixed filters 0..4
  const indexed = craftPng(data, w, h, [0, 1, 2, 3, 4], 3);
  assert.deepEqual(decodeIndexedPng(indexed).labels, data);
  // Grayscale (colorType 0) with mixed filters 4..0
  const gray = craftPng(data, w, h, [4, 3, 2, 1, 0], 0);
  const decGray = decodeIndexedPng(gray);
  assert.equal(decGray.colorType, 0);
  assert.deepEqual(decGray.labels, data);
});

test('PNG decoder rejects corrupt CRC, wrong bitDepth/colorType, zip-bomb IDAT and invalid filter', () => {
  const small = new Uint8Array(8 * 8).fill(1);
  const valid = encodeIndexedPng(small, 8, 8);

  // Corrupt CRC
  const badCrc = Buffer.from(valid);
  badCrc[badCrc.length - 15] ^= 0xff;
  assert.throws(() => decodeIndexedPng(badCrc), /MASK_INVALID/);

  // Wrong colorType (2 = RGB)
  const ihdrRgb = Buffer.alloc(13);
  ihdrRgb.writeUInt32BE(4, 0);
  ihdrRgb.writeUInt32BE(4, 4);
  ihdrRgb[8] = 8;
  ihdrRgb[9] = 2;
  const rgbPng = Buffer.concat([PNG_SIG, makeChunk('IHDR', ihdrRgb), makeChunk('IDAT', deflateSync(Buffer.alloc(4 * (4 * 3 + 1)))), makeChunk('IEND', Buffer.alloc(0))]);
  assert.throws(() => decodeIndexedPng(rgbPng), /MASK_INVALID/);

  // Wrong bitDepth (3 - invalid per PNG spec)
  const ihdr3 = Buffer.alloc(13);
  ihdr3.writeUInt32BE(4, 0);
  ihdr3.writeUInt32BE(4, 4);
  ihdr3[8] = 3;
  ihdr3[9] = 3;
  const bit3Png = Buffer.concat([PNG_SIG, makeChunk('IHDR', ihdr3), makeChunk('PLTE', buildPalette()), makeChunk('IDAT', deflateSync(Buffer.alloc(4 * 3))), makeChunk('IEND', Buffer.alloc(0))]);
  assert.throws(() => decodeIndexedPng(bit3Png), /MASK_INVALID/);

  // Interlaced PNG (Adam7, interlace=1) must still be rejected
  const ihdrInterlaced = Buffer.alloc(13);
  ihdrInterlaced.writeUInt32BE(4, 0);
  ihdrInterlaced.writeUInt32BE(4, 4);
  ihdrInterlaced[8] = 8;
  ihdrInterlaced[9] = 3;
  ihdrInterlaced[12] = 1;
  const interlacedPng = Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdrInterlaced),
    makeChunk('PLTE', buildPalette()),
    makeChunk('IDAT', deflateSync(Buffer.alloc(4 * 5))),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
  assert.throws(() => decodeIndexedPng(interlacedPng), /MASK_INVALID/);

  // Zip-bomb: 4x4 header expects 4 * 5 = 20 bytes, IDAT inflates to 1 MB of zeros
  const ihdrBomb = Buffer.alloc(13);
  ihdrBomb.writeUInt32BE(4, 0);
  ihdrBomb.writeUInt32BE(4, 4);
  ihdrBomb[8] = 8;
  ihdrBomb[9] = 3;
  const bombPng = Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdrBomb),
    makeChunk('PLTE', buildPalette()),
    makeChunk('IDAT', deflateSync(Buffer.alloc(1024 * 1024))),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
  assert.throws(() => decodeIndexedPng(bombPng), /MASK_INVALID/);

  // Unknown filter byte (9)
  const badRaw = Buffer.alloc(4 * 5);
  badRaw[0] = 9;
  const badFilterPng = Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdrBomb),
    makeChunk('PLTE', buildPalette()),
    makeChunk('IDAT', deflateSync(badRaw)),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
  assert.throws(() => decodeIndexedPng(badFilterPng), /MASK_INVALID/);
});

test('semantic.json schema validation: boundaries, 0/255 forbidden, duplicates, UTF-8, missing vs corrupt', async () => {
  const dir = fresh();
  assert.equal(await readSemanticSchema(dir), null);

  const saved = await writeSemanticSchema(dir, {
    schemaVersion: 1,
    classes: [
      { id: 1, name: '  yol  ', color: '#804080' },
      { id: 254, name: 'kaldırım ağacı', color: '#AABBCC' },
    ],
  });
  assert.deepEqual(saved, {
    schemaVersion: 1,
    classes: [
      { id: 1, name: 'yol', color: '#804080' },
      { id: 254, name: 'kaldırım ağacı', color: '#aabbcc' },
    ],
  });
  assert.deepEqual(await readSemanticSchema(dir), saved);

  // BOM accepted
  writeFileSync(path.join(dir, 'semantic.json'), `\uFEFF${JSON.stringify(saved)}`, 'utf8');
  assert.deepEqual(await readSemanticSchema(dir), saved);

  // Invalid cases
  assert.throws(() => checkSemanticSchema({ schemaVersion: 2, classes: [] }), /SEMANTIC_SCHEMA_INVALID/);
  assert.throws(() => checkSemanticSchema({ schemaVersion: 1, classes: [{ id: 0, name: 'bg', color: '#000000' }] }), /SEMANTIC_SCHEMA_INVALID/);
  assert.throws(() => checkSemanticSchema({ schemaVersion: 1, classes: [{ id: 255, name: 'ign', color: '#c8c8c8' }] }), /SEMANTIC_SCHEMA_INVALID/);
  assert.throws(() => checkSemanticSchema({
    schemaVersion: 1,
    classes: [{ id: 1, name: 'a', color: '#112233' }, { id: 1, name: 'b', color: '#445566' }],
  }), /SEMANTIC_SCHEMA_INVALID/);
  assert.throws(() => checkSemanticSchema({
    schemaVersion: 1,
    classes: [{ id: 1, name: 'yol', color: '#112233' }, { id: 2, name: ' yol ', color: '#445566' }],
  }), /SEMANTIC_SCHEMA_INVALID/);
  assert.throws(() => checkSemanticSchema({ schemaVersion: 1, classes: [{ id: 1, name: '', color: '#112233' }] }), /SEMANTIC_SCHEMA_INVALID/);
  assert.throws(() => checkSemanticSchema({ schemaVersion: 1, classes: [{ id: 1, name: 'x'.repeat(257), color: '#112233' }] }), /SEMANTIC_SCHEMA_INVALID/);
  assert.throws(() => checkSemanticSchema({ schemaVersion: 1, classes: [{ id: 1, name: 'a', color: 'red' }] }), /SEMANTIC_SCHEMA_INVALID/);
  assert.throws(() => checkSemanticSchema({ schemaVersion: 1, extra: true, classes: [] }), /SEMANTIC_SCHEMA_INVALID/);

  // Corrupt file on disk -> SEMANTIC_SCHEMA_INVALID
  writeFileSync(path.join(dir, 'semantic.json'), '{not json');
  await assert.rejects(() => readSemanticSchema(dir), /SEMANTIC_SCHEMA_INVALID/);
});

test('image scanners (labelme.js and convert.js) skip *.mask.png case-insensitively', async () => {
  const dir = fresh();
  mkdirSync(path.join(dir, 'sub'));
  for (const f of ['a.jpg', 'a.png', 'a.jpg.mask.png', 'a.png.MASK.PNG', 'sub/b.jpg', 'sub/b.jpg.Mask.Png']) {
    writeFileSync(path.join(dir, f), '');
  }
  const lm = await listLabelmeImages(dir);
  assert.deepEqual(lm.images.map((i) => i.rel), ['a.jpg', 'a.png', 'sub/b.jpg']);
  assert.deepEqual(lm.images.map((i) => i.masked), [true, true, true]);
  // sub/b.jpg must NOT be marked shared because of sub/b.jpg.Mask.Png
  assert.equal(lm.images[2].shared, false);

  const cv = (await listConvertImages(dir)).map((p) => p.replace(/\\/g, '/')).sort();
  assert.deepEqual(cv, ['a.jpg', 'a.png', 'sub/b.jpg']);
});

test('mask read/write: no sidecar JSON, conflict check, size mismatch, all-zero skips create and deletes existing', async () => {
  const dir = fresh();
  const img = path.join(dir, 'photo.jpg');
  writeFileSync(img, '');
  const classes = [{ id: 1, name: 'yol', color: '#804080' }];

  // Missing mask
  const emptyRead = await readMask(img, 10, 8);
  assert.equal(emptyRead.labels, null);
  assert.equal(emptyRead.stamp, null);

  // All-zero mask writes NO file
  const zeros = new Uint8Array(10 * 8);
  const resZero = await writeMask(img, { stamp: null, width: 10, height: 8, labels: zeros }, classes);
  assert.equal(resZero.stamp, null);
  assert.equal(existsSync(maskPath(img)), false);

  // Write non-empty mask: creates photo.jpg.mask.png and NO .mask.json
  const painted = new Uint8Array(10 * 8);
  painted[5] = 1;
  painted[12] = 255;
  const res1 = await writeMask(img, { stamp: null, width: 10, height: 8, labels: painted }, classes);
  assert.ok(res1.stamp !== null);
  assert.equal(existsSync(maskPath(img)), true);
  assert.equal(existsSync(`${img}.mask.json`), false);

  // Read back with matching vs mismatched dimensions
  const read1 = await readMask(img, 10, 8);
  assert.deepEqual(read1.labels, painted);
  assert.deepEqual(read1.stamp, res1.stamp);
  await assert.rejects(() => readMask(img, 12, 8), /MASK_INVALID/);

  // Conflict: writing with null stamp when file exists
  await assert.rejects(() => writeMask(img, { stamp: null, width: 10, height: 8, labels: painted }, classes), /MASK_CONFLICT/);

  // Conflict: external modification (different mtime)
  const beforeDisk = readFileSync(maskPath(img));
  const future = new Date(Date.now() + 60_000);
  utimesSync(maskPath(img), future, future);
  await assert.rejects(() => writeMask(img, { stamp: read1.stamp, width: 10, height: 8, labels: zeros }, classes), /MASK_CONFLICT/);
  assert.ok(readFileSync(maskPath(img)).equals(beforeDisk), 'conflicting write must never overwrite disk');

  // Re-read fresh stamp, then erase everything -> deletes the .mask.png file
  const read2 = await readMask(img, 10, 8);
  const resDel = await writeMask(img, { stamp: read2.stamp, width: 10, height: 8, labels: zeros }, classes);
  assert.equal(resDel.stamp, null);
  assert.equal(existsSync(maskPath(img)), false);

  // Conflict: stale stamp when file was deleted externally
  await assert.rejects(() => writeMask(img, { stamp: read2.stamp, width: 10, height: 8, labels: painted }, classes), /MASK_CONFLICT/);
});

test('COCO RLE matches column-major uncompressed format and excludes ignore 255', () => {
  // 4x3 image with 2x2 square of class 1 at x in [1,2], y in [0,1] and ignore 255 at (0,0)
  const labels = new Uint8Array(4 * 3);
  labels[0 * 4 + 0] = 255;
  labels[0 * 4 + 1] = 1;
  labels[0 * 4 + 2] = 1;
  labels[1 * 4 + 1] = 1;
  labels[1 * 4 + 2] = 1;
  const rle = maskToCocoRle(labels, 4, 3, 1);
  assert.deepEqual(rle, {
    segmentation: { size: [3, 4], counts: [3, 2, 1, 2, 4] },
    area: 4,
    bbox: [1, 0, 2, 2],
    iscrowd: 1,
  });
  assert.equal(maskToCocoRle(labels, 4, 3, 2), null);
});

test('YOLO-seg contours: filled square, two disjoint squares, and square with hole', () => {
  // [20..60) x [30..70) on 100x100
  const m1 = new Uint8Array(100 * 100);
  for (let y = 30; y < 70; y++) m1.fill(1, y * 100 + 20, y * 100 + 60);
  const c1 = maskToContours(m1, 100, 100, 1);
  assert.equal(c1.contours.length, 1);
  assert.equal(c1.holeDropped, 0);
  assert.equal(c1.contours[0].length, 4);

  // Add second disjoint square [70..90) x [10..25)
  for (let y = 10; y < 25; y++) m1.fill(1, y * 100 + 70, y * 100 + 90);
  const c2 = maskToContours(m1, 100, 100, 1);
  assert.equal(c2.contours.length, 2);
  assert.equal(c2.holeDropped, 0);

  // Carve a 10x10 hole inside the first square [35..45) x [45..55)
  for (let y = 45; y < 55; y++) m1.fill(0, y * 100 + 35, y * 100 + 45);
  const c3 = maskToContours(m1, 100, 100, 1);
  assert.equal(c3.contours.length, 2);
  assert.equal(c3.holeDropped, 1);
});

test('exportSemantic creates semantic-labels (-2 suffix), masks/, classes.json, coco_rle.json, yolo-seg and counts warnings/skipped', async () => {
  const dir = fresh();
  const outParent = fresh();
  mkdirSync(path.join(dir, 'sub'));
  const classes = [
    { id: 1, name: 'yol', color: '#804080' },
    { id: 3, name: 'ağaç', color: '#228b22' },
  ];
  await writeSemanticSchema(dir, { schemaVersion: 1, classes });

  // Create valid 100x100 PNG images (reusing encodeIndexedPng as valid PNG headers for imageSize)
  const img1 = path.join(dir, 'a.png');
  const img2 = path.join(dir, 'sub', 'b.png');
  const imgBad = path.join(dir, 'bad.png');
  const imgEmpty = path.join(dir, 'nomask.png');
  const dummyImg = encodeIndexedPng(new Uint8Array(100 * 100), 100, 100);
  for (const p of [img1, img2, imgBad, imgEmpty]) writeFileSync(p, dummyImg);

  // Mask 1: class 1 square with a hole + ignore 255 + unknown class 9
  const m1 = new Uint8Array(100 * 100);
  for (let y = 20; y < 60; y++) m1.fill(1, y * 100 + 20, y * 100 + 60);
  for (let y = 35; y < 45; y++) m1.fill(0, y * 100 + 35, y * 100 + 45);
  for (let y = 0; y < 10; y++) m1.fill(255, y * 100 + 0, y * 100 + 10);
  m1[99 * 100 + 99] = 9;
  await writeMask(img1, { stamp: null, width: 100, height: 100, labels: m1 }, classes);

  // Mask 2: class 3 (id=3)
  const m2 = new Uint8Array(100 * 100);
  for (let y = 10; y < 30; y++) m2.fill(3, y * 100 + 10, y * 100 + 30);
  await writeMask(img2, { stamp: null, width: 100, height: 100, labels: m2 }, classes);

  // Corrupt mask for imgBad
  writeFileSync(maskPath(imgBad), Buffer.from('not a png'));

  const images = [
    { rel: 'a.png', file: img1 },
    { rel: 'sub/b.png', file: img2 },
    { rel: 'bad.png', file: imgBad },
    { rel: 'nomask.png', file: imgEmpty },
  ];
  const res1 = await exportSemantic(dir, images, outParent);
  assert.equal(path.basename(res1.outDir), 'semantic-labels');
  assert.equal(res1.masks, 2);
  assert.equal(res1.annotations, 2);
  assert.equal(res1.yoloFiles, 2);
  assert.equal(res1.skipped, 1);
  assert.equal(res1.warnings.holeDropped, 1);
  assert.equal(res1.warnings.unknownClass, 1);

  assert.deepEqual(readdirSync(path.join(res1.outDir, 'masks')).sort(), ['a.png.png', 'sub__b.png.png']);
  const cocoRaw = readFileSync(path.join(res1.outDir, 'coco_rle.json'), 'utf8');
  assert.ok(/^[\x00-\x7e]+$/.test(cocoRaw), 'coco_rle.json must be ASCII-escaped');
  const coco = JSON.parse(cocoRaw);
  assert.equal(coco.images.length, 2);
  assert.equal(coco.annotations.length, 2);
  assert.deepEqual(coco.annotations.map((/** @type {any} */ a) => a.category_id), [1, 3]);
  assert.ok(coco.annotations.every((/** @type {any} */ a) => a.iscrowd === 1));
  assert.equal(coco.annotations[0].area, 40 * 40 - 10 * 10);

  const yaml = readFileSync(path.join(res1.outDir, 'yolo-seg', 'data.yaml'), 'utf8');
  assert.match(yaml, /nc: 2/);
  assert.match(yaml, /0: "yol"/);
  assert.match(yaml, /1: "ağaç"/);

  const yoloB = readFileSync(path.join(res1.outDir, 'yolo-seg', 'labels', 'sub__b.txt'), 'utf8').trim();
  assert.ok(yoloB.startsWith('1 '), 'class id 3 is yolo index 1');

  // Second export creates semantic-labels-2
  const res2 = await exportSemantic(dir, images, outParent);
  assert.equal(path.basename(res2.outDir), 'semantic-labels-2');
});

/**
 * Packs label values (0..(1<<bitDepth)-1) MSB-first into a 1/2/4-bit PNG with explicit row filters (0..4)
 * and non-zero trailing padding bits on rows whose width is not a multiple of (8 / bitDepth).
 * @param {Uint8Array} labels
 * @param {number} width
 * @param {number} height
 * @param {1 | 2 | 4} bitDepth
 * @param {number[]} rowFilters
 * @param {0 | 3} colorType
 */
function craftSubBytePng(labels, width, height, bitDepth, rowFilters, colorType) {
  const rowBytes = Math.ceil((width * bitDepth) / 8);
  const packed = Buffer.alloc(height * rowBytes);
  const mask = (1 << bitDepth) - 1;
  for (let y = 0; y < height; y++) {
    let x = 0;
    for (let i = 0; i < rowBytes; i++) {
      let byte = 0;
      for (let shift = 8 - bitDepth; shift >= 0; shift -= bitDepth) {
        // Fill unused trailing padding bits with 1s to verify the decoder ignores them.
        const sample = x < width ? (labels[y * width + x++] & mask) : mask;
        byte |= sample << shift;
      }
      packed[y * rowBytes + i] = byte;
    }
  }
  const stride = rowBytes + 1;
  const raw = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const f = rowFilters[y % rowFilters.length];
    raw[y * stride] = f;
    for (let i = 0; i < rowBytes; i++) {
      const cur = packed[y * rowBytes + i];
      const left = i > 0 ? packed[y * rowBytes + i - 1] : 0;
      const up = y > 0 ? packed[(y - 1) * rowBytes + i] : 0;
      const upLeft = i > 0 && y > 0 ? packed[(y - 1) * rowBytes + i - 1] : 0;
      let enc = cur;
      if (f === 1) enc = (cur - left) & 0xff;
      else if (f === 2) enc = (cur - up) & 0xff;
      else if (f === 3) enc = (cur - ((left + up) >> 1)) & 0xff;
      else if (f === 4) enc = (cur - paeth(left, up, upLeft)) & 0xff;
      raw[y * stride + 1 + i] = enc;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  const chunks = [PNG_SIG, makeChunk('IHDR', ihdr)];
  if (colorType === 3) chunks.push(makeChunk('PLTE', buildPalette()));
  chunks.push(makeChunk('IDAT', deflateSync(raw)), makeChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

// Pillow-generated low bit-depth PNG fixtures (Python 3.12 + Pillow):
//
// P1 (13x5, bitDepth=1, colorType=3, scanline filters=[1, 4, 1, 4, 1]):
//   im = Image.new('P', (13, 5), 0)
//   im.putpalette([0, 0, 0, 255, 0, 0])
//   for y in range(5):
//       for x in range(13):
//           im.putpixel((x, y), (x + y) % 2)
//   im.save(buf, format='PNG')
const PILLOW_P1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAA0AAAAFAQMAAACkdvRSAAAABlBMVEUAAAD/AAAb/40iAAAAEUlEQVR4nGMM/c0S+o8RRgIAMDUGoir0xZkAAAAASUVORK5CYII=';
const PILLOW_P1_EXPECTED = [
  0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0,
  1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1,
  0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0,
  1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1,
  0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0,
];

// P2 (13x5, bitDepth=2, colorType=3, scanline filters=[1, 1, 1, 1, 1]):
//   im = Image.new('P', (13, 5), 0)
//   im.putpalette([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255])
//   for y in range(5):
//       for x in range(13):
//           im.putpixel((x, y), (x * 3 + y * 2) % 4)
//   im.save(buf, format='PNG')
const PILLOW_P2_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAA0AAAAFAgMAAADj1o6CAAAADFBMVEUAAAD/AAAA/wAAAP+bwBPcAAAAFUlEQVR4nGO0ZGA4zjiZgeEtIyoLAEfXBga7OpeiAAAAAElFTkSuQmCC';
const PILLOW_P2_EXPECTED = [
  0, 3, 2, 1, 0, 3, 2, 1, 0, 3, 2, 1, 0,
  2, 1, 0, 3, 2, 1, 0, 3, 2, 1, 0, 3, 2,
  0, 3, 2, 1, 0, 3, 2, 1, 0, 3, 2, 1, 0,
  2, 1, 0, 3, 2, 1, 0, 3, 2, 1, 0, 3, 2,
  0, 3, 2, 1, 0, 3, 2, 1, 0, 3, 2, 1, 0,
];

// P4 (13x5, bitDepth=4, colorType=3, scanline filters=[0, 2, 2, 2, 2]):
//   im = Image.new('P', (13, 5), 0)
//   im.putpalette([i * 16 for i in range(16) for _ in range(3)])
//   for y in range(5):
//       for x in range(13):
//           im.putpixel((x, y), (x * 5 + y * 3) % 16)
//   im.save(buf, format='PNG')
const PILLOW_P4_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAA0AAAAFBAMAAABslnsiAAAAMFBMVEUAAAAQEBAgICAwMDBAQEBQUFBgYGBwcHCAgICQkJCgoKCwsLDAwMDQ0NDg4ODw8PD3ESmGAAAAJElEQVR4nGNgXe/5uFf9AJOxsrGxsrEBkzEYgGiQgAGTMoQPAMpnCJU+NdZuAAAAAElFTkSuQmCC';
const PILLOW_P4_EXPECTED = [
  0, 5, 10, 15, 4, 9, 14, 3, 8, 13, 2, 7, 12,
  3, 8, 13, 2, 7, 12, 1, 6, 11, 0, 5, 10, 15,
  6, 11, 0, 5, 10, 15, 4, 9, 14, 3, 8, 13, 2,
  9, 14, 3, 8, 13, 2, 7, 12, 1, 6, 11, 0, 5,
  12, 1, 6, 11, 0, 5, 10, 15, 4, 9, 14, 3, 8,
];

// Gray1 (13x5, bitDepth=1, colorType=0, scanline filters=[0, 0, 1, 0, 0]):
//   im = Image.new('1', (13, 5), 0)
//   for y in range(5):
//       for x in range(13):
//           im.putpixel((x, y), 1 if (x + y * 2) % 3 == 0 else 0)
//   im.save(buf, format='PNG')
// Note: Pillow mode '1' writes raw 0/1 samples in 1-bit grayscale PNG (even though getpixel returns 0/255).
const PILLOW_GRAY1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAA0AAAAFAQAAAAC2w1u8AAAAFElEQVR4nGOY5MHgqcCoksMAZgAAGN8DGFVOmOgAAAAASUVORK5CYII=';
const PILLOW_GRAY1_EXPECTED = [
  1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
  0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
  0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
  1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
  0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
];

// Gray16 (4x4, bitDepth=16, colorType=0):
//   im = Image.new('I;16', (4, 4), 0)
//   im.putpixel((1, 1), 1000)
//   im.save(buf, format='PNG')
const PILLOW_GRAY16_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAEEAAAAADcCh3hAAAAEUlEQVR4nGNgQADmF0gcJAAAFUQA7EpNKecAAAAASUVORK5CYII=';

test('PNG decoder decodes Pillow 1/2/4-bit indexed and 1-bit grayscale fixtures and rejects 16-bit grayscale', () => {
  const p1Buf = Buffer.from(PILLOW_P1_B64, 'base64');
  assert.equal(p1Buf[24], 1);
  assert.equal(p1Buf[25], 3);
  const p1 = decodeIndexedPng(p1Buf);
  assert.equal(p1.width, 13);
  assert.equal(p1.height, 5);
  assert.equal(p1.colorType, 3);
  assert.deepEqual([...p1.labels], PILLOW_P1_EXPECTED);

  const p2Buf = Buffer.from(PILLOW_P2_B64, 'base64');
  assert.equal(p2Buf[24], 2);
  assert.equal(p2Buf[25], 3);
  const p2 = decodeIndexedPng(p2Buf);
  assert.equal(p2.width, 13);
  assert.equal(p2.height, 5);
  assert.equal(p2.colorType, 3);
  assert.deepEqual([...p2.labels], PILLOW_P2_EXPECTED);

  const p4Buf = Buffer.from(PILLOW_P4_B64, 'base64');
  assert.equal(p4Buf[24], 4);
  assert.equal(p4Buf[25], 3);
  const p4 = decodeIndexedPng(p4Buf);
  assert.equal(p4.width, 13);
  assert.equal(p4.height, 5);
  assert.equal(p4.colorType, 3);
  assert.deepEqual([...p4.labels], PILLOW_P4_EXPECTED);

  const g1Buf = Buffer.from(PILLOW_GRAY1_B64, 'base64');
  assert.equal(g1Buf[24], 1);
  assert.equal(g1Buf[25], 0);
  const g1 = decodeIndexedPng(g1Buf);
  assert.equal(g1.width, 13);
  assert.equal(g1.height, 5);
  assert.equal(g1.colorType, 0);
  assert.deepEqual([...g1.labels], PILLOW_GRAY1_EXPECTED);

  const g16Buf = Buffer.from(PILLOW_GRAY16_B64, 'base64');
  assert.equal(g16Buf[24], 16);
  assert.equal(g16Buf[25], 0);
  assert.throws(() => decodeIndexedPng(g16Buf), /MASK_INVALID/);
});

test('PNG decoder handles all 5 filters (0..4) and ignores trailing padding bits on 1/2/4-bit rows', () => {
  const w = 13, h = 5;
  for (const bitDepth of /** @type {const} */ ([1, 2, 4])) {
    const maxVal = (1 << bitDepth) - 1;
    const expected = new Uint8Array(w * h);
    for (let i = 0; i < expected.length; i++) expected[i] = (i * 7 + (i % 5) * 3) & maxVal;
    for (const colorType of /** @type {const} */ ([3, 0])) {
      const png = craftSubBytePng(expected, w, h, bitDepth, [0, 1, 2, 3, 4], colorType);
      const dec = decodeIndexedPng(png);
      assert.equal(dec.width, w);
      assert.equal(dec.height, h);
      assert.equal(dec.colorType, colorType);
      assert.deepEqual(dec.labels, expected);
    }
  }
});

test('readMask -> writeMask round-trip upgrades a 1-bit mask on disk to 8-bit with identical labels', async () => {
  const dir = fresh();
  const img = path.join(dir, 'frame.png');
  writeFileSync(img, '');
  const mPath = maskPath(img);
  const p1Buf = Buffer.from(PILLOW_P1_B64, 'base64');
  writeFileSync(mPath, p1Buf);
  assert.equal(readFileSync(mPath)[24], 1);

  const read1 = await readMask(img, 13, 5);
  assert.ok(read1.labels !== null);
  assert.deepEqual([...read1.labels], PILLOW_P1_EXPECTED);

  const saved = await writeMask(
    img,
    { stamp: read1.stamp, width: read1.width, height: read1.height, labels: read1.labels },
    [{ id: 1, name: 'cls1', color: '#ff0000' }],
  );
  assert.ok(saved.stamp !== null);
  const rewritten = readFileSync(mPath);
  assert.equal(rewritten[24], 8);
  assert.equal(rewritten[25], 3);

  const read2 = await readMask(img, 13, 5);
  assert.ok(read2.labels !== null);
  assert.deepEqual([...read2.labels], PILLOW_P1_EXPECTED);
});

test('decodeIndexedPng keeps indices past a short PLTE (Pillow mask saved without putpalette)', () => {
  // from PIL import Image; im = Image.new('P', (256, 256), 0); im.putpixel((1, 1), 1); im.save('m.png')
  // Pillow writes bit depth 1 with a 1-entry PLTE; Pillow reads pixel (1, 1) back as 1.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAQAAAAEAAQMAAABmvDolAAAAA1BMVEUAAACnej3aAAAAJUlEQVR4nO3KIQEAAAwCMKK9f6pHQGI2vaS5OgAAAAAAAAAAlh5Y+ABB4rKj0AAAAABJRU5ErkJggg==',
    'base64',
  );
  const { width, height, labels } = decodeIndexedPng(png);
  assert.equal(width, 256);
  assert.equal(height, 256);
  assert.equal(labels[256 + 1], 1);
  assert.equal(labels.reduce((n, v) => n + (v === 1 ? 1 : 0), 0), 1);
});
