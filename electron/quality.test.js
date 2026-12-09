// Core tests for electron/quality.js with real files (and real ffmpeg where installed).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { analyze, detectFormat, splitOf, writeCleanCopy } from './quality.js';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const root = mkdtempSync(path.join(tmpdir(), 'quality-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

let dirSeq = 0;
/** @param {string} name */
function makeDir(name) {
  const d = path.join(root, `${++dirSeq}-${name}`);
  mkdirSync(d, { recursive: true });
  return d;
}

/** Writes a minimal valid 24-byte PNG header (imageSize reads it; ffmpeg cannot decode it). @param {string} file @param {number} width @param {number} height @param {number} [salt] */
function writePngHeader(file, width, height, salt = 0) {
  const head = Buffer.alloc(24 + (salt > 0 ? 4 : 0));
  head.writeUInt32BE(0x89504e47, 0);
  head.writeUInt32BE(0x0d0a1a0a, 4);
  head.writeUInt32BE(13, 8);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  if (salt > 0) head.writeUInt32BE(salt, 24);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, head);
}

/** Generates a real image using ffmpeg lavfi source. @param {string} file @param {string} src @param {string[]} [extra] */
function makeRealImage(file, src, extra = []) {
  mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', src, '-frames:v', '1', ...extra, file]);
}

/** Re-encodes an image via ffmpeg (e.g., JPEG quality + downscale). @param {string} src @param {string} dst @param {string[]} args */
function reencodeImage(src, dst, args) {
  mkdirSync(path.dirname(dst), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', src, ...args, dst]);
}

/** Recursive snapshot of every file path and SHA-256 hash under dir to prove immutability. @param {string} dir @param {string} [rel] @param {Record<string, string>} [out] */
function snapshotDir(dir, rel = '', out = {}) {
  const entries = readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    const child = rel ? `${rel}/${e.name}` : e.name;
    const full = path.join(dir, child);
    if (e.isDirectory()) snapshotDir(dir, child, out);
    else if (e.isFile()) out[child] = createHash('sha256').update(readFileSync(full)).digest('hex');
  }
  return out;
}

test('splitOf recognizes standard split names, numbers and COCO base-name tokens', () => {
  assert.equal(splitOf('train/images/a.jpg'), 'train');
  assert.equal(splitOf('training2/a.png'), 'train');
  assert.equal(splitOf('val/a.jpg'), 'val');
  assert.equal(splitOf('valid/images/b.jpg'), 'val');
  assert.equal(splitOf('validation01/b.jpg'), 'val');
  assert.equal(splitOf('test/c.jpg'), 'test');
  assert.equal(splitOf('testing3/c.jpg'), 'test');
  assert.equal(splitOf('instances_val2017'), 'val');
  assert.equal(splitOf('instances_train2017.json'), 'train');
  assert.equal(splitOf('annotations_test-1.json'), 'test');
  assert.equal(splitOf('annotations/instances_val2017.json'), null);
  assert.equal(splitOf('images/a.jpg'), null);
  assert.equal(splitOf('a.jpg'), null);
  assert.equal(splitOf('train.jpg'), null);
  assert.equal(splitOf(''), null);
});

test('detectFormat identifies YOLO, Roboflow COCO, COCO-2017, LabelMe and skips >512MB JSON', async () => {
  const yoloYaml = makeDir('det-yolo-yaml');
  writeFileSync(path.join(yoloYaml, 'data.yaml'), 'names: [cat]\n');
  assert.equal(await detectFormat(yoloYaml), 'yolo');

  const yoloClasses = makeDir('det-yolo-classes');
  writeFileSync(path.join(yoloClasses, 'classes.txt'), 'cat\n');
  assert.equal(await detectFormat(yoloClasses), 'yolo');

  const yoloLabels = makeDir('det-yolo-labels');
  mkdirSync(path.join(yoloLabels, 'labels'));
  assert.equal(await detectFormat(yoloLabels), 'yolo');

  const yoloSubLabels = makeDir('det-yolo-sub-labels');
  mkdirSync(path.join(yoloSubLabels, 'train', 'labels'), { recursive: true });
  assert.equal(await detectFormat(yoloSubLabels), 'yolo');

  // Roboflow-like COCO layout: train/_annotations.coco.json, valid/_annotations.coco.json
  const roboflow = makeDir('det-roboflow-coco');
  mkdirSync(path.join(roboflow, 'train'), { recursive: true });
  mkdirSync(path.join(roboflow, 'valid'), { recursive: true });
  writeFileSync(path.join(roboflow, 'train', '_annotations.coco.json'), JSON.stringify({ images: [], annotations: [], categories: [] }));
  writeFileSync(path.join(roboflow, 'valid', '_annotations.coco.json'), JSON.stringify({ images: [], annotations: [], categories: [] }));
  assert.equal(await detectFormat(roboflow), 'coco');

  // COCO-2017-like layout: annotations/instances_val2017.json + val2017/
  const coco2017 = makeDir('det-coco-2017');
  mkdirSync(path.join(coco2017, 'annotations'), { recursive: true });
  mkdirSync(path.join(coco2017, 'val2017'), { recursive: true });
  writeFileSync(path.join(coco2017, 'annotations', 'instances_val2017.json'), JSON.stringify({ images: [], annotations: [], categories: [] }));
  assert.equal(await detectFormat(coco2017), 'coco');

  // LabelMe: .json has same stem as an image next to it (even if JSON looks like COCO keys, sidecar is skipped)
  const labelme = makeDir('det-labelme');
  writePngHeader(path.join(labelme, 'a.png'), 64, 64);
  writeFileSync(path.join(labelme, 'a.json'), JSON.stringify({ shapes: [], imageWidth: 64, imageHeight: 64 }));
  assert.equal(await detectFormat(labelme), 'labelme');

  // Huge >512MB JSON is skipped by detectFormat -> falls back to labelme
  const huge = makeDir('det-huge');
  const hugeJson = path.join(huge, 'giant.json');
  writeFileSync(hugeJson, '');
  truncateSync(hugeJson, 512 * 1024 * 1024 + 1024);
  assert.equal(await detectFormat(huge), 'labelme');
});

test('near duplicates with real ffmpeg: re-encoded JPEG q=10 + 50% scale <= 8; different testsrc >= 20', async (t) => {
  if (!hasFfmpeg) return t.skip('ffmpeg not on PATH');
  const ds = makeDir('near-ffmpeg');
  writeFileSync(path.join(ds, 'data.yaml'), 'names: [obj]\n');

  // Base textured image (testsrc) and a genuinely different textured image (mandelbrot)
  const imgA = path.join(ds, 'images', 'train', 'a.png');
  const imgACopy = path.join(ds, 'images', 'val', 'a_copy.png');
  const imgANear = path.join(ds, 'images', 'val', 'a_near.jpg');
  const imgB = path.join(ds, 'images', 'train', 'b_diff.png');
  makeRealImage(imgA, 'testsrc=s=160x120:d=1');
  mkdirSync(path.dirname(imgACopy), { recursive: true });
  copyFileSync(imgA, imgACopy);
  reencodeImage(imgA, imgANear, ['-vf', 'scale=iw/2:ih/2', '-q:v', '10']);
  makeRealImage(imgB, 'testsrc2=s=160x120:d=1');

  for (const [split, name] of [
    ['train', 'a'],
    ['val', 'a_copy'],
    ['val', 'a_near'],
    ['train', 'b_diff'],
  ]) {
    const lf = path.join(ds, 'labels', split, `${name}.txt`);
    mkdirSync(path.dirname(lf), { recursive: true });
    writeFileSync(lf, '0 0.5 0.5 0.4 0.4\n');
  }

  // First check at threshold 8: a.png (+ exact copy a_copy.png) and a_near.jpg must join, b_diff.png must not
  const res8 = await analyze(ds, { format: 'yolo', nearThreshold: 8 });
  assert.equal(res8.report.nearChecked, true);
  assert.equal(res8.report.nearSkipReason, undefined);
  assert.equal(res8.report.duplicates.exact.length, 1);
  assert.equal(res8.report.duplicates.near.length, 1);
  const nearGroup = res8.report.duplicates.near[0];
  assert.ok(nearGroup.distance <= 8, `expected near distance <= 8, got ${nearGroup.distance}`);
  // Group must include both representatives AND exact copies: train/a.png, val/a_copy.png, val/a_near.jpg
  assert.equal(nearGroup.items.length, 3);
  assert.deepEqual(nearGroup.splits, ['train', 'val']);
  assert.equal(res8.report.metrics.exactDupImages, 1);
  assert.equal(res8.report.metrics.nearDupImages, 1); // 2 representatives - 1
  // Leak group spans train and val -> drops both val items, keeps train/a.png
  assert.equal(res8.report.leaks.length, 1);
  assert.equal(res8.report.cleanPlan.leaks.length, 2);
  assert.equal(res8.report.metrics.leakedImages, 2);

  // cleanPlan.exact drops val/a_copy.png (train beats val)
  const rels = res8.report.items.map((it) => it.rel);
  assert.deepEqual(
    res8.report.cleanPlan.exact.map((i) => rels[i]),
    ['val/a_copy.png'],
  );
  // cleanPlan.near keeps train/a.png's representative bucket and drops val/a_near.jpg
  assert.deepEqual(
    res8.report.cleanPlan.near.map((i) => rels[i]),
    ['val/a_near.jpg'],
  );
  // cleanPlan.leaks keeps train/a.png and drops both val items
  assert.deepEqual(
    res8.report.cleanPlan.leaks.map((i) => rels[i]),
    ['val/a_copy.png', 'val/a_near.jpg'],
  );

  // Now check at threshold 19: b_diff.png must STILL stay separate (distance >= 20)
  const res19 = await analyze(ds, { format: 'yolo', nearThreshold: 19 });
  assert.equal(res19.report.duplicates.near.length, 1);
  assert.equal(res19.report.duplicates.near[0].items.length, 3, 'different testsrc picture must have distance >= 20');
});

test('every computed label check, reader-forwarded issue, class balance and cleanPlan', async (t) => {
  if (!hasFfmpeg) return t.skip('ffmpeg not on PATH');
  const ds = makeDir('all-checks');
  // 3 classes: 0=cat, 1=dog, 2=unused_bird
  writeFileSync(path.join(ds, 'data.yaml'), 'names:\n  0: cat\n  1: dog\n  2: unused_bird\n');

  const mkImg = (/** @type {string} */ rel, /** @type {string} */ src) =>
    makeRealImage(path.join(ds, 'images', rel), src);
  const mkLbl = (/** @type {string} */ rel, /** @type {string} */ txt) => {
    const p = path.join(ds, 'labels', rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, txt);
  };

  // 1. train/normal.png: 28 normal cat boxes (20x20 on 400x400) + 1 huge cat sizeOutlier (360x360) -> z > 5
  mkImg('train/normal.png', 'testsrc=s=400x400:d=1');
  const boxes = [];
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 4; c++) {
      // Spread non-overlapping 20x20 boxes (w=0.05, h=0.05)
      const cx = (0.05 + c * 0.22).toFixed(4);
      const cy = (0.05 + r * 0.13).toFixed(4);
      boxes.push(`0 ${cx} ${cy} 0.0500 0.0500`);
    }
  }
  boxes.push('0 0.5000 0.5000 0.9000 0.9000'); // huge outlier: area 360x360 vs 20x20
  mkLbl('train/normal.txt', `${boxes.join('\n')}\n`);

  // 2. train/issues.png: duplicateLabel, conflictLabel, tinyBox, outOfBounds, unknownClass, badBox
  mkImg('train/issues.png', 'smptebars=s=200x200:d=1');
  mkLbl(
    'train/issues.txt',
    [
      '0 0.25 0.25 0.20 0.20', // box 0: cat [30,30,40,40]
      '0 0.25 0.25 0.20 0.20', // box 1: duplicateLabel (IoU 1.0, same class)
      '1 0.25 0.25 0.20 0.20', // box 2: conflictLabel (IoU 1.0, different class dog)
      '0 0.80 0.80 0.002 0.10', // box 3: tinyBox (width = 0.4 px < 1 px)
      '1 0.95 0.50 0.20 0.20', // box 4: outOfBounds (x2 = 210 > 200, clipped)
      '9 0.50 0.50 0.10 0.10', // unknownClass
      '0 0.50 0.50 2.00 0.10', // badBox (> 1.001)
    ].join('\n') + '\n',
  );

  // 3. train/tiny.png: 8x8 -> tinyImage
  mkImg('train/tiny.png', 'color=c=blue:s=8x8:d=1');
  mkLbl('train/tiny.txt', '');

  // 4. Exact duplicate across train & val with inconsistent labels: train/dup.png (cat) vs val/dup.png (dog)
  mkImg('train/dup.png', 'mandelbrot=s=100x100');
  mkdirSync(path.join(ds, 'images', 'val'), { recursive: true });
  copyFileSync(path.join(ds, 'images', 'train', 'dup.png'), path.join(ds, 'images', 'val', 'dup.png'));
  mkLbl('train/dup.txt', '0 0.5 0.5 0.2 0.2\n');
  mkLbl('val/dup.txt', '1 0.5 0.5 0.2 0.2\n');

  // 5. val/unreadable.png: garbage bytes -> noSize -> reported as unreadableImage (skipped)
  mkdirSync(path.join(ds, 'images', 'val'), { recursive: true });
  writeFileSync(path.join(ds, 'images', 'val', 'unreadable.png'), Buffer.from('not an image'));

  // 6. val/bg.png: missing .txt -> noLabels (info), background image
  mkImg('val/bg.png', 'rgbtestsrc=s=100x100:d=1');

  const { report } = await analyze(ds, { format: 'yolo', nearThreshold: 10 });

  // Verify every expected issue code & severity
  assert.equal(report.issues.sizeOutlier?.severity, 'warning');
  assert.equal(report.issues.sizeOutlier?.count, 1);
  assert.equal(report.issues.duplicateLabel?.severity, 'warning');
  assert.ok(report.issues.duplicateLabel.count >= 1);
  assert.equal(report.issues.conflictLabel?.severity, 'warning');
  assert.ok(report.issues.conflictLabel.count >= 1);
  assert.equal(report.issues.tinyBox?.severity, 'error');
  assert.equal(report.issues.tinyBox?.count, 1);
  assert.equal(report.issues.tinyImage?.severity, 'error');
  assert.equal(report.issues.tinyImage?.count, 1);
  assert.equal(report.issues.outOfBounds?.severity, 'warning');
  assert.equal(report.issues.outOfBounds?.count, 1);
  assert.equal(report.issues.unknownClass?.severity, 'error');
  assert.equal(report.issues.unknownClass?.count, 1);
  assert.equal(report.issues.badBox?.severity, 'error');
  assert.equal(report.issues.badBox?.count, 1);
  assert.equal(report.issues.inconsistentDuplicate?.severity, 'warning');
  assert.equal(report.issues.inconsistentDuplicate?.count, 1);
  assert.equal(report.issues.inconsistentDuplicate.samples[0].detail, 'train/dup.png');
  assert.equal(report.issues.unreadableImage?.severity, 'error');
  assert.equal(report.issues.unreadableImage?.count, 1); // reported once (not doubled by ffmpeg)
  assert.equal(report.issues.noLabels?.severity, 'info');
  assert.equal(report.issues.noLabels?.count, 1);

  // Counts
  assert.equal(report.counts.images, 7);
  assert.equal(report.counts.unreadable, 1);
  assert.equal(report.counts.labeled, 4);
  assert.equal(report.counts.background, 2); // train/tiny.png (empty txt) + val/bg.png (no txt)
  assert.deepEqual(report.counts.bySplit, { train: 4, val: 3, test: 0, none: 0 });

  // Skipped item has skipped: 'unreadableImage' and objects: 0
  const unreadableItem = report.items.find((it) => it.rel === 'val/unreadable.png');
  assert.equal(unreadableItem?.skipped, 'unreadableImage');
  assert.equal(unreadableItem?.objects, 0);

  // Class balance
  // cat (0): 29 (normal) + 3 (issues: 2 dup + 1 tinyBox) + 1 (train/dup) = 33 in train, 0 in val
  // dog (1): 2 (issues: conflict + outOfBounds) in train + 1 (val/dup) in val = 3 total
  // unused_bird (2): 0
  assert.equal(report.balance.classes[0].instances, 33);
  assert.equal(report.balance.classes[0].images, 3);
  assert.equal(report.balance.classes[0].bySplit.train, 33);
  assert.equal(report.balance.classes[0].bySplit.val, 0);
  assert.equal(report.balance.classes[1].instances, 3);
  assert.equal(report.balance.classes[1].images, 2);
  assert.deepEqual(report.balance.unused, [2]);
  assert.equal(report.balance.imbalanceRatio, 33 / 3);
  assert.equal(report.metrics.imbalanceRatio, 11);
  assert.equal(report.metrics.minInstances, 3);
  // Shannon entropy for (33, 3): p1=33/36, p2=3/36, H/ln(2)
  const p1 = 33 / 36;
  const p2 = 3 / 36;
  const expectedEntropy = -(p1 * Math.log(p1) + p2 * Math.log(p2)) / Math.log(2);
  assert.ok(Math.abs((report.balance.entropy ?? 0) - expectedEntropy) < 1e-12);
  // cat has train instances (33) and 0 in existing val split -> missingInSplit
  assert.deepEqual(report.balance.missingInSplit, [{ class: 0, split: 'val' }]);
  assert.equal(report.metrics.missingInVal, 1);

  // Error images: train/issues.png, train/tiny.png, val/unreadable.png
  const rels = report.items.map((it) => it.rel);
  assert.deepEqual(
    report.cleanPlan.labelErrors.map((i) => rels[i]),
    ['train/issues.png', 'train/tiny.png', 'val/unreadable.png'],
  );
  assert.equal(report.metrics.errorImages, 3);
});

test('writeCleanCopy for YOLO: removes dropped images, labels, masks, *.cache; keeps source intact; unique folder name', async (t) => {
  if (!hasFfmpeg) return t.skip('ffmpeg not on PATH');
  const ds = makeDir('clean-yolo');
  writeFileSync(path.join(ds, 'data.yaml'), 'names: [cat]\n');
  makeRealImage(path.join(ds, 'images', 'train', 'keep.png'), 'testsrc=s=64x64:d=1');
  mkdirSync(path.join(ds, 'images', 'val'), { recursive: true });
  copyFileSync(path.join(ds, 'images', 'train', 'keep.png'), path.join(ds, 'images', 'val', 'drop.png'));
  mkdirSync(path.join(ds, 'labels', 'train'), { recursive: true });
  mkdirSync(path.join(ds, 'labels', 'val'), { recursive: true });
  writeFileSync(path.join(ds, 'labels', 'train', 'keep.txt'), '0 0.5 0.5 0.4 0.4\n');
  writeFileSync(path.join(ds, 'labels', 'val', 'drop.txt'), '0 0.5 0.5 0.4 0.4\n');
  writeFileSync(path.join(ds, 'images', 'train', 'keep.png.mask.png'), Buffer.from('keep-mask'));
  writeFileSync(path.join(ds, 'images', 'val', 'drop.png.mask.png'), Buffer.from('drop-mask'));
  writeFileSync(path.join(ds, 'labels', 'train.cache'), Buffer.from('ultralytics-cache'));

  const beforeSnap = snapshotDir(ds);
  const res = await analyze(ds, { format: 'yolo' });

  const clean1 = await writeCleanCopy(res.state, { exact: true, near: false, leaks: false, labelErrors: false });
  assert.equal(clean1.folder, `${path.basename(ds)}_clean`);
  assert.equal(clean1.removed, 1);
  const out1 = path.join(path.dirname(ds), clean1.folder);
  assert.equal(existsSync(path.join(out1, 'data.yaml')), true);
  assert.equal(existsSync(path.join(out1, 'images', 'train', 'keep.png')), true);
  assert.equal(existsSync(path.join(out1, 'labels', 'train', 'keep.txt')), true);
  assert.equal(existsSync(path.join(out1, 'images', 'train', 'keep.png.mask.png')), true);
  assert.equal(existsSync(path.join(out1, 'images', 'val', 'drop.png')), false);
  assert.equal(existsSync(path.join(out1, 'labels', 'val', 'drop.txt')), false);
  assert.equal(existsSync(path.join(out1, 'images', 'val', 'drop.png.mask.png')), false);
  assert.equal(existsSync(path.join(out1, 'labels', 'train.cache')), false);

  // Second clean gets unique -2 suffix
  const clean2 = await writeCleanCopy(res.state, { exact: true, near: false, leaks: false, labelErrors: false });
  assert.equal(clean2.folder, `${path.basename(ds)}_clean-2`);
  assert.equal(existsSync(path.join(path.dirname(ds), clean2.folder, 'data.yaml')), true);

  // Source folder byte-identical
  assert.deepEqual(snapshotDir(ds), beforeSnap);
});

test('writeCleanCopy for LabelMe: drops exact duplicates and badLabelFile items with their .json and masks', async (t) => {
  if (!hasFfmpeg) return t.skip('ffmpeg not on PATH');
  const ds = makeDir('clean-labelme');
  makeRealImage(path.join(ds, 'a.png'), 'testsrc=s=64x64:d=1');
  copyFileSync(path.join(ds, 'a.png'), path.join(ds, 'b_dup.png'));
  makeRealImage(path.join(ds, 'broken.png'), 'mandelbrot=s=64x64');

  const lmJson = (/** @type {string} */ img) =>
    JSON.stringify({
      version: '5.0.1',
      flags: {},
      shapes: [{ label: 'box', points: [[10, 10], [40, 40]], shape_type: 'rectangle' }],
      imagePath: img,
      imageWidth: 64,
      imageHeight: 64,
    });
  writeFileSync(path.join(ds, 'a.json'), lmJson('a.png'));
  writeFileSync(path.join(ds, 'b_dup.json'), lmJson('b_dup.png'));
  writeFileSync(path.join(ds, 'broken.json'), '{not valid json');
  writeFileSync(path.join(ds, 'broken.png.mask.png'), Buffer.from('mask'));

  const beforeSnap = snapshotDir(ds);
  const res = await analyze(ds, { format: 'labelme' });
  assert.equal(res.report.issues.badLabelFile?.count, 1);
  const brokenItem = res.report.items.find((it) => it.rel === 'broken.png');
  assert.equal(brokenItem?.skipped, 'badLabelFile');

  const clean = await writeCleanCopy(res.state, { exact: true, near: false, leaks: false, labelErrors: true });
  assert.equal(clean.removed, 2); // b_dup.png + broken.png
  const out = path.join(path.dirname(ds), clean.folder);
  assert.equal(existsSync(path.join(out, 'a.png')), true);
  assert.equal(existsSync(path.join(out, 'a.json')), true);
  assert.equal(existsSync(path.join(out, 'b_dup.png')), false);
  assert.equal(existsSync(path.join(out, 'b_dup.json')), false);
  assert.equal(existsSync(path.join(out, 'broken.png')), false);
  assert.equal(existsSync(path.join(out, 'broken.json')), false);
  assert.equal(existsSync(path.join(out, 'broken.png.mask.png')), false);
  assert.deepEqual(snapshotDir(ds), beforeSnap);
});

test('ffmpeg decode failure marks unreadableImage, non-split dup is not a leak, and single-class balance returns null ratio/entropy', async (t) => {
  if (!hasFfmpeg) return t.skip('ffmpeg not on PATH');
  const ds = makeDir('edge-cases');
  writeFileSync(path.join(ds, 'data.yaml'), 'names: [only_class]\n');
  // Valid 24-byte PNG header (imageSize succeeds) but truncated body (ffmpeg fails to decode -> unreadableImage)
  writePngHeader(path.join(ds, 'images', 'trunc.png'), 64, 64, 99);
  writeFileSync(path.join(ds, 'images', 'trunc.txt'), '0 0.5 0.5 0.4 0.4\n');
  // Duplicate between train split and root (split: null) -> NOT a leak
  makeRealImage(path.join(ds, 'images', 'train', 'x.png'), 'testsrc=s=64x64:d=1');
  copyFileSync(path.join(ds, 'images', 'train', 'x.png'), path.join(ds, 'images', 'x_root.png'));
  mkdirSync(path.join(ds, 'labels', 'train'), { recursive: true });
  writeFileSync(path.join(ds, 'labels', 'train', 'x.txt'), '0 0.5 0.5 0.4 0.4\n');
  writeFileSync(path.join(ds, 'labels', 'x_root.txt'), '0 0.5 0.5 0.4 0.4\n');

  const ok = await analyze(ds, { format: 'yolo' });
  assert.equal(ok.report.issues.unreadableImage?.count, 1);
  assert.equal(ok.report.counts.unreadable, 1);
  assert.equal(ok.report.duplicates.exact.length, 1);
  assert.equal(ok.report.leaks.length, 0, 'duplicate between train and null split is not a leak');
  assert.equal(ok.report.balance.imbalanceRatio, null);
  assert.equal(ok.report.balance.entropy, null);
  assert.equal(ok.report.metrics.minInstances, 3);
});

test('aspect-ratio sizeOutlier and skipped items excluded from inconsistentDuplicate', async (t) => {
  if (!hasFfmpeg) return t.skip('ffmpeg not on PATH');
  const ds = makeDir('aspect-and-skip-dup');
  makeRealImage(path.join(ds, 'a.png'), 'testsrc=s=400x400:d=1');
  copyFileSync(path.join(ds, 'a.png'), path.join(ds, 'b.png'));
  const shapes = [];
  // 28 square 20x20 boxes (area 400, aspect 1.0) + 1 aspect-ratio outlier 200x2 (same area 400, aspect 100.0)
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 4; c++) {
      const x = 10 + c * 90;
      const y = 10 + r * 50;
      shapes.push({ label: 'thing', points: [[x, y], [x + 20, y + 20]], shape_type: 'rectangle' });
    }
  }
  shapes.push({ label: 'thing', points: [[100, 390], [300, 392]], shape_type: 'rectangle' });
  writeFileSync(
    path.join(ds, 'a.json'),
    JSON.stringify({ version: '5.0.1', flags: {}, shapes, imagePath: 'a.png', imageWidth: 400, imageHeight: 400 }),
  );
  // b.png is an exact copy of a.png, but its LabelMe JSON is broken -> skipped, must NOT trigger inconsistentDuplicate
  writeFileSync(path.join(ds, 'b.json'), '{broken');

  const { report } = await analyze(ds, { format: 'labelme' });
  assert.equal(report.issues.sizeOutlier?.count, 1);
  assert.equal(report.issues.badLabelFile?.count, 1);
  assert.equal(report.issues.inconsistentDuplicate, undefined);
});

test('COCO layouts (Roboflow + COCO-2017): resolution, escape rejection, missingImageFile, and filtered writeCleanCopy', async (t) => {
  if (!hasFfmpeg) return t.skip('ffmpeg not on PATH');

  // 1. Roboflow layout: train/_annotations.coco.json + valid/_annotations.coco.json
  const rf = makeDir('coco-roboflow');
  makeRealImage(path.join(rf, 'train', 'img1.png'), 'testsrc=s=80x60:d=1');
  mkdirSync(path.join(rf, 'valid'), { recursive: true });
  copyFileSync(path.join(rf, 'train', 'img1.png'), path.join(rf, 'valid', 'img1_leak.png'));
  makeRealImage(path.join(rf, 'valid', 'img2.png'), 'mandelbrot=s=80x60');
  // Put an outside image next to rf to verify '..' escape is blocked
  const outsideImg = path.join(root, 'outside-secret.png');
  makeRealImage(outsideImg, 'color=c=green:s=40x40:d=1');

  writeFileSync(
    path.join(rf, 'train', '_annotations.coco.json'),
    JSON.stringify({
      info: { description: 'roboflow-train' },
      licenses: [{ id: 1, name: 'MIT' }],
      customField: 'keep-me',
      categories: [{ id: 1, name: 'cat' }],
      images: [
        { id: 10, file_name: 'img1.png', width: 80, height: 60 },
        { id: 11, file_name: 'does-not-exist.png', width: 80, height: 60 },
        { id: 12, file_name: '../../outside-secret.png', width: 40, height: 40 },
      ],
      annotations: [
        { id: 100, image_id: 10, category_id: 1, bbox: [5, 5, 20, 20], area: 400, iscrowd: 0 },
        { id: 101, image_id: 999, category_id: 1, bbox: [5, 5, 20, 20], area: 400, iscrowd: 0 }, // missingImage
      ],
    }),
  );
  writeFileSync(
    path.join(rf, 'valid', '_annotations.coco.json'),
    JSON.stringify({
      info: { description: 'roboflow-val' },
      categories: [{ id: 1, name: 'cat' }],
      images: [
        { id: 20, file_name: 'img1_leak.png', width: 80, height: 60 },
        { id: 21, file_name: 'img2.png', width: 80, height: 60 },
      ],
      annotations: [
        { id: 200, image_id: 20, category_id: 1, bbox: [5, 5, 20, 20], area: 400, iscrowd: 0 },
        { id: 201, image_id: 21, category_id: 1, bbox: [10, 10, 30, 30], area: 900, iscrowd: 0 },
      ],
    }),
  );

  assert.equal(await detectFormat(rf), 'coco');
  const rfSnap = snapshotDir(rf);
  const rfRes = await analyze(rf, { format: 'coco' });
  assert.equal(rfRes.report.items.length, 3);
  assert.equal(rfRes.report.issues.missingImageFile?.count, 2); // missing + '..' escape
  assert.equal(rfRes.report.issues.missingImage?.count, 1);
  assert.equal(rfRes.report.leaks.length, 1);
  assert.deepEqual(rfRes.report.leaks[0].splits, ['train', 'val']);

  // Clean leaks -> drops valid/img1_leak.png and filters valid/_annotations.coco.json
  const rfClean = await writeCleanCopy(rfRes.state, { exact: false, near: false, leaks: true, labelErrors: false });
  assert.equal(rfClean.removed, 1);
  const rfOut = path.join(path.dirname(rf), rfClean.folder);
  assert.equal(existsSync(path.join(rfOut, 'train', 'img1.png')), true);
  assert.equal(existsSync(path.join(rfOut, 'valid', 'img1_leak.png')), false);
  assert.equal(existsSync(path.join(rfOut, 'valid', 'img2.png')), true);

  const outTrainJson = JSON.parse(readFileSync(path.join(rfOut, 'train', '_annotations.coco.json'), 'utf8'));
  assert.deepEqual(Object.keys(outTrainJson), ['info', 'licenses', 'customField', 'categories', 'images', 'annotations']);
  assert.equal(outTrainJson.customField, 'keep-me');
  assert.equal(outTrainJson.info.description, 'roboflow-train');

  const outValJson = JSON.parse(readFileSync(path.join(rfOut, 'valid', '_annotations.coco.json'), 'utf8'));
  assert.deepEqual(outValJson.images.map((/** @type {any} */ im) => im.id), [21]);
  assert.deepEqual(outValJson.annotations.map((/** @type {any} */ a) => a.id), [201]);
  assert.equal(outValJson.info.description, 'roboflow-val');
  assert.deepEqual(snapshotDir(rf), rfSnap);

  // 2. COCO-2017 layout: annotations/instances_val2017.json + val2017/
  const c17 = makeDir('coco-2017');
  makeRealImage(path.join(c17, 'val2017', '0001.jpg'), 'testsrc=s=64x64:d=1');
  makeRealImage(path.join(c17, 'val2017', '0002.jpg'), 'mandelbrot=s=64x64');
  mkdirSync(path.join(c17, 'annotations'), { recursive: true });
  writeFileSync(
    path.join(c17, 'annotations', 'instances_val2017.json'),
    JSON.stringify({
      categories: [{ id: 1, name: 'person' }],
      images: [
        { id: 1, file_name: '0001.jpg', width: 64, height: 64 },
        { id: 2, file_name: '0002.jpg', width: 64, height: 64 },
      ],
      annotations: [{ id: 1, image_id: 1, category_id: 1, bbox: [1, 1, 20, 20], area: 400, iscrowd: 0 }],
    }),
  );
  // Non-detection captions file in annotations/ should be ignored cleanly
  writeFileSync(path.join(c17, 'annotations', 'captions_val2017.json'), JSON.stringify({ images: [], annotations: [] }));

  assert.equal(await detectFormat(c17), 'coco');
  const c17Res = await analyze(c17, { format: 'coco' });
  assert.equal(c17Res.report.items.length, 2);
  assert.deepEqual(c17Res.report.items.map((it) => it.split), ['val', 'val']);
  assert.deepEqual(c17Res.report.items.map((it) => it.rel), ['val2017/0001.jpg', 'val2017/0002.jpg']);
});

test('FFMPEG_NOT_FOUND path skips pHash cleanly while keeping exact duplicates working', async () => {
  const ds = makeDir('no-ffmpeg');
  const emptyBin = makeDir('empty-ffmpeg-dir');
  writeFileSync(path.join(ds, 'data.yaml'), 'names: [cat]\n');
  writePngHeader(path.join(ds, 'images', 'train', 'a.png'), 64, 64, 1);
  writePngHeader(path.join(ds, 'images', 'val', 'a_copy.png'), 64, 64, 1);
  writePngHeader(path.join(ds, 'images', 'train', 'b.png'), 64, 64, 2);
  for (const rel of ['train/a.txt', 'val/a_copy.txt', 'train/b.txt']) {
    const p = path.join(ds, 'labels', rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, '0 0.5 0.5 0.4 0.4\n');
  }

  const prev = process.env.FFMPEG_DIR;
  process.env.FFMPEG_DIR = emptyBin;
  try {
    const { report } = await analyze(ds, { format: 'yolo' });
    assert.equal(report.nearChecked, false);
    assert.equal(report.nearSkipReason, 'FFMPEG_NOT_FOUND');
    assert.equal(report.duplicates.exact.length, 1);
    assert.equal(report.duplicates.near.length, 0);
    assert.equal(report.leaks.length, 1);
    assert.equal(report.counts.unreadable, 0); // missing ffmpeg must NOT mark images unreadable
    assert.equal(report.metrics.exactDupImages, 1);
  } finally {
    if (prev === undefined) delete process.env.FFMPEG_DIR;
    else process.env.FFMPEG_DIR = prev;
  }
});

test('error codes and clean copy abort cleanup', async () => {
  const empty = makeDir('empty-dir');
  await assert.rejects(analyze(empty, { format: 'labelme' }), { message: 'QUALITY_INVALID' });

  const noClasses = makeDir('yolo-no-classes');
  writePngHeader(path.join(noClasses, 'images', 'a.png'), 64, 64);
  await assert.rejects(analyze(noClasses, { format: 'yolo' }), { message: 'NO_CLASSES' });

  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(analyze(noClasses, { format: 'yolo' }, { signal: preAborted.signal }), { message: 'CANCELLED' });

  // Aborting writeCleanCopy must not leave an output directory behind
  const ds = makeDir('clean-abort');
  writeFileSync(path.join(ds, 'data.yaml'), 'names: [cat]\n');
  writePngHeader(path.join(ds, 'images', 'a.png'), 64, 64, 1);
  writePngHeader(path.join(ds, 'images', 'b.png'), 64, 64, 1);
  mkdirSync(path.join(ds, 'labels'), { recursive: true });
  writeFileSync(path.join(ds, 'labels', 'a.txt'), '0 0.5 0.5 0.4 0.4\n');
  writeFileSync(path.join(ds, 'labels', 'b.txt'), '0 0.5 0.5 0.4 0.4\n');
  const prev = process.env.FFMPEG_DIR;
  process.env.FFMPEG_DIR = makeDir('empty-bin-abort');
  let res;
  try {
    res = await analyze(ds, { format: 'yolo' });
  } finally {
    if (prev === undefined) delete process.env.FFMPEG_DIR;
    else process.env.FFMPEG_DIR = prev;
  }

  const ac = new AbortController();
  await assert.rejects(
    writeCleanCopy(
      res.state,
      { exact: true },
      {
        signal: ac.signal,
        onProgress: (_phase, done) => {
          if (done >= 1) ac.abort();
        },
      },
    ),
    { message: 'CANCELLED' },
  );
  assert.equal(existsSync(`${ds}_clean`), false, 'cancelled writeCleanCopy must delete output folder');
});
