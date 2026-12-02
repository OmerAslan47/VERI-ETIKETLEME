// COCO ↔ YOLO on a small dataset with real images made by ffmpeg and a COCO file full of edge cases.
import assert from 'node:assert/strict';
import { constants } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { imageSize, parseNames, readClassNames, readCoco, readLabelme, readYolo, writeCoco, writeYolo } from './convert.js';
import { createUniqueDir } from './frames.js';

const installed = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const skip = installed ? false : 'ffmpeg/ffprobe not on PATH';
const root = mkdtempSync(path.join(tmpdir(), 'convert-test-'));
const images = path.join(root, 'ds', 'images');
const cocoFile = path.join(root, 'coco.json');
/** @param {string} file @param {string} size */
const makeImage = (file, size) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=red:s=${size}:d=1`, '-frames:v', '1', file]);
/** A file with only a PNG header, which is all imageSize reads. @param {string} file @param {number} width @param {number} height */
function pngHeader(file, width, height) {
  const head = Buffer.alloc(24);
  head.writeUInt32BE(0x89504e47, 0);
  head.writeUInt32BE(0x0d0a1a0a, 4);
  head.writeUInt32BE(13, 8);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, head);
}

before(() => {
  mkdirSync(path.join(images, 'sub'), { recursive: true });
  if (installed) {
    makeImage(path.join(images, 'a.png'), '64x48');
    makeImage(path.join(images, 'sub', 'b.jpg'), '80x60');
    makeImage(path.join(images, 'c.bmp'), '30x20');
    // The same JPEG with an EXIF APP1 segment saying "orientation 6" (shown turned by 90°).
    const jpg = readFileSync(path.join(images, 'sub', 'b.jpg'));
    const tiff = Buffer.alloc(26);
    tiff.write('II', 0, 'latin1');
    tiff.writeUInt16LE(42, 2);
    tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(1, 8);
    tiff.writeUInt16LE(0x0112, 10);
    tiff.writeUInt16LE(3, 12);
    tiff.writeUInt32LE(1, 14);
    tiff.writeUInt16LE(6, 18);
    const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
    const length = Buffer.alloc(2);
    length.writeUInt16BE(payload.length + 2);
    writeFileSync(path.join(images, 'exif.jpg'), Buffer.concat([jpg.subarray(0, 2), Buffer.from([0xff, 0xe1]), length, payload, jpg.subarray(2)]));
  }
  writeFileSync(cocoFile, JSON.stringify({
    images: [
      { id: 10, file_name: 'a.png', width: 64, height: 48 },
      { id: 11, file_name: 'sub/b.jpg', width: 80, height: 60 },
      { id: 12, file_name: '../evil.png', width: 10, height: 10 },
      { id: 13, file_name: 'nosize.png' },
    ],
    categories: [{ id: 7, name: 'dog' }, { id: 3, name: 'cat' }],
    annotations: [
      { id: 1, image_id: 10, category_id: 3, bbox: [16, 12, 32, 24], segmentation: [[16, 12, 48, 12, 48, 36, 16, 36]], iscrowd: 0 },
      { id: 2, image_id: 11, category_id: 7, bbox: [0, 0, 40, 30], segmentation: [[0, 0, 40, 0, 40, 30], [50, 50, 52, 50, 52, 52]], iscrowd: 0 },
      { id: 3, image_id: 99, category_id: 3, bbox: [1, 1, 2, 2] },
      { id: 4, image_id: 10, category_id: 5, bbox: [1, 1, 2, 2] },
      { id: 5, image_id: 10, category_id: 3, bbox: [1, 1, 0, 2] },
      { id: 6, image_id: 10, category_id: 3, bbox: [0, 0, 10, 10], iscrowd: 1, segmentation: { counts: [1], size: [48, 64] } },
      { id: 7, image_id: 11, category_id: 3, bbox: [60, 40, 30, 30], segmentation: { counts: [1], size: [60, 80] }, iscrowd: 0 },
    ],
  }));
});
after(() => rmSync(root, { recursive: true, force: true }));

test('readCoco maps category ids in id order and counts every skipped or degraded annotation', async () => {
  const ds = await readCoco(cocoFile);
  assert.deepEqual(ds.categories, ['cat', 'dog']);
  assert.deepEqual(ds.images.map((i) => i.file), ['a.png', 'sub/b.jpg', '../evil.png']);
  assert.deepEqual(ds.images[1].objects, [
    { category: 1, bbox: [0, 0, 40, 30], polygon: [0, 0, 40, 0, 40, 30] },
    { category: 0, bbox: [60, 40, 20, 20] },
  ]);
  assert.deepEqual(ds.warnings, {
    missingImage: 1, unknownClass: 1, badBox: 1, badPolygon: 0, crowd: 1, rle: 1, keypoints: 0, multiPolygon: 1, noSize: 1, noLabels: 0, duplicateName: 0,
    badName: 0, boxPolygon: 0, points: 0, otherShape: 0, imageFlags: 0, badLabelFile: 0, polygonAsBox: 0, obbClipped: 0,
  });
  writeFileSync(path.join(root, 'captions.json'), JSON.stringify({ images: [], annotations: [{ caption: 'x' }] }));
  await assert.rejects(readCoco(path.join(root, 'captions.json')), { message: 'CONVERT_INVALID' });
  await assert.rejects(readCoco(path.join(root, 'ds', 'images')), { message: 'CONVERT_INVALID' });
});

test('writeYolo writes normalized boxes or polygons, data.yaml, and never writes outside its folder', async () => {
  const ds = await readCoco(cocoFile);
  const boxes = await createUniqueDir(path.join(root, 'yolo-boxes'));
  const written = await writeYolo(ds, boxes, { polygons: false });
  assert.deepEqual([written.images, written.objects], [3, 3]);
  assert.equal(Object.values(written.warnings).reduce((a, b) => a + b, 0), 0);
  assert.equal(readFileSync(path.join(boxes, 'labels', 'a.txt'), 'utf8'), '0 0.500000 0.500000 0.500000 0.500000\n');
  assert.equal(readFileSync(path.join(boxes, 'labels', 'sub', 'b.txt'), 'utf8'), '1 0.250000 0.250000 0.500000 0.500000\n0 0.875000 0.833333 0.250000 0.333333\n');
  assert.deepEqual(readdirSync(boxes).sort(), ['data.yaml', 'labels']);
  assert.ok(readdirSync(path.join(boxes, 'labels')).includes('evil.txt'));
  assert.deepEqual(parseNames(readFileSync(path.join(boxes, 'data.yaml'), 'utf8')), ['cat', 'dog']);
  const polys = await createUniqueDir(path.join(root, 'yolo-polys'));
  await writeYolo(ds, polys, { polygons: true });
  assert.equal(readFileSync(path.join(polys, 'labels', 'a.txt'), 'utf8'), '0 0.250000 0.250000 0.750000 0.250000 0.750000 0.750000 0.250000 0.750000\n');
});

test('two images that share a name keep the first label file and report the second', async () => {
  const ds = { categories: ['x'], warnings: {}, images: [
    { file: 'p.jpg', width: 10, height: 10, objects: [] }, { file: 'p.png', width: 10, height: 10, objects: [] }] };
  const result = await writeYolo(ds, await createUniqueDir(path.join(root, 'dup')), { polygons: false });
  assert.equal(result.images, 1);
  assert.equal(result.warnings.duplicateName, 1);
});

test('imageSize reads PNG and JPEG headers, applies EXIF rotation, and asks ffprobe for other formats', { skip }, async () => {
  assert.deepEqual(await imageSize(path.join(images, 'a.png')), { width: 64, height: 48 });
  assert.deepEqual(await imageSize(path.join(images, 'sub', 'b.jpg')), { width: 80, height: 60 });
  assert.deepEqual(await imageSize(path.join(images, 'exif.jpg')), { width: 60, height: 80 });
  assert.deepEqual(await imageSize(path.join(images, 'c.bmp')), { width: 30, height: 20 });
});

test('class names come from data.yaml in any of its forms, or classes.txt', async () => {
  assert.deepEqual(parseNames("names: ['cat', \"dog\", bird]\n"), ['cat', 'dog', 'bird']);
  assert.deepEqual(parseNames('path: x\nnames:\n  - cat\n  - dog\nnc: 2\n'), ['cat', 'dog']);
  assert.deepEqual(parseNames('names:\n  0: cat\n  1: dog  # comment\n'), ['cat', 'dog']);
  assert.equal(parseNames('names:\n  0: cat\n  2: dog\n'), null);
  assert.equal(parseNames('nc: 2\n'), null);
  const dir = path.join(root, 'names');
  mkdirSync(dir);
  await assert.rejects(readClassNames(dir), { message: 'NO_CLASSES' });
  writeFileSync(path.join(dir, 'classes.txt'), 'cat\r\ndog\r\n');
  assert.deepEqual(await readClassNames(dir), ['cat', 'dog']);
});

test('parseNames reads the forms PyYAML and Ultralytics write, and refuses what it cannot read', () => {
  /** @type {[string, string[] | null][]} */
  const cases = [
    ['\uFEFFnames: [a, b]', ['a', 'b']],
    ['names:\n- a\n- b\nval: v', ['a', 'b']], // PyYAML's default list style
    ['names:\n  0: a\n\n# note\n  1: b', ['a', 'b']],
    ["names: {0: 'a, b', '1': c}  # map", ['a, b', 'c']],
    ["names: ['a', 'b',\n        'c']  # [3 classes]", ['a', 'b', 'c']], // a long list wrapped over two lines
    ['names:\n  0: "say \\"hi\\""\n  1: \'it\'\'s\' # c\n  2: back\\slash', ['say "hi"', "it's", 'back\\slash']],
    ['names:\n- "\\xE7anta"\n- "k\\xF6pek"\n- "\\U0001F600"\n- "a\\_b"', ['çanta', 'köpek', '😀', 'a\u00a0b']], // PyYAML's default escapes
    ["names: [bird's, cat's]", ["bird's", "cat's"]],
    ["names: {0: men's, 1: women's}", ["men's", "women's"]],
    ["names: ['it''s', 'a''''b']", ["it's", "a''b"]],
    ["names: [foo:'bar, baz']", ["foo:'bar", "baz'"]],
    ['names: {"0":"a, b","1":"c"}', ['a, b', 'c']], // compact JSON-style map
    ['names:\n- cat\n  # comment\n  dog', null], // text after a comment is not part of the name
    ["names:\n- 'cat' # c\n  more\n- 'dog'", null],
    // long names as PyYAML wraps them at 80 columns, plain and double-quoted with an escaped line break
    ['names:\n- traffic light with a very long descriptive annotation name that goes past eighty\n  columns easily\n- a',
      ['traffic light with a very long descriptive annotation name that goes past eighty columns easily', 'a']],
    ['names:\n  0: "\\xE7anta with a long\\\n    \\ name"\n  1: b', ['çanta with a long name', 'b']],
    ["names:\n- 'a long quoted name\n  #x'\n- b\n  # note", ['a long quoted name #x', 'b']], // '#' that continues a quoted name
    ['names:\n  - !!str cat\n  - dog', null], // tags, anchors and nested lists are not plain names
    ['names:\n  - &a cat\n  - *a', null],
    ['names:\n- [a]', null],
    ['names: [a, b] garbage', null],
    ['names: ["ab\\\n    cd", "x\n  y"]', ['abcd', 'x y']], // PyYAML wraps long quoted names with an escaped line break
    ['names:\n- a' + String.fromCharCode(0xa0), ['a' + String.fromCharCode(0xa0)]], // only spaces and tabs are YAML whitespace
    ["names: ['hello\n  world']", ['hello world']],
    ['names: [a, b\nval: [c]', null], // an unclosed list must not swallow the next key
    ['names: [[a], [b]]', null],
    ['names:\n  - cat\n  1: dog', null], // a block is a list or a map, not both
    ['names:\n  - 0: cat\n  - 1: dog', null], // a list of mappings, not of names
    ['names: [a, b', null],
    ['names:\n  0: a\n  x y', null],
    ['names:\n- "\\q"', null],
    ['names:\n  1: dog\n  0: cat', ['cat', 'dog']], // indexes in any order
    ['names:\n  0: cat\n  1000000000: dog', null], // a huge index must not size an array (it crashed the worker)
    ['names:\n  0: cat\n  4294967295: dog', null], // nor vanish past the array index limit
    ['names: {0: a, 2: b}', null], // a missing index
    ['names: {0: a, 0: b}', ['b']], // a repeated index keeps the last item, as in PyYAML
    ['names:\n  0: cat\nnames:\n  0: car', null], // a repeated key: PyYAML keeps the last one, so refuse to pick
  ];
  for (const [yaml, names] of cases) assert.deepEqual(parseNames(yaml), names, yaml);
});

test('data.yaml is read in linear time, so a hostile file cannot freeze the worker', () => {
  const run = 60000; // each case took seconds before (comment hashes: exponential; the others: quadratic)
  /** @type {[string, string[] | null][]} */
  const cases = [
    [`names:\n  0: cat ${'# '.repeat(16)}\n     x\n`, null], // comment hashes, then a line that is not a comment
    [`names:\n- a${' '.repeat(run)}b\n`, [`a${' '.repeat(run)}b`]],
    [`names: {0: ${"a'".repeat(run)}}\n`, ["a'".repeat(run)]],
    [`names:\n-${' '.repeat(run)}a b\n`, null],
  ];
  for (const [yaml, names] of cases) {
    const t0 = performance.now();
    assert.deepEqual(parseNames(yaml), names);
    const took = performance.now() - t0;
    assert.ok(took < 500, `${Math.round(took)} ms for ${JSON.stringify(yaml.slice(0, 30))}`);
  }
});

test('readCoco accepts a BOM, refuses broken entries and repeated ids, and counts polygons it cannot read', async () => {
  const file = path.join(root, 'strict.json');
  const base = { images: [{ id: 1, file_name: 'a.png', width: 100, height: 100 }], categories: [{ id: 1, name: 'cat' }], annotations: [] };
  const odd = { id: 1, image_id: 1, category_id: 1, bbox: [0, 0, 20, 20], segmentation: [[0, 0, 20, 0, 20, 20, 10]] };
  writeFileSync(file, '\uFEFF' + JSON.stringify({ ...base, annotations: [odd] }));
  const ds = await readCoco(file);
  assert.deepEqual(ds.images[0].objects, [{ category: 0, bbox: [0, 0, 20, 20] }]);
  assert.equal(ds.warnings.badPolygon, 1);
  writeFileSync(file, JSON.stringify({ ...base, images: [{ id: 1, file_name: 'a.png' }], annotations: [odd] }));
  const sizeless = (await readCoco(file)).warnings;
  assert.deepEqual([sizeless.noSize, sizeless.missingImage], [1, 0]); // its labels go with the skipped image
  writeFileSync(file, JSON.stringify({ ...base, images: [{ id: 1, file_name: 'a.png', width: true, height: [9] }] }));
  assert.equal((await readCoco(file)).warnings.noSize, 1);
  writeFileSync(file, JSON.stringify({ ...base, categories: [{ id: '10', name: 'ten' }, { id: 'a', name: 'alpha' }, { id: '2', name: 'two' }] }));
  assert.deepEqual((await readCoco(file)).categories, ['two', 'ten', 'alpha']); // ids written as text still sort by number
  for (const broken of [
    { ...base, annotations: [null] },
    { ...base, images: [...base.images, { id: 1, file_name: 'b.png', width: 9, height: 9 }] },
    { ...base, categories: [{ id: 1, name: 'cat' }, { id: 1, name: 'dog' }] },
    { ...base, images: [{ id: 2, width: 9, height: 9 }] },
    { ...base, categories: [null] },
  ]) {
    writeFileSync(file, JSON.stringify(broken));
    await assert.rejects(readCoco(file), { message: 'CONVERT_INVALID' }, JSON.stringify(broken));
  }
});

test('readCoco calls a file too large for one string COCO_TOO_LARGE, not CONVERT_INVALID', async () => {
  // Grown with truncate, so nothing is written: one byte past the V8 string limit (about 512 MB), then past 2 GiB.
  const file = path.join(root, 'huge.json');
  for (const size of [constants.MAX_STRING_LENGTH + 1, 2 ** 31 + 1]) {
    writeFileSync(file, '');
    truncateSync(file, size);
    await assert.rejects(readCoco(file), { message: 'COCO_TOO_LARGE' }, String(size));
  }
  rmSync(file);
});

test('polygon mode writes every object as a polygon, odd file names are skipped, and tricky class names round-trip', async () => {
  const categories = ['say "hi"', 'back\\slash', "it's", '#x: [y]'];
  const ds = { categories, warnings: {}, images: [
    { file: 'C:\\data\\m.jpg', width: 100, height: 50, objects: [
      { category: 0, bbox: [10, 10, 20, 20], polygon: [10, 10, 30, 10, 30, 30] }, { category: 3, bbox: [50, 0, 50, 50] }] },
    { file: 'cam/12:00:01.jpg', width: 10, height: 10, objects: [] },
    { file: 'a:b.jpg', width: 10, height: 10, objects: [] }, // a Linux name, not the drive A:
    { file: 'dir./c.jpg', width: 10, height: 10, objects: [] }, // Windows would drop the dot and merge folders
    { file: 'cam2/Images/e.jpg', width: 10, height: 10, objects: [] }, // an images folder gets labels beside it
  ] };
  const out = await createUniqueDir(path.join(root, 'mixed'));
  const result = await writeYolo(ds, out, { polygons: true });
  assert.deepEqual([result.images, result.warnings.badName, result.warnings.boxPolygon], [2, 3, 1]);
  assert.equal(readFileSync(path.join(out, 'cam2', 'labels', 'e.txt'), 'utf8'), '');
  assert.equal(
    readFileSync(path.join(out, 'labels', 'data', 'm.txt'), 'utf8'),
    '0 0.100000 0.200000 0.300000 0.200000 0.300000 0.600000\n3 0.500000 0.000000 1.000000 0.000000 1.000000 1.000000 0.500000 1.000000\n',
  );
  assert.deepEqual(readdirSync(path.join(out, 'labels')), ['data']);
  assert.deepEqual(await readClassNames(out), categories);
});

test('readYolo finds labels as Ultralytics does: split folders, a flat labels/ folder, or next to the image', async () => {
  const split = path.join(root, 'split');
  pngHeader(path.join(split, 'train', 'images', 'a.png'), 100, 50);
  pngHeader(path.join(split, 'valid', 'images', 'b.png'), 100, 50);
  mkdirSync(path.join(split, 'train', 'labels'));
  writeFileSync(path.join(split, 'train', 'labels', 'a.txt'), '0 0.5 0.5 0.2 0.2\n');
  writeFileSync(path.join(split, 'valid', 'images', 'b.txt'), '0 0.5 0.5 0.2 0.2\n');
  writeFileSync(path.join(split, 'data.yaml'), "train: ../train/images\nval: ../valid/images\n\nnc: 1\nnames: ['cat']\n");
  const ds = await readYolo(split);
  assert.deepEqual(ds.images.map((i) => [i.file, i.objects.length]), [['train/images/a.png', 1], ['valid/images/b.png', 1]]);
  assert.equal(ds.warnings.noLabels, 0);
  const back = await createUniqueDir(path.join(root, 'split-yolo')); // written back where Ultralytics looks
  await writeYolo(ds, back, { polygons: false });
  for (const f of [['train', 'labels', 'a.txt'], ['valid', 'labels', 'b.txt']])
    assert.equal(readFileSync(path.join(back, ...f), 'utf8'), '0 0.500000 0.500000 0.200000 0.200000\n');
  const flat = path.join(root, 'flat');
  pngHeader(path.join(flat, 'c.png'), 10, 10);
  mkdirSync(path.join(flat, 'labels'));
  writeFileSync(path.join(flat, 'labels', 'c.txt'), '0 0.5 0.5 1 1\n');
  writeFileSync(path.join(flat, 'classes.txt'), 'cat\n');
  assert.deepEqual((await readYolo(flat)).images[0].objects, [{ category: 0, bbox: [0, 0, 10, 10] }]);
  const beside = path.join(root, 'beside'); // a .txt next to the image still counts when labels/ lacks it
  pngHeader(path.join(beside, 'images', 'd.png'), 10, 10);
  writeFileSync(path.join(beside, 'images', 'd.txt'), '0 0.5 0.5 1 1\n');
  mkdirSync(path.join(beside, 'labels'));
  writeFileSync(path.join(beside, 'classes.txt'), 'cat\n');
  assert.equal((await readYolo(beside)).images[0].objects.length, 1);
});

test('imageSize skips JPEG fill bytes and returns null for truncated or zero-size headers', async () => {
  /** @param {string} name @param {number[]} bytes */
  const file = (name, bytes) => {
    writeFileSync(path.join(root, name), Buffer.from(bytes));
    return path.join(root, name);
  };
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x30, 0x00, 0x40, 0x03, 0x01, 0x11, 0x00];
  assert.deepEqual(await imageSize(file('fill.jpg', [0xff, 0xd8, 0xff, ...sof])), { width: 64, height: 48 });
  assert.equal(await imageSize(file('trunc.png', [0x89, 0x50, 0x4e, 0x47])), null);
  assert.equal(await imageSize(file('badlen.jpg', [0xff, 0xd8, 0xff, 0xe1, 0x00, 0x00, 0, 0, 0, 0, 0])), null);
  assert.equal(await imageSize(file('zero.jpg', [0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0, 0, 0, 0, 0x03, 0x01])), null);
  assert.equal(await imageSize(file('shortsof.jpg', [0xff, 0xd8, 0xff, 0xc0, 0x00, 0x02, 0x08, 0x00, 0x30, 0x00, 0x40])), null);
  const started = Date.now(); // a broken file full of 0xFF used to be read again for every byte (about 20 s here)
  assert.equal(await imageSize(file('ffrun.jpg', [0xff, 0xd8, ...new Array(1_000_000).fill(0xff)])), null);
  assert.ok(Date.now() - started < 2000);
});

test('parseNames reads back what PyYAML reads from 186 data.yaml files written as real tools write them', () => {
  // Made once with PyYAML 6.0.3: yaml.dump defaults (non-ASCII as \xE7 …), allow_unicode, flow lists wrapped at 30–120
  // columns, Ultralytics' safe_dump block map and Roboflow's repr() list; each entry is [text, names from yaml.safe_load].
  /** @type {[string, string[]][]} */
  const cases = JSON.parse(readFileSync(new URL('./fixtures/data-yaml.json', import.meta.url), 'utf8'));
  assert.equal(cases.length, 186);
  for (const [yaml, names] of cases) assert.deepEqual(parseNames(yaml), names, yaml);
});

test('YOLO lines: an OBB reads as a polygon, a confidence column is refused, a pose label keeps its box', async () => {
  const dir = path.join(root, 'kinds');
  pngHeader(path.join(dir, 'images', 'a.png'), 100, 100);
  mkdirSync(path.join(dir, 'labels'));
  writeFileSync(path.join(dir, 'classes.txt'), 'cat\n');
  writeFileSync(path.join(dir, 'labels', 'a.txt'), '0 0.25 0.25 0.75 0.25 0.75 0.5 0.25 0.5\n0 0.5 0.5 0.25 0.25 0.9\n');
  const ds = await readYolo(dir);
  assert.deepEqual(ds.images[0].objects, [{ category: 0, bbox: [25, 25, 50, 25], polygon: [25, 25, 75, 25, 75, 50, 25, 50] }]);
  assert.equal(ds.warnings.badBox, 1); // a prediction line (box + confidence) is not a label
  // A pose dataset: kpt_shape [2, 3] puts 2 keypoints of x, y, visibility after each box.
  writeFileSync(path.join(dir, 'data.yaml'), 'kpt_shape: [2, 3]\nnames:\n  0: person\n');
  writeFileSync(path.join(dir, 'labels', 'a.txt'), '0 0.5 0.5 0.25 0.25 0.45 0.45 2 0.55 0.55 1\n');
  const pose = await readYolo(dir);
  assert.deepEqual(pose.images[0].objects, [{ category: 0, bbox: [37.5, 37.5, 25, 25] }]);
  assert.equal(pose.warnings.keypoints, 1);
});

test('kpt_shape is read in every YAML form, a broken one stops the read, and keypoints count only kept boxes', async () => {
  const dir = path.join(root, 'pose');
  pngHeader(path.join(dir, 'images', 'a.png'), 100, 100);
  mkdirSync(path.join(dir, 'labels'));
  // box + 2 keypoints of x, y (kpt_shape [2, 2]); then a box outside the image; then text where keypoints belong
  writeFileSync(path.join(dir, 'labels', 'a.txt'), '0 0.5 0.5 0.25 0.25 0.45 0.45 0.55 0.55\n0 1.5 0.5 0.25 0.25 0.4 0.4 0.6 0.6\n0 0.5 0.5 0.25 0.25 a b c d\n');
  for (const shape of ['kpt_shape:\n- 2\n- 2\n', 'kpt_shape: [2,\n  2]\n', 'kpt_shape:\n  - 2\n  - 2\n']) {
    writeFileSync(path.join(dir, 'data.yaml'), `${shape}names:\n  0: person\n`);
    const ds = await readYolo(dir);
    assert.deepEqual(ds.images[0].objects, [{ category: 0, bbox: [37.5, 37.5, 25, 25] }], shape);
    assert.deepEqual([ds.warnings.keypoints, ds.warnings.badBox], [1, 2], shape);
  }
  writeFileSync(path.join(dir, 'data.yaml'), 'kpt_shape: [17]\nnames:\n  0: person\n');
  await assert.rejects(readYolo(dir), { message: 'CONVERT_INVALID' });
  writeFileSync(path.join(dir, 'data.yaml'), 'meta:\n  kpt_shape: [2, 2]\nnames:\n  0: person\n'); // not a top-level key
  assert.equal((await readYolo(dir)).warnings.keypoints, 0);
});

test('readYolo and writeYolo report progress and stop when cancelled', async () => {
  const dir = path.join(root, 'many');
  for (let i = 0; i < 250; i++) pngHeader(path.join(dir, 'images', `${i}.png`), 8, 8);
  writeFileSync(path.join(dir, 'classes.txt'), 'x\n');
  /** @type {number[][]} */
  const seen = [];
  const ds = await readYolo(dir, { onProgress: (done, total) => seen.push([done, total]) });
  assert.deepEqual(seen, [[0, 250], [100, 250], [200, 250]]);
  const stop = new AbortController();
  await assert.rejects(readYolo(dir, { signal: stop.signal, onProgress: (done) => done === 100 && stop.abort() }), { message: 'CANCELLED' });
  const out = await createUniqueDir(path.join(root, 'many-out'));
  const halt = new AbortController();
  await assert.rejects(writeYolo(ds, out, { polygons: false, signal: halt.signal, onProgress: (done) => done === 100 && halt.abort() }), {
    message: 'CANCELLED',
  });
  assert.equal(readdirSync(path.join(out, 'labels')).length, 101); // stopped right after the image it was on (the IPC removes the folder)
  // A stop is a stop even when there is nothing to read or write (not "no images", not a finished empty output).
  const empty = path.join(root, 'empty-stop');
  mkdirSync(path.join(empty, 'images', 'deep'), { recursive: true });
  writeFileSync(path.join(empty, 'classes.txt'), 'x\n');
  const gone = new AbortController();
  gone.abort();
  await assert.rejects(readYolo(empty, { signal: gone.signal }), { message: 'CANCELLED' });
  const emptyOut = await createUniqueDir(path.join(root, 'empty-out'));
  await assert.rejects(writeYolo({ categories: ['x'], images: [], warnings: {} }, emptyOut, { polygons: false, signal: gone.signal }), { message: 'CANCELLED' });
});

test('background images get an empty label, and file names are told apart as Windows does', async () => {
  const ds = { categories: ['x'], warnings: {}, images: [
    { file: 'train/a.jpg', width: 10, height: 10, objects: [] },
    { file: 'val/a.jpg', width: 10, height: 10, objects: [] }, // the same name in another folder gets its own label
    { file: 'çiçek ılık/Gölge İ.jpg', width: 10, height: 10, objects: [] },
    { file: 'ı.jpg', width: 10, height: 10, objects: [] }, // NTFS keeps ı and I apart (checked on Windows 11) …
    { file: 'I.jpg', width: 10, height: 10, objects: [] },
    { file: 'ş.jpg', width: 10, height: 10, objects: [] }, // … but ş and Ş are one name there
    { file: 'Ş.jpg', width: 10, height: 10, objects: [] },
  ] };
  const out = await createUniqueDir(path.join(root, 'names-win'));
  const result = await writeYolo(ds, out, { polygons: false });
  assert.deepEqual([result.images, result.warnings.duplicateName], [6, 1]);
  for (const f of ['train/a.txt', 'val/a.txt', 'çiçek ılık/Gölge İ.txt', 'ı.txt', 'I.txt', 'ş.txt'])
    assert.equal(readFileSync(path.join(out, 'labels', f), 'utf8'), '');
});

test('annotations.json is plain ASCII, so pycocotools reads Turkish names right even in a Windows code page', async () => {
  const out = await createUniqueDir(path.join(root, 'ascii'));
  const ds = { categories: ['çanta: büyük', '😀'], warnings: {}, images: [
    { file: 'eğitim/görüntü 1.png', width: 10, height: 10, objects: [{ category: 0, bbox: [1, 1, 2, 2] }] }] };
  await writeCoco(ds, out, { polygons: false });
  const raw = readFileSync(path.join(out, 'annotations.json'), 'latin1');
  assert.match(raw, /^[\x00-\x7e]*$/);
  const coco = JSON.parse(raw);
  assert.deepEqual([coco.categories.map((/** @type {{ name: string }} */ c) => c.name), coco.images[0].file_name], [['çanta: büyük', '😀'], 'eğitim/görüntü 1.png']);
});

test('random datasets survive COCO → YOLO → COCO and YOLO → COCO → YOLO', async () => {
  let seed = 2026;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647; // Park–Miller, so every run sees the same data
  const dir = path.join(root, 'prop');
  const ids = [3, 9, 27, 81]; // sparse COCO category ids
  /** @type {{ id: number, file_name: string, width: number, height: number }[]} */
  const images = [];
  /** @type {{ image_id: number, category_id: number, bbox: number[], segmentation: number[][] }[]} */
  const annotations = [];
  for (let i = 0; i < 30; i++) {
    const width = 16 + Math.floor(rand() * 1500), height = 16 + Math.floor(rand() * 1500);
    images.push({ id: 500 + i, file_name: `s${i % 3}/i${i}.png`, width, height });
    pngHeader(path.join(dir, 'images', `s${i % 3}`, `i${i}.png`), width, height);
    for (let k = Math.floor(rand() * 5); k > 0; k--) {
      const w = 1 + rand() * (width - 2), h = 1 + rand() * (height - 2), x = rand() * (width - w), y = rand() * (height - h);
      const segmentation = rand() < 0.5 ? [[x, y, x + w, y, x + w / 2, y + h]] : [];
      annotations.push({ image_id: 500 + i, category_id: ids[Math.floor(rand() * 4)], bbox: [x, y, w, h], segmentation });
    }
  }
  const cocoIn = path.join(root, 'prop.json');
  const categories = ids.map((id) => ({ id, name: `c${id}` }));
  writeFileSync(cocoIn, JSON.stringify({ images, annotations: annotations.map((a, i) => ({ id: i + 1, iscrowd: 0, ...a })), categories }));
  /** @param {number[]} a @param {number[]} b */
  const near = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 0.011); // COCO keeps 2 decimals
  // COCO → YOLO → COCO: classes keep their order (ids become 1, 2, 3 …); boxes and polygons move by rounding only.
  const yolo = await createUniqueDir(path.join(root, 'prop-yolo'));
  await writeYolo(await readCoco(cocoIn), yolo, { polygons: true });
  cpSync(path.join(yolo, 'labels'), path.join(dir, 'labels'), { recursive: true });
  cpSync(path.join(yolo, 'data.yaml'), path.join(dir, 'data.yaml'));
  const cocoOut = await createUniqueDir(path.join(root, 'prop-coco'));
  await writeCoco(await readYolo(dir), cocoOut, { polygons: true });
  /** @type {{ images: { id: number, file_name: string }[], annotations: { image_id: number, category_id: number, bbox: number[], segmentation: number[][] }[], categories: { name: string }[] }} */
  const coco = JSON.parse(readFileSync(path.join(cocoOut, 'annotations.json'), 'utf8'));
  assert.deepEqual(coco.categories.map((c) => c.name), ['c3', 'c9', 'c27', 'c81']);
  const fileOf = new Map(coco.images.map((im) => [im.id, im.file_name]));
  for (const im of images) {
    const want = annotations.filter((a) => a.image_id === im.id);
    const got = coco.annotations.filter((a) => fileOf.get(a.image_id) === im.file_name);
    assert.equal(got.length, want.length, im.file_name);
    want.forEach((a, k) => {
      assert.equal(ids[got[k].category_id - 1], a.category_id);
      assert.ok(near(got[k].bbox, a.bbox), `${im.file_name}: ${got[k].bbox} vs ${a.bbox}`);
      if (a.segmentation.length) assert.ok(near(got[k].segmentation[0], a.segmentation[0]), `${im.file_name}: polygon`);
    });
  }
  // YOLO → COCO → YOLO: every label file comes back with the same classes and shapes (compared in pixels).
  const back = await createUniqueDir(path.join(root, 'prop-back'));
  await writeYolo(await readCoco(path.join(cocoOut, 'annotations.json')), back, { polygons: true });
  assert.equal(readFileSync(path.join(back, 'data.yaml'), 'utf8'), readFileSync(path.join(dir, 'data.yaml'), 'utf8'));
  for (const im of images) {
    const label = path.join('labels', ...im.file_name.replace(/\.png$/, '.txt').split('/'));
    /** @param {string} file */
    const rows = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ').map(Number));
    /** @param {number[]} row */
    const px = (row) => row.slice(1).map((v, j) => v * (j % 2 ? im.height : im.width));
    const before = rows(path.join(dir, label)), after = rows(path.join(back, label));
    assert.equal(after.length, before.length, label);
    before.forEach((row, k) => assert.ok(after[k][0] === row[0] && near(px(after[k]), px(row)), `${label} line ${k + 1}`));
  }
});

test('COCO → YOLO → COCO keeps boxes, polygons, classes and image sizes', { skip }, async () => {
  const yolo = await createUniqueDir(path.join(root, 'round'));
  await writeYolo(await readCoco(cocoFile), yolo, { polygons: true });
  const ds = path.join(root, 'ds');
  cpSync(path.join(yolo, 'labels'), path.join(ds, 'labels'), { recursive: true });
  cpSync(path.join(yolo, 'data.yaml'), path.join(ds, 'data.yaml'));
  writeFileSync(path.join(ds, 'labels', 'c.txt'), '0 0.5 0.5 0.5 0.5\n5 0.5 0.5 0.1 0.1\n0 1.5 0.5 0.1 0.1\n0 0.5 0.5\n');
  const back = await readYolo(ds);
  assert.deepEqual(back.categories, ['cat', 'dog']);
  assert.deepEqual(back.images.map((i) => [i.file, i.width, i.height]), [['a.png', 64, 48], ['c.bmp', 30, 20], ['exif.jpg', 60, 80], ['sub/b.jpg', 80, 60]]);
  assert.equal(back.warnings.noLabels, 1); // exif.jpg has no label file
  assert.equal(back.warnings.unknownClass, 1);
  assert.equal(back.warnings.badBox, 2); // a coordinate of 1.5 and a line with too few numbers
  const out = await createUniqueDir(path.join(root, 'coco-out'));
  assert.deepEqual(await writeCoco(back, out, { polygons: true }).then((r) => [r.images, r.objects]), [4, 4]);
  const coco = JSON.parse(readFileSync(path.join(out, 'annotations.json'), 'utf8'));
  assert.deepEqual(coco.categories.map((/** @type {{ id: number, name: string }} */ c) => [c.id, c.name]), [[1, 'cat'], [2, 'dog']]);
  const a = coco.annotations.find((/** @type {{ image_id: number }} */ x) => x.image_id === 1);
  assert.deepEqual([a.category_id, a.bbox, a.area, a.segmentation], [1, [16, 12, 32, 24], 768, [[16, 12, 48, 12, 48, 36, 16, 36]]]);
  const b = coco.annotations.filter((/** @type {{ image_id: number }} */ x) => x.image_id === 4).map((/** @type {{ category_id: number, bbox: number[] }} */ x) => [x.category_id, x.bbox]);
  assert.deepEqual(b, [[2, [0, 0, 40, 30]], [1, [60, 40, 20, 20]]]);
});

test('readLabelme reads 2D editor folders and exports to YOLO, YOLO polygons, YOLO-OBB and COCO', async () => {
  const dir = path.join(root, 'labelme');
  mkdirSync(path.join(dir, 'sub'), { recursive: true });
  /** @param {string} file @param {number} w @param {number} h */
  const img = (file, w, h) => (installed ? makeImage(file, `${w}x${h}`) : pngHeader(file, w, h));
  img(path.join(dir, 'a.png'), 100, 80);
  img(path.join(dir, 'fallback.png'), 100, 80);
  img(path.join(dir, 'sub', 'bg.png'), 50, 40);
  img(path.join(dir, 'broken.png'), 40, 40);
  img(path.join(dir, 'notobj.png'), 40, 40);
  writeFileSync(path.join(dir, 'nosize.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  writeFileSync(
    path.join(dir, 'a.json'),
    '\uFEFF' + JSON.stringify({
      version: '0.1.0',
      flags: { indoor: true, night: false },
      imagePath: 'ignored/other.jpg',
      imageWidth: 100,
      imageHeight: 80,
      shapes: [
        { label: 'beta', shape_type: 'rectangle', points: [[10, 20], [50, 60]] },
        { label: 'alpha', shape_type: 'rectangle', points: [[60, 10], [80, 10], [80, 30], [60, 30]] },
        { label: 'alpha', shape_type: 'polygon', points: [[10, 10], [30, 10], [20, 30], [10, 10]] }, // closing point repeated
        { label: 'Zebra', shape_type: 'rotation', points: [[30, 20], [42, 36], [34, 42], [22, 26]] },
        { label: 'key', shape_type: 'point', points: [[5, 5]] },
        { label: 'circ', shape_type: 'circle', points: [[10, 10], [20, 20]] },
        { label: 'badrot', shape_type: 'rotation', points: [[0, 0], [10, 0], [15, 10], [0, 10]] }, // not a rectangle
        { label: '   ', shape_type: 'rectangle', points: [[0, 0], [10, 10]] }, // blank label
      ],
    }),
  );
  // Size fallback (no imageWidth/imageHeight), no true flags, clipped rectangle, and rotated box sticking outside image
  writeFileSync(
    path.join(dir, 'fallback.json'),
    JSON.stringify({
      flags: { outdoor: false },
      shapes: [
        { label: 'beta', shape_type: 'rectangle', points: [[-10, 0], [30, 20]] },
        { label: 'alpha', shape_type: 'rotation', points: [[-4, 12], [8, 28], [0, 34], [-12, 18]] },
      ],
    }),
  );
  writeFileSync(path.join(dir, 'broken.json'), '{bad json');
  writeFileSync(path.join(dir, 'notobj.json'), '[1, 2, 3]');

  const ds = await readLabelme(dir);
  // Categories sorted by Unicode code point: 'Zebra' (0x5a) < 'alpha' (0x61) < 'beta' (0x62); skipped shapes excluded
  assert.deepEqual(ds.categories, ['Zebra', 'alpha', 'beta']);
  assert.deepEqual(ds.images.map((i) => [i.file, i.width, i.height]), [
    ['a.png', 100, 80],
    ['fallback.png', 100, 80],
    ['sub/bg.png', 50, 40],
  ]);
  assert.deepEqual(ds.images[0].objects, [
    { category: 2, bbox: [10, 20, 40, 40] },
    { category: 1, bbox: [60, 10, 20, 20] },
    { category: 1, bbox: [10, 10, 20, 20], polygon: [10, 10, 30, 10, 20, 30] },
    { category: 0, bbox: [22, 20, 20, 22], polygon: [30, 20, 42, 36, 34, 42, 22, 26], obb: [30, 20, 42, 36, 34, 42, 22, 26] },
  ]);
  assert.deepEqual(ds.images[1].objects, [
    { category: 2, bbox: [0, 0, 30, 20] },
    { category: 1, bbox: [0, 12, 8, 22], polygon: [-4, 12, 8, 28, 0, 34, -12, 18], obb: [-4, 12, 8, 28, 0, 34, -12, 18] },
  ]);
  assert.deepEqual(ds.images[2].objects, []); // no JSON -> background
  assert.deepEqual(ds.warnings, {
    missingImage: 0, unknownClass: 0, badBox: 0, badPolygon: 0, crowd: 0, rle: 0, keypoints: 0, multiPolygon: 0,
    noSize: 1, noLabels: 0, duplicateName: 0, badName: 0, boxPolygon: 0,
    points: 1, otherShape: 3, imageFlags: 1, badLabelFile: 2, polygonAsBox: 0, obbClipped: 0,
  });

  // 1) LabelMe -> YOLO (boxes)
  const yoloBoxes = await createUniqueDir(path.join(root, 'lm-yolo'));
  const resBoxes = await writeYolo(ds, yoloBoxes, { polygons: false });
  assert.deepEqual([resBoxes.images, resBoxes.objects], [3, 6]);
  assert.equal(Object.values(resBoxes.warnings).reduce((a, b) => a + b, 0), 0);
  assert.deepEqual(readdirSync(path.join(yoloBoxes, 'labels')).sort(), ['a.txt', 'fallback.txt', 'sub']); // broken/notobj/nosize skipped
  assert.equal(readFileSync(path.join(yoloBoxes, 'labels', 'sub', 'bg.txt'), 'utf8'), '');
  assert.equal(
    readFileSync(path.join(yoloBoxes, 'labels', 'a.txt'), 'utf8'),
    [
      '2 0.300000 0.500000 0.400000 0.500000',
      '1 0.700000 0.250000 0.200000 0.250000',
      '1 0.200000 0.250000 0.200000 0.250000',
      '0 0.320000 0.387500 0.200000 0.275000',
    ].join('\n') + '\n',
  );
  assert.deepEqual(parseNames(readFileSync(path.join(yoloBoxes, 'data.yaml'), 'utf8')), ['Zebra', 'alpha', 'beta']);

  // 2) LabelMe -> YOLO with polygons
  const yoloPolys = await createUniqueDir(path.join(root, 'lm-yolo-poly'));
  const resPolys = await writeYolo(ds, yoloPolys, { polygons: true });
  assert.deepEqual([resPolys.images, resPolys.objects, resPolys.warnings.boxPolygon], [3, 6, 3]);
  assert.equal(
    readFileSync(path.join(yoloPolys, 'labels', 'a.txt'), 'utf8'),
    [
      '2 0.100000 0.250000 0.500000 0.250000 0.500000 0.750000 0.100000 0.750000',
      '1 0.600000 0.125000 0.800000 0.125000 0.800000 0.375000 0.600000 0.375000',
      '1 0.100000 0.125000 0.300000 0.125000 0.200000 0.375000',
      '0 0.300000 0.250000 0.420000 0.450000 0.340000 0.525000 0.220000 0.325000',
    ].join('\n') + '\n',
  );

  // 3) LabelMe -> YOLO-OBB (polygons option ignored; rotated box, rectangle 4 corners, polygon as box + warning, clamping + warning)
  const yoloObb = await createUniqueDir(path.join(root, 'lm-yolo-obb'));
  const resObb = await writeYolo(ds, yoloObb, { polygons: true, obb: true });
  assert.deepEqual([resObb.images, resObb.objects], [3, 6]);
  assert.deepEqual([resObb.warnings.polygonAsBox, resObb.warnings.obbClipped, resObb.warnings.boxPolygon], [1, 1, 0]);
  assert.equal(
    readFileSync(path.join(yoloObb, 'labels', 'a.txt'), 'utf8'),
    [
      '2 0.100000 0.250000 0.500000 0.250000 0.500000 0.750000 0.100000 0.750000',
      '1 0.600000 0.125000 0.800000 0.125000 0.800000 0.375000 0.600000 0.375000',
      '1 0.100000 0.125000 0.300000 0.125000 0.300000 0.375000 0.100000 0.375000',
      '0 0.300000 0.250000 0.420000 0.450000 0.340000 0.525000 0.220000 0.325000',
    ].join('\n') + '\n',
  );
  assert.equal(
    readFileSync(path.join(yoloObb, 'labels', 'fallback.txt'), 'utf8'),
    [
      '2 0.000000 0.000000 0.300000 0.000000 0.300000 0.250000 0.000000 0.250000',
      '1 0.000000 0.150000 0.080000 0.350000 0.000000 0.425000 0.000000 0.225000',
    ].join('\n') + '\n',
  );
  assert.equal(readFileSync(path.join(yoloObb, 'labels', 'sub', 'bg.txt'), 'utf8'), '');
  assert.deepEqual(parseNames(readFileSync(path.join(yoloObb, 'data.yaml'), 'utf8')), ['Zebra', 'alpha', 'beta']);

  // 4) LabelMe -> COCO
  const cocoOut = await createUniqueDir(path.join(root, 'lm-coco'));
  const resCoco = await writeCoco(ds, cocoOut, { polygons: true });
  assert.deepEqual([resCoco.images, resCoco.objects], [3, 6]);
  const coco = JSON.parse(readFileSync(path.join(cocoOut, 'annotations.json'), 'utf8'));
  assert.deepEqual(coco.categories.map((/** @type {{ id: number, name: string }} */ c) => [c.id, c.name]), [[1, 'Zebra'], [2, 'alpha'], [3, 'beta']]);
  assert.deepEqual(coco.images.map((/** @type {{ file_name: string }} */ im) => im.file_name), ['a.png', 'fallback.png', 'sub/bg.png']);
  const rotAnn = coco.annotations.find((/** @type {{ category_id: number }} */ a) => a.category_id === 1);
  assert.deepEqual(rotAnn.bbox, [22, 20, 20, 22]);
  assert.deepEqual(rotAnn.segmentation, [[30, 20, 42, 36, 34, 42, 22, 26]]);
  const back = await readCoco(path.join(cocoOut, 'annotations.json'));
  assert.equal(Object.values(back.warnings).reduce((a, b) => a + b, 0), 0);
});

test('readLabelme reports progress, stops when cancelled, and rejects an empty folder', async () => {
  const empty = path.join(root, 'lm-empty');
  mkdirSync(empty);
  await assert.rejects(readLabelme(empty), { message: 'CONVERT_INVALID' });
  const many = path.join(root, 'lm-many');
  for (let i = 0; i < 250; i++) pngHeader(path.join(many, `${i}.png`), 8, 8);
  /** @type {number[][]} */
  const seen = [];
  const ds = await readLabelme(many, { onProgress: (done, total) => seen.push([done, total]) });
  assert.equal(ds.images.length, 250);
  assert.deepEqual(seen, [[0, 250], [100, 250], [200, 250]]);
  const stop = new AbortController();
  await assert.rejects(readLabelme(many, { signal: stop.signal, onProgress: (done) => done === 100 && stop.abort() }), { message: 'CANCELLED' });
});
