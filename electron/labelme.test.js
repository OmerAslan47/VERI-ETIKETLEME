// LabelMe / AnyLabeling label files: folder scan, reading, page-input checks and writing that keeps what the
// editor does not edit. Files are made in a temporary folder per test.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { checkEdit, comparePaths, editableShape, labelPath, listImages, readLabels, writeLabels } from './labelme.js';

const root = mkdtempSync(path.join(tmpdir(), 'labelme-test-'));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = path.join(root, `t${++n}`);
  mkdirSync(dir);
  return dir;
};
/** @param {string} file @param {unknown} data */
const writeJson = (file, data) => writeFileSync(file, JSON.stringify(data));
/** @param {string} file */
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
/** @param {unknown} shapes */
const edit = (shapes, stamp = /** @type {number | null} */ (null)) => checkEdit({ stamp, width: 100, height: 80, shapes });

test('folders are scanned with subfolders, in natural order, images only', async () => {
  const dir = fresh();
  mkdirSync(path.join(dir, 'b'));
  mkdirSync(path.join(dir, 'a10'));
  mkdirSync(path.join(dir, 'a2'));
  for (const f of ['frame10.jpg', 'frame2.PNG', 'frame1.jpeg', 'notes.txt', 'x.gif', 'frame2.json', 'b/z.webp', 'b/y.bmp', 'a10/k.jpg', 'a2/k.jpg'])
    writeFileSync(path.join(dir, f), '');
  const { images, truncated } = await listImages(dir);
  assert.equal(truncated, false);
  assert.deepEqual(
    images.map((i) => i.rel),
    ['a2/k.jpg', 'a10/k.jpg', 'b/y.bmp', 'b/z.webp', 'frame1.jpeg', 'frame2.PNG', 'frame10.jpg'],
  );
  assert.deepEqual(images.filter((i) => i.labeled).map((i) => i.rel), ['frame2.PNG']);
  assert.equal(images[0].file, path.join(dir, 'a2', 'k.jpg'));
  assert.equal(comparePaths('img9.jpg', 'img10.jpg') < 0, true);
});

test('images that would share one label file are marked, the limit truncates, a missing folder throws', async () => {
  const dir = fresh();
  for (const f of ['a.jpg', 'A.png', 'b.jpg', 'c.jpg']) writeFileSync(path.join(dir, f), '');
  const { images } = await listImages(dir);
  assert.deepEqual(images.map((i) => [i.rel, i.shared]), [['a.jpg', true], ['A.png', true], ['b.jpg', false], ['c.jpg', false]]);
  const cut = await listImages(dir, { limit: 2 });
  assert.equal(cut.truncated, true);
  assert.equal(cut.images.length, 2);
  await assert.rejects(listImages(path.join(dir, 'missing')), /IMAGE2D_FOLDER_UNREADABLE/);
  assert.equal(labelPath(path.join(dir, 'x.y.jpg')), path.join(dir, 'x.y.json'));
});

test('only rectangles and polygons the editor can represent are editable', () => {
  assert.deepEqual(editableShape({ label: 'a', points: [[10, 20], [5, 2]], shape_type: 'rectangle' }), {
    kind: 'rectangle', label: 'a', points: [[5, 2], [10, 20]], group: null, difficult: false,
  });
  assert.deepEqual(editableShape({ label: 'a', points: [[1, 2], [9, 2], [9, 8], [1, 8]], shape_type: 'rectangle' })?.points, [[1, 2], [9, 8]]);
  assert.equal(editableShape({ label: 'a', points: [[1, 2], [9, 3], [9, 8], [1, 8]], shape_type: 'rectangle' }), null);
  // No shape_type means polygon; a repeated first point at the end (AnyLabeling SAM output) is dropped.
  assert.deepEqual(editableShape({ label: 'p', points: [[0, 0], [4, 0], [4, 4], [0, 0]] })?.points, [[0, 0], [4, 0], [4, 4]]);
  assert.equal(editableShape({ label: 'p', points: [[0, 0], [4, 0], [0, 0]], shape_type: 'polygon' }), null);
  assert.equal(editableShape({ label: 'c', points: [[0, 0], [4, 0]], shape_type: 'circle' }), null);
  assert.equal(editableShape({ label: 'p', points: [['0', 0], [4, 0], [4, 4]] }), null);
  assert.equal(editableShape({ points: [[0, 0], [4, 0], [4, 4]] }), null);
  assert.equal(editableShape(null), null);
});

test('reading a label file: none, BOM, kept shapes, size, invalid files', async () => {
  const dir = fresh();
  const image = path.join(dir, 'a.jpg');
  assert.deepEqual(await readLabels(image), { stamp: null, width: null, height: null, shapes: [], kept: 0, base: [], flags: {} });
  const shapes = [
    { label: 'car', points: [[1, 1], [5, 5]], shape_type: 'rectangle' },
    { label: 'circ', points: [[3, 3], [4, 4]], shape_type: 'circle' },
    { label: 'road', points: [[0, 0], [9, 0], [9, 9]], shape_type: 'polygon' },
  ];
  writeFileSync(labelPath(image), `﻿${JSON.stringify({ shapes, imageWidth: 640, imageHeight: 480.5 })}`);
  const read = await readLabels(image);
  assert.equal(typeof read.stamp, 'number');
  assert.deepEqual([read.width, read.height, read.kept], [640, null, 1]);
  assert.deepEqual(read.shapes.map((s) => [s.src, s.kind, s.label]), [[0, 'rectangle', 'car'], [2, 'polygon', 'road']]);
  writeFileSync(labelPath(image), '{"shapes": [');
  await assert.rejects(readLabels(image), /LABEL_INVALID/);
  writeFileSync(labelPath(image), '{"version": "1"}');
  await assert.rejects(readLabels(image), /LABEL_INVALID/);
});

test('page input is checked, clamped to the image and rounded', () => {
  const checked = edit([
    { src: null, kind: 'rectangle', label: 'a', points: [[120, -5], [10.123, 20.987]] },
    { src: 3, kind: 'polygon', label: 'b', points: [[0, 0], [50, 90], [-1, 40]] },
  ]);
  assert.deepEqual(checked.shapes[0].points, [[10.12, 0], [100, 20.99]]);
  assert.deepEqual(checked.shapes[1].points, [[0, 0], [50, 80], [0, 40]]);
  const bad = [
    null,
    { stamp: null, width: 0, height: 80, shapes: [] },
    { stamp: 'x', width: 100, height: 80, shapes: [] },
    { stamp: null, width: 100, height: 80, shapes: {} },
  ];
  for (const value of bad) assert.throws(() => checkEdit(value), /IMAGE2D_BAD_REQUEST/);
  const badShapes = [
    { src: null, kind: 'rectangle', label: ' ', points: [[0, 0], [1, 1]] },
    { src: null, kind: 'rectangle', label: 'x'.repeat(257), points: [[0, 0], [1, 1]] },
    { src: null, kind: 'rectangle', label: 'a', points: [[0, 0], [1, 1], [2, 2]] },
    { src: null, kind: 'polygon', label: 'a', points: [[0, 0], [1, 1]] },
    { src: -1, kind: 'polygon', label: 'a', points: [[0, 0], [1, 1], [2, 0]] },
    { src: null, kind: 'circle', label: 'a', points: [[0, 0], [1, 1]] },
    { src: null, kind: 'polygon', label: 'a', points: [[0, 0], [1, NaN], [2, 0]] },
  ];
  for (const shape of badShapes) assert.throws(() => edit([shape]), /IMAGE2D_BAD_REQUEST/);
});

test('a new label file has the AnyLabeling layout; no file for an image without shapes', async () => {
  const dir = fresh();
  const image = path.join(dir, 'kare_ş.jpg');
  assert.deepEqual(await writeLabels(image, edit([])), { stamp: null });
  assert.equal(existsSync(labelPath(image)), false);
  const { stamp } = await writeLabels(image, edit([{ src: null, kind: 'rectangle', label: 'İnsan', points: [[1, 2], [30, 40]] }]), { version: '0.1.0' });
  assert.equal(typeof stamp, 'number');
  const data = readJson(labelPath(image));
  assert.deepEqual(Object.keys(data), ['version', 'flags', 'shapes', 'imagePath', 'imageData', 'imageHeight', 'imageWidth']);
  assert.deepEqual(data, {
    version: '0.1.0', flags: {}, imagePath: 'kare_ş.jpg', imageData: null, imageHeight: 80, imageWidth: 100,
    shapes: [{ label: 'İnsan', text: '', points: [[1, 2], [30, 40]], group_id: null, shape_type: 'rectangle', flags: {} }],
  });
  // UTF-8 as AnyLabeling writes it (json.dump ensure_ascii=False), no temporary file left behind.
  assert.match(readFileSync(labelPath(image), 'utf8'), /"İnsan"/);
  assert.deepEqual(readdirSync(dir), ['kare_ş.json']);
});

test('writing keeps unknown fields, kept shapes and 4-corner rectangles; deleted shapes go', async () => {
  const dir = fresh();
  const image = path.join(dir, 'a.png');
  writeJson(labelPath(image), {
    version: '0.4.43',
    flags: { blurry: true },
    shapes: [
      { label: 'car', text: 'red', points: [[1, 1], [9, 1], [9, 9], [1, 9]], group_id: 2, shape_type: 'rectangle', flags: { occluded: true }, score: 0.9 },
      { label: 'circ', points: [[3, 3], [4, 4]], shape_type: 'circle', group_id: null, flags: {} },
      { label: 'gone', points: [[0, 0], [5, 0], [5, 5]], shape_type: 'polygon' },
      { label: 'road', points: [[0, 0], [9, 0], [9, 9], [0, 0]], shape_type: 'polygon', description: 'kept' },
    ],
    imagePath: 'a.png',
    imageData: 'AAAA',
    imageHeight: 80,
    imageWidth: 100,
    text: '',
    custom: [1, 2],
  });
  const read = await readLabels(image);
  const shapes = read.shapes.filter((s) => s.label !== 'gone').map((s) => (s.label === 'car' ? { ...s, label: 'truck', points: [[2, 2], [20, 30]] } : s));
  shapes.push({ src: null, kind: 'polygon', label: 'new', points: [[1, 1], [2, 1], [2, 2]], group: null, difficult: false });
  await writeLabels(image, edit(shapes, read.stamp));
  const data = readJson(labelPath(image));
  assert.deepEqual(
    { ...data, shapes: undefined },
    { version: '0.4.43', flags: { blurry: true }, shapes: undefined, imagePath: 'a.png', imageData: 'AAAA', imageHeight: 80, imageWidth: 100, text: '', custom: [1, 2] },
  );
  assert.deepEqual(data.shapes, [
    { label: 'truck', text: 'red', points: [[2, 2], [20, 2], [20, 30], [2, 30]], group_id: 2, shape_type: 'rectangle', flags: { occluded: true }, score: 0.9 },
    { label: 'road', text: '', points: [[0, 0], [9, 0], [9, 9]], group_id: null, shape_type: 'polygon', flags: {}, description: 'kept' },
    { label: 'new', text: '', points: [[1, 1], [2, 1], [2, 2]], group_id: null, shape_type: 'polygon', flags: {} },
    { label: 'circ', points: [[3, 3], [4, 4]], shape_type: 'circle', group_id: null, flags: {} },
  ]);
  // Read again: the same editable shapes come back.
  const again = await readLabels(image);
  assert.deepEqual(again.shapes.map((s) => [s.kind, s.label, s.points]), [
    ['rectangle', 'truck', [[2, 2], [20, 30]]],
    ['polygon', 'road', [[0, 0], [9, 0], [9, 9]]],
    ['polygon', 'new', [[1, 1], [2, 1], [2, 2]]],
  ]);
  assert.equal(again.kept, 1);
});

test('a file changed, created or removed elsewhere is not overwritten; nor is an invalid one', async () => {
  const dir = fresh();
  const image = path.join(dir, 'a.jpg');
  const box = [{ src: null, kind: 'rectangle', label: 'a', points: [[1, 1], [5, 5]] }];
  const { stamp } = await writeLabels(image, edit(box));
  const later = new Date(Date.now() + 5000);
  utimesSync(labelPath(image), later, later);
  await assert.rejects(writeLabels(image, edit(box, stamp)), /LABEL_CONFLICT/);
  rmSync(labelPath(image));
  await assert.rejects(writeLabels(image, edit(box, stamp)), /LABEL_CONFLICT/);
  writeJson(labelPath(image), { shapes: [] });
  await assert.rejects(writeLabels(image, edit(box, null)), /LABEL_CONFLICT/);
  writeFileSync(labelPath(image), 'not json');
  await assert.rejects(writeLabels(image, edit(box, null)), /LABEL_INVALID/);
  assert.equal(readFileSync(labelPath(image), 'utf8'), 'not json');
});

test('a source index must point at an editable stored shape, once', async () => {
  const dir = fresh();
  const image = path.join(dir, 'a.jpg');
  writeJson(labelPath(image), { shapes: [{ label: 'circ', points: [[1, 1], [2, 2]], shape_type: 'circle' }, { label: 'a', points: [[0, 0], [2, 2]], shape_type: 'rectangle' }] });
  const { stamp } = await readLabels(image);
  const shape = (/** @type {number} */ src) => ({ src, kind: 'rectangle', label: 'a', points: [[0, 0], [3, 3]] });
  await assert.rejects(writeLabels(image, edit([shape(0)], stamp)), /IMAGE2D_BAD_REQUEST/);
  await assert.rejects(writeLabels(image, edit([shape(5)], stamp)), /IMAGE2D_BAD_REQUEST/);
  await assert.rejects(writeLabels(image, edit([shape(1), shape(1)], stamp)), /IMAGE2D_BAD_REQUEST/);
  await writeLabels(image, edit([shape(1)], stamp));
  assert.deepEqual(readJson(labelPath(image)).shapes.map((/** @type {{ label: string }} */ s) => s.label), ['a', 'circ']);
});

test('later saves use the shapes read at open: deletes, reorders and undo keep each shape its own fields', async () => {
  const dir = fresh();
  const image = path.join(dir, 'a.jpg');
  const rect = (/** @type {string} */ label, /** @type {number} */ x) =>
    ({ label, text: `${label}-text`, points: [[x, 0], [x + 5, 5]], group_id: x, shape_type: 'rectangle', flags: { [label]: true } });
  writeJson(labelPath(image), { shapes: [{ label: 'circ', points: [[1, 1], [2, 2]], shape_type: 'circle' }, rect('A', 0), rect('B', 10), rect('C', 20)] });
  const read = await readLabels(image);
  const opts = { base: read.base };
  const [a, b, c] = read.shapes;
  const added = { src: null, kind: 'rectangle', label: 'N', points: [[30, 0], [35, 5]] };
  // Delete A and add N: the file becomes B, C, N, circ, so B's and C's places in it change.
  let { stamp } = await writeLabels(image, edit([b, c, added], read.stamp), opts);
  ({ stamp } = await writeLabels(image, edit([b, { ...c, points: [[21, 1], [26, 6]] }, added], stamp), opts));
  const fields = () => readJson(labelPath(image)).shapes.map((/** @type {any} */ s) => `${s.label}:${s.text ?? ''}:${JSON.stringify(s.flags ?? null)}`);
  assert.deepEqual(fields(), ['B:B-text:{"B":true}', 'C:C-text:{"C":true}', 'N::{}', 'circ::null']);
  // Undo the delete: A comes back with its own fields.
  await writeLabels(image, edit([a, b, c, added], stamp), opts);
  assert.deepEqual(fields(), ['A:A-text:{"A":true}', 'B:B-text:{"B":true}', 'C:C-text:{"C":true}', 'N::{}', 'circ::null']);
});

test('shapes past the save limits are kept as read, so every opened file can be saved again', async () => {
  const dir = fresh();
  const image = path.join(dir, 'a.jpg');
  const box = (/** @type {string} */ label) => ({ label, points: [[1, 1], [5, 5]], shape_type: 'rectangle' });
  const long = Array.from({ length: 10_001 }, (_, i) => [i % 90, (i * 7) % 70]);
  const bad = [box(''), box('  '), box('x'.repeat(257)), { label: 'big', points: long, shape_type: 'polygon' }];
  writeJson(labelPath(image), { shapes: [box('ok'), ...bad] });
  let read = await readLabels(image);
  assert.deepEqual([read.shapes.map((s) => s.label), read.kept], [['ok'], 4]);
  await writeLabels(image, edit(read.shapes, read.stamp), { base: read.base });
  assert.deepEqual(readJson(labelPath(image)).shapes.map((/** @type {{ label: string }} */ s) => s.label.length), [2, 0, 2, 257, 3]);
  // More shapes than a save takes: the rest is kept, and stays kept after a delete.
  writeJson(labelPath(image), { shapes: Array.from({ length: 10_001 }, (_, i) => box(`s${i}`)) });
  read = await readLabels(image);
  assert.deepEqual([read.shapes.length, read.kept], [10_000, 1]);
  const { stamp } = await writeLabels(image, edit(read.shapes.slice(1), read.stamp), { base: read.base });
  await writeLabels(image, edit(read.shapes.slice(1), stamp), { base: read.base });
  const labels = readJson(labelPath(image)).shapes.map((/** @type {{ label: string }} */ s) => s.label);
  assert.deepEqual([labels.length, labels[0], labels.at(-1)], [10_000, 's1', 's10000']);
});

test('page input with holes or too many points in total is refused', () => {
  assert.throws(() => edit([{ src: null, kind: 'polygon', label: 'a', points: new Array(3) }]), /IMAGE2D_BAD_REQUEST/);
  assert.throws(() => edit(new Array(1)), /IMAGE2D_BAD_REQUEST/);
  const points = Array.from({ length: 10_000 }, (_, i) => [i % 90, i % 70]);
  const many = Array.from({ length: 101 }, () => ({ src: null, kind: 'polygon', label: 'a', points }));
  assert.throws(() => edit(many), /IMAGE2D_BAD_REQUEST/);
  assert.equal(edit(many.slice(1)).shapes.length, 100);
});

/** @param {unknown} shapes @param {unknown} flags */
const editF = (shapes, flags, stamp = /** @type {number | null} */ (null)) => checkEdit({ stamp, width: 100, height: 80, shapes, flags });
const near = (/** @type {number} */ a, /** @type {number} */ b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);
const diamond = [[10, 10], [20, 20], [10, 30], [0, 20]];

test('rotated boxes are editable when their 4 corners form a rectangle, either winding, points as stored', async () => {
  assert.deepEqual(editableShape({ label: 'r', points: diamond, shape_type: 'rotation' }), { kind: 'rotation', label: 'r', points: diamond, group: null, difficult: false });
  const ccw = [[10, 10], [0, 20], [10, 30], [20, 20]];
  assert.deepEqual(editableShape({ label: 'r', points: ccw, shape_type: 'rotation' })?.points, ccw);
  // Within 0.05 px of a rectangle.
  const loose = [[0, 0], [10, 0], [10, 10.03], [0, 10]];
  assert.deepEqual(editableShape({ label: 'r', points: loose, shape_type: 'rotation' })?.points, loose);
  for (const points of [[[0, 0], [10, 0], [12, 10], [0, 10]], [[0, 0], [10, 0], [10, 10]], [[0, 0], [0, 0], [0, 0], [0, 0]], [[0, 0], [10, 0], [10, 0.005], [0, 0.005]]])
    assert.equal(editableShape({ label: 'r', points, shape_type: 'rotation' }), null);
  const dir = fresh();
  const image = path.join(dir, 'a.jpg');
  writeJson(labelPath(image), { shapes: [{ label: 'r', points: diamond, shape_type: 'rotation' }, { label: 'q', points: [[0, 0], [10, 0], [12, 10], [0, 10]], shape_type: 'rotation' }] });
  const read = await readLabels(image);
  assert.deepEqual([read.shapes.map((s) => [s.src, s.kind, s.points]), read.kept], [[[0, 'rotation', diamond]], 1]);
});

test('a rotation written: field order, direction, source fields kept, old direction replaced', async () => {
  const dir = fresh();
  const image = path.join(dir, 'a.jpg');
  await writeLabels(image, edit([
    { src: null, kind: 'rotation', label: 'r', points: diamond },
    { src: null, kind: 'rotation', label: 's', points: [[0, 10], [10, 0], [20, 10], [10, 20]] },
  ]));
  let data = readJson(labelPath(image));
  assert.deepEqual(Object.keys(data.shapes[0]), ['label', 'text', 'points', 'group_id', 'shape_type', 'flags', 'direction']);
  assert.deepEqual({ ...data.shapes[0], direction: 0 }, { label: 'r', text: '', points: diamond, group_id: null, shape_type: 'rotation', flags: {}, direction: 0 });
  near(data.shapes[0].direction, Math.PI / 4);
  near(data.shapes[1].direction, (7 * Math.PI) / 4); // -45° + 360°
  writeJson(labelPath(image), {
    shapes: [
      { label: 'r', text: 't', points: diamond, group_id: 3, shape_type: 'rotation', flags: { a: true }, direction: 9, score: 0.5 },
      { label: 'b', points: [[1, 1], [5, 5]], shape_type: 'rectangle', direction: 1.5 },
    ],
  });
  const read = await readLabels(image);
  await writeLabels(image, edit([{ ...read.shapes[0], label: 'z', points: [[10, 10], [10, 30], [0, 30], [0, 10]] }, read.shapes[1]], read.stamp));
  data = readJson(labelPath(image));
  assert.deepEqual(Object.keys(data.shapes[0]), ['label', 'text', 'points', 'group_id', 'shape_type', 'flags', 'direction', 'score']);
  assert.deepEqual({ ...data.shapes[0], direction: 0 }, {
    label: 'z', text: 't', points: [[10, 10], [10, 30], [0, 30], [0, 10]], group_id: 3, shape_type: 'rotation', flags: { a: true }, direction: 0, score: 0.5,
  });
  near(data.shapes[0].direction, Math.PI / 2);
  // A rectangle gets no direction; one it had is kept as it was.
  assert.deepEqual(data.shapes[1], { label: 'b', text: '', points: [[1, 1], [5, 5]], group_id: null, shape_type: 'rectangle', flags: {}, direction: 1.5 });
});

test('a rotation sticking out of the image survives a save unchanged; a kind change is refused', async () => {
  const dir = fresh();
  const image = path.join(dir, 'a.jpg');
  const out = [[-5.5, -5], [15, -5], [15, 95], [-5.5, 95]];
  writeJson(labelPath(image), { shapes: [{ label: 'r', points: out, shape_type: 'rotation' }, { label: 'b', points: [[1, 1], [5, 5]], shape_type: 'rectangle' }] });
  const read = await readLabels(image);
  const { stamp } = await writeLabels(image, edit(read.shapes, read.stamp));
  assert.deepEqual(readJson(labelPath(image)).shapes[0].points, out);
  const again = await readLabels(image);
  assert.equal(again.stamp, stamp);
  await assert.rejects(writeLabels(image, edit([{ ...again.shapes[1], kind: 'rotation', points: [[1, 1], [5, 1], [5, 5], [1, 5]] }], stamp)), /IMAGE2D_BAD_REQUEST/);
  await assert.rejects(writeLabels(image, edit([{ ...again.shapes[0], kind: 'polygon' }], stamp)), /IMAGE2D_BAD_REQUEST/);
});

test('page input: rotations are rounded, not clamped, and must be rectangles', () => {
  assert.deepEqual(edit([{ src: null, kind: 'rotation', label: 'r', points: [[-5.123, -5], [150, -5], [150, 5], [-5.123, 5]] }]).shapes[0].points, [[-5.12, -5], [150, -5], [150, 5], [-5.12, 5]]);
  const bad = [
    [[0, 0], [10, 0], [12, 10], [0, 10]],
    [[0, 0], [10, 0], [10, 10]],
    [[0, 0], [10, 0], [10, NaN], [0, 10]],
    [[0, 0], [10, 0], [10, 10], [0, 10], [0, 5]],
  ];
  for (const points of bad) assert.throws(() => edit([{ src: null, kind: 'rotation', label: 'r', points }]), /IMAGE2D_BAD_REQUEST/);
});

test('page input: image flags are optional booleans with real keys', () => {
  assert.deepEqual(edit([]).flags, {});
  assert.deepEqual(editF([], { cat: true, dog: false }).flags, { cat: true, dog: false });
  const many = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`k${i}`, false]));
  assert.equal(Object.keys(editF([], many).flags).length, 1000);
  const bad = [null, [true], 'x', { a: 1 }, { a: null }, { '': true }, { '  ': true }, { ['x'.repeat(257)]: true }, { ...many, extra: true }, JSON.parse('{"__proto__": {"a": 1}}')];
  for (const flags of bad) assert.throws(() => editF([], flags), /IMAGE2D_BAD_REQUEST/);
  // A "__proto__" key is an ordinary flag, the prototype is not touched.
  const proto = editF([], JSON.parse('{"__proto__": true}')).flags;
  assert.equal(Object.getPrototypeOf(proto), Object.prototype);
  assert.deepEqual(Object.entries(proto), [['__proto__', true]]);
});

test('image flags: read as booleans, merged on save, kept when the editor sends none', async () => {
  const dir = fresh();
  const image = path.join(dir, 'a.jpg');
  writeFileSync(labelPath(image), '{"flags": {"note": "keep", "cat": false, "x": null, "__proto__": true}, "shapes": []}');
  let read = await readLabels(image);
  assert.deepEqual(Object.entries(read.flags), [['cat', false], ['__proto__', true]]);
  assert.equal(Object.getPrototypeOf(read.flags), Object.prototype);
  await writeLabels(image, editF([], { cat: true, dog: true }, read.stamp));
  assert.deepEqual(Object.entries(readJson(labelPath(image)).flags), [['note', 'keep'], ['cat', true], ['x', null], ['__proto__', true], ['dog', true]]);
  // No flags sent: the file's flags stay exactly as they are, even when they are not an object.
  writeJson(labelPath(image), { flags: ['odd'], shapes: [] });
  read = await readLabels(image);
  assert.deepEqual(read.flags, {});
  let next = await writeLabels(image, edit([{ src: null, kind: 'rectangle', label: 'a', points: [[1, 1], [5, 5]] }], read.stamp));
  assert.deepEqual(readJson(labelPath(image)).flags, ['odd']);
  next = await writeLabels(image, editF([], { cat: false }, next.stamp));
  assert.deepEqual(readJson(labelPath(image)).flags, { cat: false });
  writeJson(labelPath(image), { shapes: [] });
  read = await readLabels(image);
  await writeLabels(image, edit([], read.stamp));
  assert.equal('flags' in readJson(labelPath(image)), false);
});

test('an image with only flags gets a file when one is true', async () => {
  const dir = fresh();
  const image = path.join(dir, 'a.jpg');
  assert.deepEqual(await writeLabels(image, editF([], { cat: false, dog: false })), { stamp: null });
  assert.equal(existsSync(labelPath(image)), false);
  await writeLabels(image, editF([], { cat: false, dog: true }), { version: '0.1.0' });
  assert.deepEqual(readJson(labelPath(image)), {
    version: '0.1.0', flags: { cat: false, dog: true }, shapes: [], imagePath: 'a.jpg', imageData: null, imageHeight: 80, imageWidth: 100,
  });
  assert.deepEqual((await readLabels(image)).flags, { cat: false, dog: true });
});

test('points: single-point editable, clamped and rounded, round trip, 2-point point stays untouched', async () => {
  assert.deepEqual(editableShape({ label: 'nose', points: [[12.5, 24.25]], shape_type: 'point' }), {
    kind: 'point', label: 'nose', points: [[12.5, 24.25]], group: null, difficult: false,
  });
  assert.equal(editableShape({ label: 'bad0', points: [], shape_type: 'point' }), null);
  assert.equal(editableShape({ label: 'bad2', points: [[1, 2], [3, 4]], shape_type: 'point' }), null);
  assert.deepEqual(edit([{ src: null, kind: 'point', label: 'p', points: [[120.126, -3.4]] }]).shapes[0].points, [[100, 0]]);
  assert.deepEqual(edit([{ src: null, kind: 'point', label: 'p', points: [[10.126, 20.984]] }]).shapes[0].points, [[10.13, 20.98]]);
  for (const points of [[], [[1, 2], [3, 4]], [[NaN, 1]]])
    assert.throws(() => edit([{ src: null, kind: 'point', label: 'p', points }]), /IMAGE2D_BAD_REQUEST/);
  const dir = fresh();
  const image = path.join(dir, 'a.jpg');
  const twoPt = { label: 'pair', points: [[1, 2], [3, 4]], shape_type: 'point', custom: 7 };
  writeJson(labelPath(image), {
    shapes: [
      { label: 'eye', text: 'left', points: [[10, 20]], group_id: 4, shape_type: 'point', flags: { vis: true }, score: 0.8 },
      twoPt,
    ],
  });
  const read = await readLabels(image);
  assert.deepEqual([read.shapes, read.kept], [[{ src: 0, kind: 'point', label: 'eye', points: [[10, 20]], group: 4, difficult: false }], 1]);
  const { stamp } = await writeLabels(image, edit([
    { ...read.shapes[0], label: 'pupil', points: [[15.556, 25.111]] },
    { src: null, kind: 'point', label: 'nose', points: [[50, 40]] },
  ], read.stamp));
  const data = readJson(labelPath(image));
  assert.deepEqual(data.shapes, [
    { label: 'pupil', text: 'left', points: [[15.56, 25.11]], group_id: 4, shape_type: 'point', flags: { vis: true }, score: 0.8 },
    { label: 'nose', text: '', points: [[50, 40]], group_id: null, shape_type: 'point', flags: {} },
    twoPt,
  ]);
  const again = await readLabels(image);
  assert.equal(again.stamp, stamp);
  assert.equal(again.kept, 1);
  assert.deepEqual(again.shapes.map((s) => [s.kind, s.label, s.points]), [
    ['point', 'pupil', [[15.56, 25.11]]],
    ['point', 'nose', [[50, 40]]],
  ]);
  // A shape with src cannot change kind between point and another kind.
  await assert.rejects(writeLabels(image, edit([{ ...again.shapes[0], kind: 'rectangle', points: [[1, 1], [5, 5]] }], stamp)), /IMAGE2D_BAD_REQUEST/);
});

test('keypoint instances: group_id and difficult are read, checked, written and survive a round trip', async () => {
  // group: a non-negative safe integer group_id, anything else null; difficult: only true counts.
  const read1 = (/** @type {Record<string, unknown>} */ extra) => editableShape({ label: 'p', points: [[1, 2]], shape_type: 'point', ...extra });
  assert.deepEqual([read1({ group_id: 0 })?.group, read1({ group_id: 7 })?.group, read1({ group_id: 2 ** 53 - 1 })?.group], [0, 7, 2 ** 53 - 1]);
  for (const group_id of [1.5, -1, '3', null, true, 2 ** 53, NaN]) assert.equal(read1({ group_id })?.group, null, String(group_id));
  assert.equal(read1({})?.group, null);
  assert.deepEqual([read1({ difficult: true })?.difficult, read1({ difficult: 'yes' })?.difficult, read1({})?.difficult], [true, false, false]);
  // Page input: both optional (null / false), otherwise checked.
  const pt = { src: null, kind: 'point', label: 'p', points: [[1, 2]] };
  assert.deepEqual(edit([pt]).shapes[0], { ...pt, group: null, difficult: false });
  assert.deepEqual(edit([{ ...pt, group: 3, difficult: true }]).shapes[0], { ...pt, group: 3, difficult: true });
  for (const bad of [{ group: -1 }, { group: 1.5 }, { group: '1' }, { group: 2 ** 53 }, { difficult: 1 }, { difficult: null }, { difficult: 'true' }])
    assert.throws(() => edit([{ ...pt, ...bad }]), /IMAGE2D_BAD_REQUEST/, JSON.stringify(bad));

  const dir = fresh();
  const image = path.join(dir, 'a.jpg');
  writeJson(labelPath(image), {
    shapes: [
      { label: 'person', points: [[10, 10], [60, 70]], group_id: 1.5, shape_type: 'rectangle', score: 0.9 },
      { label: 'nose', points: [[20, 20]], group_id: 2, shape_type: 'point', difficult: false },
      { label: 'eye', points: [[30, 20]], group_id: 2, shape_type: 'point', difficult: 'odd' },
    ],
  });
  const read = await readLabels(image);
  assert.deepEqual(read.shapes.map((s) => [s.label, s.group, s.difficult]), [['person', null, false], ['nose', 2, false], ['eye', 2, false]]);
  const [box, nose, eye] = read.shapes;
  const { stamp } = await writeLabels(image, edit([
    { ...box, group: 0 },
    nose, // stored difficult: false is written again
    { ...eye, difficult: true },
    { src: null, kind: 'point', label: 'ear', points: [[40, 20]], group: 0 }, // not difficult and no stored field: none written
    { src: null, kind: 'point', label: 'hip', points: [[40, 50]], group: 0, difficult: true },
  ], read.stamp));
  const data = readJson(labelPath(image));
  assert.deepEqual(data.shapes, [
    { label: 'person', text: '', points: [[10, 10], [60, 70]], group_id: 0, shape_type: 'rectangle', flags: {}, score: 0.9 },
    { label: 'nose', text: '', points: [[20, 20]], group_id: 2, difficult: false, shape_type: 'point', flags: {} },
    { label: 'eye', text: '', points: [[30, 20]], group_id: 2, difficult: true, shape_type: 'point', flags: {} },
    { label: 'ear', text: '', points: [[40, 20]], group_id: 0, shape_type: 'point', flags: {} },
    { label: 'hip', text: '', points: [[40, 50]], group_id: 0, difficult: true, shape_type: 'point', flags: {} },
  ]);
  const again = await readLabels(image);
  assert.equal(again.stamp, stamp);
  assert.deepEqual(again.shapes.map((s) => [s.label, s.group, s.difficult]), [['person', 0, false], ['nose', 2, false], ['eye', 2, true], ['ear', 0, false], ['hip', 0, true]]);
  // Clearing: group null is written as null; difficult turned off on a shape that had it is written as false.
  await writeLabels(image, edit(again.shapes.map((s) => ({ ...s, group: null, difficult: false })), again.stamp), { base: again.base });
  assert.deepEqual(readJson(labelPath(image)).shapes.map((/** @type {Record<string, unknown>} */ s) => [s.group_id, s.difficult]), [
    [null, undefined], [null, false], [null, false], [null, undefined], [null, false],
  ]);
});
