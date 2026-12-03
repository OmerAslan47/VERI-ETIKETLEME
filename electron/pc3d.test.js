import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_CLASSES_TEMPLATE,
  checkClasses,
  checkPc3dEdit,
  createClassesTemplate,
  listPc3dFolder,
  normalizeYaw,
  packCloud,
  pc3dJsonPath,
  pc3dLabelPath,
  readClasses,
  readPc3dLabels,
  writeClasses,
  writePc3dLabels,
} from './pc3d.js';
import { readPointCloud } from './pointcloud.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'pc3d-test-'));
test.after(() => rmSync(root, { recursive: true, force: true }));

/** @param {string} name */
const makeDir = (name) => {
  const d = path.join(root, name);
  mkdirSync(d, { recursive: true });
  return d;
};

test('listPc3dFolder: cloud vs mesh extensions, top-level only, natural sort, sidecar skip & labeled flag', async () => {
  const dir = makeDir('list');
  mkdirSync(path.join(dir, 'sub'));
  writeFileSync(path.join(dir, 'sub', 'nested.bin'), Buffer.alloc(16));
  writeFileSync(path.join(dir, 'frame10.bin'), Buffer.alloc(32));
  writeFileSync(path.join(dir, 'frame2.bin'), Buffer.alloc(16));
  writeFileSync(path.join(dir, 'frame2.bin.pc3d.json'), '{}');
  writeFileSync(path.join(dir, 'frame2.bin.label'), Buffer.alloc(4));
  writeFileSync(path.join(dir, 'scan.pcd'), 'dummy');
  writeFileSync(path.join(dir, 'scan.npy'), 'dummy');
  writeFileSync(path.join(dir, 'mesh.ply'), 'dummy');
  writeFileSync(path.join(dir, 'mesh.ply.mesh.json'), '{}');
  writeFileSync(path.join(dir, 'mesh.ply.facelabel'), Buffer.alloc(4));
  writeFileSync(path.join(dir, 'part2.obj'), 'v 0 0 0\n');
  writeFileSync(path.join(dir, 'part10.stl'), 'solid x\nendsolid x\n');
  writeFileSync(path.join(dir, 'pc3d-classes.json'), '{}');
  writeFileSync(path.join(dir, 'notes.txt'), 'hi');

  const clouds = await listPc3dFolder(dir, 'cloud');
  assert.equal(clouds.truncated, false);
  assert.deepEqual(
    clouds.files.map((f) => [f.name, f.labeled]),
    [
      ['frame2.bin', true],
      ['frame10.bin', false],
      ['mesh.ply', false],
      ['scan.npy', false],
      ['scan.pcd', false],
    ],
  );
  assert.equal(clouds.files[0].size, 16);
  assert.equal(clouds.files[1].size, 32);

  const meshes = await listPc3dFolder(dir, 'mesh');
  assert.deepEqual(
    meshes.files.map((f) => [f.name, f.labeled]),
    [
      ['mesh.ply', true],
      ['part2.obj', false],
      ['part10.stl', false],
    ],
  );

  await assert.rejects(listPc3dFolder(dir, /** @type {any} */ ('other')), { message: 'PC3D_BAD_REQUEST' });
  await assert.rejects(listPc3dFolder(path.join(dir, 'missing-dir'), 'cloud'), { message: 'PC3D_FOLDER_UNREADABLE' });
});

test('pc3d-classes.json: missing, createClassesTemplate, CLASSES_EXISTS, checkClasses, writeClasses, >1MB', async () => {
  const dir = makeDir('classes');
  assert.equal(await readClasses(dir), null);

  const tpl = await createClassesTemplate(dir);
  assert.equal(tpl.length, 12);
  assert.deepEqual(
    tpl.map((c) => c.name),
    ['car', 'truck', 'bus', 'pedestrian', 'cyclist', 'road', 'sidewalk', 'building', 'vegetation', 'pole', 'ground', 'other'],
  );
  assert.deepEqual(tpl.map((c) => c.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(new Set(tpl.map((c) => c.color)).size, 12);
  await assert.rejects(createClassesTemplate(dir), { message: 'CLASSES_EXISTS' });

  const back = await readClasses(dir);
  assert.deepEqual(back, DEFAULT_CLASSES_TEMPLATE);

  // Update via writeClasses (trimming and lowercasing hex)
  const written = await writeClasses(dir, [
    { id: 1, name: '  Car  ', color: '#AA11BB' },
    { id: 255, name: 'Misc', color: '#00ff00' },
  ]);
  assert.deepEqual(written, [
    { id: 1, name: 'Car', color: '#aa11bb' },
    { id: 255, name: 'Misc', color: '#00ff00' },
  ]);
  assert.deepEqual(await readClasses(dir), written);

  // Validation failures
  assert.throws(() => checkClasses([]), { message: 'CLASSES_INVALID' });
  assert.throws(() => checkClasses([{ id: 0, name: 'a', color: '#112233' }]), { message: 'CLASSES_INVALID' });
  assert.throws(() => checkClasses([{ id: 256, name: 'a', color: '#112233' }]), { message: 'CLASSES_INVALID' });
  assert.throws(() => checkClasses([{ id: 1.5, name: 'a', color: '#112233' }]), { message: 'CLASSES_INVALID' });
  assert.throws(
    () => checkClasses([{ id: 1, name: 'a', color: '#112233' }, { id: 1, name: 'b', color: '#445566' }]),
    { message: 'CLASSES_INVALID' },
  );
  assert.throws(
    () => checkClasses([{ id: 1, name: 'a', color: '#112233' }, { id: 2, name: ' a ', color: '#445566' }]),
    { message: 'CLASSES_INVALID' },
  );
  assert.throws(() => checkClasses([{ id: 1, name: 'x'.repeat(65), color: '#112233' }]), { message: 'CLASSES_INVALID' });
  assert.throws(() => checkClasses([{ id: 1, name: '   ', color: '#112233' }]), { message: 'CLASSES_INVALID' });
  assert.throws(() => checkClasses([{ id: 1, name: 'a', color: '#12345' }]), { message: 'CLASSES_INVALID' });
  assert.throws(() => checkClasses([{ id: 1, name: 'a', color: 'red' }]), { message: 'CLASSES_INVALID' });

  // Foreign JSON and > 1 MB rejected
  const badDir = makeDir('classes-bad');
  writeFileSync(path.join(badDir, 'pc3d-classes.json'), JSON.stringify({ format: 'other', version: 1, classes: [] }));
  await assert.rejects(readClasses(badDir), { message: 'CLASSES_INVALID' });

  writeFileSync(path.join(badDir, 'pc3d-classes.json'), ' '.repeat(1024 * 1024 + 10));
  await assert.rejects(readClasses(badDir), { message: 'CLASSES_INVALID' });
});

test('createClassesTemplate: atomic link never overwrites existing file and cleans temp files', async () => {
  const dir = makeDir('classes-no-overwrite');
  const target = path.join(dir, 'pc3d-classes.json');
  const sentinel = JSON.stringify({
    format: 'veri-etiketleme-pc3d-classes',
    version: 1,
    classes: [{ id: 9, name: 'custom', color: '#123456' }],
  });
  writeFileSync(target, sentinel, 'utf8');

  await assert.rejects(createClassesTemplate(dir), { message: 'CLASSES_EXISTS' });
  assert.equal(readFileSync(target, 'utf8'), sentinel);
  const leftover = (await import('node:fs')).readdirSync(dir).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftover, []);

  // Concurrent creation on an empty directory: one wins, one gets CLASSES_EXISTS, file is complete valid JSON
  const raceDir = makeDir('classes-race');
  const results = await Promise.allSettled([createClassesTemplate(raceDir), createClassesTemplate(raceDir)]);
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(/** @type {Error} */ (rejected[0].reason).message, 'CLASSES_EXISTS');
  assert.deepEqual(await readClasses(raceDir), DEFAULT_CLASSES_TEMPLATE);
  const raceLeftover = (await import('node:fs')).readdirSync(raceDir).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(raceLeftover, []);
});

test('packCloud: float64 origin subtraction, non-finite hidden mask, intensity and RGB', async () => {
  const dir = makeDir('pack');
  const pcd = path.join(dir, 'scene.pcd');
  // Large coordinates to test float64 origin preservation + NaN row + rgb + intensity
  const u32 = new Uint32Array([0x00102030, 0x00405060, 0x00708090]);
  writeFileSync(
    pcd,
    [
      'VERSION 0.7',
      'FIELDS x y z intensity rgb',
      'SIZE 8 8 8 4 4',
      'TYPE F F F F U',
      'WIDTH 3',
      'HEIGHT 1',
      'DATA ascii',
      `500000.0 4000000.0 10.0 0.25 ${u32[0]}`,
      `nan 4000001.0 11.0 0.5 ${u32[1]}`,
      `500004.0 4000006.0 14.0 0.75 ${u32[2]}`,
    ].join('\n') + '\n',
  );

  const cloud = await readPointCloud(pcd, { keepNonFinite: true });
  const packed = packCloud(cloud, cloud.count);
  assert.equal(packed.rows, 3);
  assert.deepEqual(packed.origin, [500002, 4000003, 12]);
  assert.deepEqual(packed.bounds, { min: [-2, -3, -2], max: [2, 3, 2] });
  assert.deepEqual(Array.from(packed.positions), [-2, -3, -2, 0, 0, 0, 2, 3, 2]);
  assert.ok(packed.hidden instanceof Uint8Array);
  assert.deepEqual(Array.from(packed.hidden), [0, 1, 0]);
  assert.ok(packed.intensity instanceof Float32Array);
  assert.deepEqual(Array.from(packed.intensity), [0.25, 0.5, 0.75]);
  assert.ok(packed.rgb instanceof Uint8Array);
  assert.deepEqual(Array.from(packed.rgb), [0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0x90]);
  assert.deepEqual(packed.fields, ['x', 'y', 'z', 'intensity', 'red', 'green', 'blue']);

  // Cloud without non-finite rows yields hidden === null
  const pcdClean = path.join(dir, 'clean.pcd');
  writeFileSync(
    pcdClean,
    ['VERSION 0.7', 'FIELDS x y z', 'SIZE 4 4 4', 'TYPE F F F', 'WIDTH 2', 'HEIGHT 1', 'DATA ascii', '0 0 0', '2 4 6'].join('\n') + '\n',
  );
  const cleanCloud = await readPointCloud(pcdClean, { keepNonFinite: true });
  const cleanPacked = packCloud(cleanCloud, cleanCloud.count);
  assert.equal(cleanPacked.hidden, null);
  assert.equal(cleanPacked.intensity, null);
  assert.equal(cleanPacked.rgb, null);
  assert.deepEqual(cleanPacked.origin, [1, 2, 3]);
});

test('normalizeYaw maps angles strictly to (-PI, PI]', () => {
  assert.equal(normalizeYaw(0), 0);
  assert.equal(normalizeYaw(-0), 0);
  assert.ok(Math.abs(normalizeYaw(Math.PI) - Math.PI) < 1e-12);
  assert.ok(Math.abs(normalizeYaw(-Math.PI) - Math.PI) < 1e-12);
  assert.ok(Math.abs(normalizeYaw(3 * Math.PI) - Math.PI) < 1e-12);
  assert.ok(Math.abs(normalizeYaw(2 * Math.PI)) < 1e-12);
  assert.ok(Math.abs(normalizeYaw(-Math.PI * 1.5) - Math.PI * 0.5) < 1e-12);
});

test('sidecar round-trip, unknown fields, unchanged skip, empty creation vs emptying, conflict & invalid', async () => {
  const dir = makeDir('sidecar');
  const file = path.join(dir, '000001.bin');
  writeFileSync(file, Buffer.alloc(5 * 16));

  // Missing sidecar
  const empty = await readPc3dLabels(file, 5);
  assert.equal(empty.stamp, null);
  assert.deepEqual(empty.cuboids, []);
  assert.equal(empty.labels, null);

  // Writing completely empty edit creates nothing
  const noOp = await writePc3dLabels(file, { cuboids: [], instances: [], labels: new Uint32Array(5), rows: 5 }, null);
  assert.equal(noOp.stamp, null);
  assert.equal(existsSync(pc3dJsonPath(file)), false);
  assert.equal(existsSync(pc3dLabelPath(file)), false);

  // Write cuboids + segmentation labels + unknown cuboid field
  const labels = new Uint32Array([0, (1 << 16) | 1, (1 << 16) | 1, 6, 0]);
  const w1 = await writePc3dLabels(
    file,
    {
      cuboids: [
        {
          id: 1,
          label: 'car',
          center: [12.31, -3.2, -0.85],
          size: [4.4, 1.85, 1.6],
          yaw: 3 * Math.PI, // normalizes to PI
          score: 0.92,
          source: 'auto',
          review: 'pending',
          customTag: 'keep-me',
        },
      ],
      instances: [{ id: 1, classId: 1 }],
      labels,
      rows: 5,
    },
    null,
  );
  assert.ok(w1.stamp);
  assert.equal(existsSync(pc3dJsonPath(file)), true);
  assert.equal(existsSync(pc3dLabelPath(file)), true);
  assert.equal(statSync(pc3dLabelPath(file)).size, 20);

  // Inject top-level unknown field and extra cuboid field on disk, then re-read and re-save
  const raw = JSON.parse(readFileSync(pc3dJsonPath(file), 'utf8'));
  raw.vendorMeta = { tool: 'external' };
  raw.cuboids[0].diskOnlyField = 42;
  writeFileSync(pc3dJsonPath(file), `${JSON.stringify(raw, null, 2)}\n`);

  // Stale baseStamp -> LABEL_CONFLICT
  await assert.rejects(
    writePc3dLabels(file, { cuboids: [], instances: [], labels: null, rows: 5 }, w1.stamp),
    { message: 'LABEL_CONFLICT' },
  );

  const r1 = await readPc3dLabels(file, 5);
  assert.equal(r1.cuboids.length, 1);
  assert.ok(Math.abs(r1.cuboids[0].yaw - Math.PI) < 1e-12);
  assert.equal(r1.cuboids[0].customTag, 'keep-me');
  assert.equal(r1.cuboids[0].diskOnlyField, 42);
  assert.deepEqual(r1.extra, { vendorMeta: { tool: 'external' } });
  assert.deepEqual(Array.from(/** @type {Uint32Array} */ (r1.labels)), Array.from(labels));

  // Re-save with unchanged payload should NOT rewrite file (backdate mtime by 10s so a rewrite is guaranteed detectable)
  const past = new Date(Date.now() - 10_000);
  utimesSync(pc3dJsonPath(file), past, past);
  const rBackdated = await readPc3dLabels(file, 5);
  const mtimeBefore = statSync(pc3dJsonPath(file)).mtimeMs;
  const wSame = await writePc3dLabels(
    file,
    { cuboids: rBackdated.cuboids, instances: rBackdated.instances, labels: null, rows: 5 },
    rBackdated.stamp,
  );
  assert.equal(wSame.stamp, rBackdated.stamp);
  assert.equal(statSync(pc3dJsonPath(file)).mtimeMs, mtimeBefore);

  // Emptying an existing sidecar keeps the file (emptied, not deleted) and preserves extra top-level field
  const wEmpty = await writePc3dLabels(
    file,
    { cuboids: [], instances: [], labels: new Uint32Array(5), rows: 5 },
    wSame.stamp,
  );
  assert.ok(wEmpty.stamp);
  assert.equal(existsSync(pc3dJsonPath(file)), true);
  const rEmpty = await readPc3dLabels(file, 5);
  assert.deepEqual(rEmpty.cuboids, []);
  assert.deepEqual(rEmpty.instances, []);
  assert.deepEqual(Array.from(/** @type {Uint32Array} */ (rEmpty.labels)), [0, 0, 0, 0, 0]);
  assert.deepEqual(rEmpty.extra, { vendorMeta: { tool: 'external' } });

  // Points mismatch -> LABEL_INVALID
  await assert.rejects(readPc3dLabels(file, 6), { message: 'LABEL_INVALID' });

  // Truncated .label -> LABEL_INVALID
  writeFileSync(pc3dLabelPath(file), Buffer.alloc(12));
  await assert.rejects(readPc3dLabels(file, 5), { message: 'LABEL_INVALID' });

  // Foreign JSON -> LABEL_INVALID
  const foreign = path.join(dir, 'foreign.bin');
  writeFileSync(pc3dJsonPath(foreign), JSON.stringify({ format: 'not-ours', version: 1 }));
  await assert.rejects(readPc3dLabels(foreign, 5), { message: 'LABEL_INVALID' });

  // checkPc3dEdit validations
  assert.throws(
    () => checkPc3dEdit({ cuboids: [{ id: 0, label: 'a', center: [0, 0, 0], size: [1, 1, 1], yaw: 0 }], instances: [], labels: null }, 5),
    { message: 'PC3D_BAD_REQUEST' },
  );
  assert.throws(
    () => checkPc3dEdit({ cuboids: [{ id: 1, label: 'a', center: [0, 0, 0], size: [1001, 1, 1], yaw: 0 }], instances: [], labels: null }, 5),
    { message: 'PC3D_BAD_REQUEST' },
  );
  assert.throws(
    () => checkPc3dEdit({ cuboids: [], instances: [], labels: new Uint32Array([256, 0, 0, 0, 0]) }, 5),
    { message: 'PC3D_BAD_REQUEST' },
  );
  assert.throws(
    () => checkPc3dEdit({ cuboids: [], instances: [], labels: new Uint32Array(4) }, 5),
    { message: 'PC3D_BAD_REQUEST' },
  );
});
