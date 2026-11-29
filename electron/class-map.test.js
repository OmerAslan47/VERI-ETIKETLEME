// Class mapping engine tests: spec validation/serialization, collision detection, pure mapping/preview,
// and real COCO <-> YOLO round-trips (using ffmpeg-generated images when installed).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import {
  applyClassMap,
  findCollisions,
  parseClassMap,
  previewClassMap,
  serializeClassMap,
  validateSpec,
} from './class-map.js';
import { parseNames, readCoco, readYolo, WARNINGS, writeCoco, writeYolo } from './convert.js';

const installed = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const skip = installed ? false : 'ffmpeg/ffprobe not on PATH';
const root = mkdtempSync(path.join(tmpdir(), 'class-map-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** @param {string} file @param {string} size */
const makeImage = (file, size) =>
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=blue:s=${size}:d=1`, '-frames:v', '1', file]);

/** @returns {Record<string, number>} */
const emptyWarnings = () => Object.fromEntries(WARNINGS.map((w) => [w, 0]));

test('validateSpec, parseClassMap and serializeClassMap round-trip and reject invalid specs', () => {
  const input = {
    schemaVersion: 1,
    rules: { car: '  araç  ', truck: 'araç', 'traffic light': null },
    targetClasses: ['  insan ', 'araç'],
    defaultAction: 'drop',
    emptyImages: 'drop',
  };
  const normalized = validateSpec(input);
  assert.deepEqual(normalized, {
    schemaVersion: 1,
    defaultAction: 'drop',
    emptyImages: 'drop',
    targetClasses: ['insan', 'araç'],
    rules: { car: 'araç', truck: 'araç', 'traffic light': null },
  });

  const text = serializeClassMap(input);
  assert.ok(text.endsWith('\n'));
  assert.ok(text.includes('\n  "schemaVersion": 1,'));
  assert.deepEqual(parseClassMap(text), normalized);
  assert.deepEqual(parseClassMap(`\ufeff${text}`), normalized);

  // Defaults and 256-character target accepted.
  const maxName = 'x'.repeat(256);
  const minimal = validateSpec({ schemaVersion: 1, rules: { a: maxName } });
  assert.deepEqual(minimal, {
    schemaVersion: 1,
    defaultAction: 'keep',
    emptyImages: 'keep',
    rules: { a: maxName },
  });

  // Invalid JSON inputs.
  for (const badText of ['', '{', 'null', '[]', '"str"', '42']) {
    assert.throws(() => parseClassMap(badText), /MAP_INVALID/, badText);
  }

  // Invalid shapes and field values.
  const overLimit = Object.fromEntries(Array.from({ length: 10001 }, (_, i) => [`c${i}`, 'x']));
  const badSpecs = [
    null,
    [],
    { rules: {} },
    { schemaVersion: 2, rules: {} },
    { schemaVersion: '1', rules: {} },
    { schemaVersion: 1, rules: {}, extra: true },
    { schemaVersion: 1 },
    { schemaVersion: 1, rules: null },
    { schemaVersion: 1, rules: [] },
    { schemaVersion: 1, rules: 'bad' },
    { schemaVersion: 1, rules: overLimit },
    { schemaVersion: 1, rules: { a: '' } },
    { schemaVersion: 1, rules: { a: '   ' } },
    { schemaVersion: 1, rules: { a: 'y'.repeat(257) } },
    { schemaVersion: 1, rules: { a: 123 } },
    { schemaVersion: 1, rules: { a: true } },
    { schemaVersion: 1, rules: { a: {} } },
    { schemaVersion: 1, rules: { a: undefined } },
    { schemaVersion: 1, rules: {}, targetClasses: 'cat' },
    { schemaVersion: 1, rules: {}, targetClasses: null },
    { schemaVersion: 1, rules: {}, targetClasses: [''] },
    { schemaVersion: 1, rules: {}, targetClasses: ['   '] },
    { schemaVersion: 1, rules: {}, targetClasses: [123] },
    { schemaVersion: 1, rules: {}, targetClasses: ['z'.repeat(257)] },
    { schemaVersion: 1, rules: {}, targetClasses: ['cat', 'cat'] },
    { schemaVersion: 1, rules: {}, targetClasses: ['cat', ' cat '] },
    { schemaVersion: 1, rules: {}, defaultAction: 'ignore' },
    { schemaVersion: 1, rules: {}, defaultAction: null },
    { schemaVersion: 1, rules: {}, emptyImages: 'remove' },
    { schemaVersion: 1, rules: {}, emptyImages: null },
  ];
  for (const bad of badSpecs) {
    assert.throws(() => validateSpec(bad), /MAP_INVALID/);
  }
});

test('findCollisions detects case, whitespace and Turkish I/ı/İ/i collisions without grouping distinct names', () => {
  assert.deepEqual(findCollisions(['Helmet', 'helmet ']), [['Helmet', 'helmet ']]);
  assert.deepEqual(findCollisions(['a  b', 'a b']), [['a  b', 'a b']]);
  assert.deepEqual(findCollisions(['İnsan', 'insan']), [['İnsan', 'insan']]);
  assert.deepEqual(findCollisions(['IŞIK', 'ışık']), [['IŞIK', 'ışık']]);
  assert.deepEqual(findCollisions(['I\u0307nsan', 'insan']), [['I\u0307nsan', 'insan']]);
  assert.deepEqual(findCollisions(['cat', 'dog', 'bird', 'helmet']), []);
  assert.deepEqual(
    findCollisions(['cat', 'Helmet', 'dog', 'a  b', 'helmet ', 'İnsan', 'a b', 'insan']),
    [
      ['Helmet', 'helmet '],
      ['a  b', 'a b'],
      ['İnsan', 'insan'],
    ],
  );
});

test('applyClassMap handles rename, merge, drop, swap, targetClasses order, defaultAction, emptyImages, polygons and immutability', () => {
  const warnings = { ...emptyWarnings(), crowd: 2 };
  const dataset = {
    categories: ['zebra', 'car', 'truck', 'drop_me', 'alpha'],
    images: [
      {
        file: 'a.jpg',
        width: 100,
        height: 100,
        objects: [
          { category: 0, bbox: [1, 2, 10, 10], polygon: [1, 2, 11, 2, 11, 12, 1, 12] },
          { category: 1, bbox: [5, 5, 20, 15] },
          { category: 2, bbox: [30, 10, 15, 10] },
          { category: 4, bbox: [50, 50, 10, 10] },
        ],
      },
      {
        file: 'will_be_empty.jpg',
        width: 100,
        height: 100,
        objects: [{ category: 3, bbox: [0, 0, 10, 10] }],
      },
      {
        file: 'background.jpg',
        width: 100,
        height: 100,
        objects: [],
      },
    ],
    warnings,
  };
  const snapshot = structuredClone(dataset);

  // Rename, merge, drop, swap (zebra <-> alpha), explicit targetClasses with empty listed target + unlisted target after.
  const spec = {
    schemaVersion: 1,
    targetClasses: ['empty_listed', 'alpha'],
    rules: {
      zebra: 'alpha',
      alpha: 'zebra',
      car: 'vehicle',
      truck: 'vehicle',
      drop_me: null,
      unused_first: 'foo',
      unused_second: null,
    },
    emptyImages: 'keep',
  };

  const { dataset: outKeep, report: repKeep } = applyClassMap(dataset, spec);
  assert.deepEqual(dataset, snapshot); // never mutates input

  // Output order: targetClasses first ('empty_listed', 'alpha'), then remaining targets in source order ('vehicle', 'zebra').
  assert.deepEqual(outKeep.categories, ['empty_listed', 'alpha', 'vehicle', 'zebra']);
  assert.equal(outKeep.images.length, 3);
  assert.deepEqual(outKeep.images[0].objects, [
    { category: 1, bbox: [1, 2, 10, 10], polygon: [1, 2, 11, 2, 11, 12, 1, 12] }, // zebra -> alpha (1) with polygon
    { category: 2, bbox: [5, 5, 20, 15] }, // car -> vehicle (2)
    { category: 2, bbox: [30, 10, 15, 10] }, // truck -> vehicle (2)
    { category: 3, bbox: [50, 50, 10, 10] }, // alpha -> zebra (3)
  ]);
  assert.deepEqual(outKeep.images[1].objects, []);
  assert.deepEqual(outKeep.images[2].objects, []);
  assert.deepEqual(outKeep.warnings, warnings);
  outKeep.warnings.crowd = 99;
  outKeep.images[0].objects[0].bbox[0] = 999;
  assert.deepEqual(dataset, snapshot); // deep-copied warnings and objects

  assert.deepEqual(repKeep, {
    classes: [
      { name: 'empty_listed', objects: 0 },
      { name: 'alpha', objects: 1 },
      { name: 'vehicle', objects: 2 },
      { name: 'zebra', objects: 1 },
    ],
    sources: [
      { name: 'zebra', objects: 1, target: 'alpha' },
      { name: 'car', objects: 1, target: 'vehicle' },
      { name: 'truck', objects: 1, target: 'vehicle' },
      { name: 'drop_me', objects: 1, target: null },
      { name: 'alpha', objects: 1, target: 'zebra' },
    ],
    droppedObjects: 1,
    becameEmpty: 1,
    droppedImages: 0,
    unusedRules: ['unused_first', 'unused_second'],
    emptyTargets: ['empty_listed'],
  });

  // previewClassMap matches applyClassMap report without becameEmpty/droppedImages.
  const sourceClasses = [
    { name: 'zebra', objects: 1 },
    { name: 'car', objects: 1 },
    { name: 'truck', objects: 1 },
    { name: 'drop_me', objects: 1 },
    { name: 'alpha', objects: 1 },
  ];
  const preview = previewClassMap(sourceClasses, spec);
  assert.equal('becameEmpty' in preview, false);
  assert.equal('droppedImages' in preview, false);
  assert.deepEqual(preview, {
    classes: repKeep.classes,
    sources: repKeep.sources,
    droppedObjects: repKeep.droppedObjects,
    unusedRules: repKeep.unusedRules,
    emptyTargets: repKeep.emptyTargets,
  });

  // emptyImages: 'drop' drops only images that had objects before and 0 after; source-empty background image stays.
  const { dataset: outDrop, report: repDrop } = applyClassMap(dataset, { ...spec, emptyImages: 'drop' });
  assert.deepEqual(outDrop.images.map((im) => im.file), ['a.jpg', 'background.jpg']);
  assert.equal(repDrop.becameEmpty, 1);
  assert.equal(repDrop.droppedImages, 1);

  // defaultAction: 'drop' keeps only mapped classes.
  const { dataset: outDefaultDrop, report: repDefaultDrop } = applyClassMap(dataset, {
    schemaVersion: 1,
    defaultAction: 'drop',
    rules: { car: 'auto' },
  });
  assert.deepEqual(outDefaultDrop.categories, ['auto']);
  assert.equal(outDefaultDrop.images[0].objects.length, 1);
  assert.equal(outDefaultDrop.images[0].objects[0].category, 0);
  assert.equal(repDefaultDrop.droppedObjects, 4);

  // MAP_NO_CLASSES when every class is dropped and targetClasses is absent.
  assert.throws(
    () => applyClassMap(dataset, { schemaVersion: 1, defaultAction: 'drop', rules: {} }),
    /MAP_NO_CLASSES/,
  );
  assert.throws(
    () => previewClassMap(sourceClasses, { schemaVersion: 1, defaultAction: 'drop', rules: {} }),
    /MAP_NO_CLASSES/,
  );
});

test('real COCO JSON -> readCoco -> applyClassMap -> writeYolo writes expected data.yaml order and label class ids', async () => {
  const cocoPath = path.join(root, 'source.json');
  writeFileSync(
    cocoPath,
    JSON.stringify({
      images: [
        { id: 1, file_name: 'img1.jpg', width: 100, height: 100 },
        { id: 2, file_name: 'img2.jpg', width: 100, height: 100 },
      ],
      categories: [
        { id: 1, name: 'car' },
        { id: 2, name: 'truck' },
        { id: 3, name: 'person' },
        { id: 4, name: 'sign' },
      ],
      annotations: [
        { id: 1, image_id: 1, category_id: 1, bbox: [10, 20, 20, 40] },
        { id: 2, image_id: 1, category_id: 2, bbox: [50, 10, 30, 20] },
        { id: 3, image_id: 1, category_id: 3, bbox: [0, 0, 10, 10] },
        { id: 4, image_id: 2, category_id: 4, bbox: [20, 20, 20, 20] },
      ],
    }),
  );

  const loaded = await readCoco(cocoPath);
  const { dataset: mapped, report } = applyClassMap(loaded, {
    schemaVersion: 1,
    targetClasses: ['human', 'reserved', 'vehicle'],
    rules: { car: 'vehicle', truck: 'vehicle', person: 'human', sign: null },
    emptyImages: 'drop',
  });
  const outDir = path.join(root, 'out_yolo');
  mkdirSync(outDir);
  const written = await writeYolo(mapped, outDir, { polygons: false });
  assert.equal(written.images, 1);
  assert.equal(written.objects, 3);
  assert.equal(report.droppedImages, 1);

  const yamlText = readFileSync(path.join(outDir, 'data.yaml'), 'utf8');
  assert.deepEqual(parseNames(yamlText), ['human', 'reserved', 'vehicle']);
  const lines = readFileSync(path.join(outDir, 'labels', 'img1.txt'), 'utf8').trim().split('\n');
  assert.deepEqual(
    lines.map((l) => Number(l.split(' ')[0])),
    [2, 2, 0], // car->vehicle(2), truck->vehicle(2), person->human(0)
  );
});

test('real YOLO folder with ffmpeg images -> readYolo -> applyClassMap -> writeCoco writes expected categories and category_ids', { skip }, async () => {
  const yoloDir = path.join(root, 'yolo_src');
  mkdirSync(path.join(yoloDir, 'images'), { recursive: true });
  mkdirSync(path.join(yoloDir, 'labels'), { recursive: true });
  makeImage(path.join(yoloDir, 'images', 'a.png'), '100x80');
  makeImage(path.join(yoloDir, 'images', 'b.png'), '100x80');
  makeImage(path.join(yoloDir, 'images', 'bg.png'), '100x80');
  writeFileSync(path.join(yoloDir, 'classes.txt'), 'zebra\napple\ndrop\n');
  writeFileSync(path.join(yoloDir, 'labels', 'a.txt'), '0 0.5 0.5 0.4 0.4\n1 0.2 0.2 0.2 0.2\n');
  writeFileSync(path.join(yoloDir, 'labels', 'b.txt'), '2 0.5 0.5 0.2 0.2\n');
  writeFileSync(path.join(yoloDir, 'labels', 'bg.txt'), '');

  const loaded = await readYolo(yoloDir);
  const { dataset: mapped, report } = applyClassMap(loaded, {
    schemaVersion: 1,
    targetClasses: ['fruit', 'animal'],
    rules: { zebra: 'animal', apple: 'fruit', drop: null },
    emptyImages: 'drop',
  });
  const outDir = path.join(root, 'out_coco');
  mkdirSync(outDir);
  const written = await writeCoco(mapped, outDir, { polygons: false });
  assert.equal(written.images, 2); // a.png and bg.png stay; b.png dropped
  assert.equal(written.objects, 2);
  assert.equal(report.becameEmpty, 1);
  assert.equal(report.droppedImages, 1);

  const coco = JSON.parse(readFileSync(path.join(outDir, 'annotations.json'), 'utf8'));
  assert.deepEqual(coco.categories, [
    { id: 1, name: 'fruit', supercategory: '' },
    { id: 2, name: 'animal', supercategory: '' },
  ]);
  assert.deepEqual(coco.images.map((/** @type {{ file_name: string }} */ im) => im.file_name), ['a.png', 'bg.png']);
  assert.deepEqual(
    coco.annotations.map((/** @type {{ category_id: number }} */ a) => a.category_id),
    [2, 1], // zebra->animal(2), apple->fruit(1)
  );
});
