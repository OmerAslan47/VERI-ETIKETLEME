import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readMesh, writeMeshLabels } from './mesh.js';
import { PC3D_EXPORT_FORMATS, cuboidToKitti, exportPc3d, parseKittiCalib } from './pc3d-export.js';
import { DEFAULT_CLASSES_TEMPLATE, writePc3dLabels } from './pc3d.js';
import { readPointCloud } from './pointcloud.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'pc3d-export-test-'));
test.after(() => rmSync(root, { recursive: true, force: true }));

/** Minimal valid PNG header (24 bytes needed by imageSize). @param {number} width @param {number} height */
function makePngHeader(width, height) {
  const b = Buffer.alloc(24);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(0x0d0a1a0a, 4);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

const KITTI_000000_CALIB = [
  'P0: 7.070493000000e+02 0.000000000000e+00 6.040814000000e+02 0.000000000000e+00 0.000000000000e+00 7.070493000000e+02 1.805066000000e+02 0.000000000000e+00 0.000000000000e+00 0.000000000000e+00 1.000000000000e+00 0.000000000000e+00',
  'P2: 7.070493000000e+02 0.000000000000e+00 6.040814000000e+02 4.575831000000e+01 0.000000000000e+00 7.070493000000e+02 1.805066000000e+02 -3.454157000000e-01 0.000000000000e+00 0.000000000000e+00 1.000000000000e+00 4.981016000000e-03',
  'R0_rect: 9.999239000000e-01 9.837760000000e-03 -7.445048800000e-03 -9.869795000000e-03 9.999421000000e-01 -4.278459000000e-03 7.402527000000e-03 4.351614000000e-03 9.999631000000e-01',
  'Tr_velo_to_cam: 7.533745000000e-03 -9.999714000000e-01 -6.166020000000e-04 -4.069766000000e-03 1.480249000000e-02 7.280733000000e-04 -9.998902000000e-01 -7.631618000000e-02 9.998621000000e-01 7.523790000000e-03 1.480755000000e-02 -2.717806000000e-01',
].join('\n') + '\n';

test('exportPc3d: all 9 formats, pending exclusion, duplicate base names, unique folder -2, KITTI noCalib skip', async () => {
  const srcDir = path.join(root, 'src');
  const outParent = path.join(root, 'out');
  mkdirSync(path.join(srcDir, 'calib'), { recursive: true });
  mkdirSync(path.join(srcDir, 'image_2'), { recursive: true });
  mkdirSync(outParent, { recursive: true });

  // Cloud 1: PCD with NaN row, intensity, RGB, calib + image_2
  const cloud1 = path.join(srcDir, '000000.pcd');
  const rgb0 = (200 << 16) | (100 << 8) | 50;
  const rgb1 = (10 << 16) | (20 << 8) | 30;
  writeFileSync(
    cloud1,
    [
      'VERSION 0.7',
      'FIELDS x y z intensity rgb',
      'SIZE 4 4 4 4 4',
      'TYPE F F F F U',
      'WIDTH 4',
      'HEIGHT 1',
      'DATA ascii',
      `10.0 -2.0 -0.5 0.4 ${rgb0}`,
      `nan 0.0 0.0 0.1 0`,
      `12.5 1.5 0.2 0.8 ${rgb1}`,
      `15.0 0.0 1.0 0.9 ${rgb0}`,
    ].join('\n') + '\n',
  );
  writeFileSync(path.join(srcDir, 'calib', '000000.txt'), KITTI_000000_CALIB);
  writeFileSync(path.join(srcDir, 'image_2', '000000.png'), makePngHeader(1242, 375));

  const labels1 = new Uint32Array([(1 << 16) | 1, (2 << 16) | 4, 6, 0]);
  await writePc3dLabels(
    cloud1,
    {
      cuboids: [
        { id: 1, label: 'car', center: [12.0, -1.5, -0.9], size: [4.2, 1.8, 1.5], yaw: 0.35, review: 'accepted' },
        { id: 2, label: 'delivery van', center: [20.0, 3.0, -0.5], size: [5.0, 2.0, 2.2], yaw: -1.1 },
        { id: 3, label: 'car', center: [8.0, 0.0, -1.0], size: [4.0, 1.8, 1.5], yaw: 0, review: 'pending' },
      ],
      instances: [{ id: 1, classId: 1 }, { id: 2, classId: 4 }],
      labels: labels1,
      rows: 4,
    },
    null,
  );

  // Cloud 2: same base name (case-insensitive collision -> 000000_2) and NO calib
  const cloud2 = path.join(srcDir, '000000.bin');
  const binBuf = Buffer.alloc(2 * 16);
  binBuf.writeFloatLE(5.0, 0); binBuf.writeFloatLE(1.0, 4); binBuf.writeFloatLE(0.0, 8); binBuf.writeFloatLE(0.5, 12);
  binBuf.writeFloatLE(6.0, 16); binBuf.writeFloatLE(2.0, 20); binBuf.writeFloatLE(1.0, 24); binBuf.writeFloatLE(0.7, 28);
  writeFileSync(cloud2, binBuf);

  // Cloud 3: no calib, distinct base
  const cloud3 = path.join(srcDir, 'nocalib.bin');
  writeFileSync(cloud3, binBuf);

  // Mesh 1: quad + degenerate 2-vertex face + triangle
  const mesh1 = path.join(srcDir, 'building.ply');
  writeFileSync(
    mesh1,
    [
      'ply',
      'format ascii 1.0',
      'element vertex 5',
      'property float x',
      'property float y',
      'property float z',
      'element face 3',
      'property list uchar int vertex_indices',
      'end_header',
      '0 0 0',
      '4 0 0',
      '4 4 0',
      '0 4 0',
      '2 2 3',
      '4 0 1 2 3',
      '2 0 1',
      '3 0 1 4',
    ].join('\n') + '\n',
  );
  await writeMeshLabels(
    mesh1,
    {
      instances: [{ id: 5, classId: 8 }],
      labels: new Uint32Array([(5 << 16) | 8, 1, 0]),
      faceCount: 3,
      vertices: 5,
    },
    null,
  );

  const classes = DEFAULT_CLASSES_TEMPLATE.map((c) => ({ ...c }));
  const res = await exportPc3d(
    [
      { file: cloud1, kind: 'cloud' },
      { file: cloud2, kind: 'cloud' },
      { file: cloud3, kind: 'cloud' },
      { file: mesh1, kind: 'mesh' },
    ],
    outParent,
    { formats: PC3D_EXPORT_FORMATS, classes },
  );

  assert.equal(path.basename(res.outDir), 'pc3d-labels');
  assert.equal(res.written.openpcdet, 3);
  assert.equal(res.written.kitti, 2); // cloud1 and cloud2 share srcBase '000000' which has calib; cloud3 has no calib
  assert.equal(res.skipped.noCalib, 1);
  assert.equal(res.skipped.pendingCuboids, 1);
  assert.equal(res.skipped.nonFiniteRows, 1);
  assert.equal(res.skipped.degenerateFaces, 1);
  assert.equal(res.written.nuscenes, 3);
  assert.equal(res.written.semantickitti, 3);
  assert.equal(res.written.pointcept, 3);
  assert.equal(res.written['ply-labels'], 3);
  assert.equal(res.written['mesh-ply'], 1);
  assert.equal(res.written['mesh-obj'], 1);
  assert.equal(res.written['mesh-npy'], 1);

  // Check OpenPCDet labels (pending cuboid excluded, spaces -> _)
  const opcdLines = readFileSync(path.join(res.outDir, 'openpcdet', 'labels', '000000.txt'), 'utf8').trim().split('\n');
  assert.equal(opcdLines.length, 2);
  assert.ok(opcdLines[0].endsWith(' car'));
  assert.ok(opcdLines[1].endsWith(' delivery_van'));
  const imgSets = readFileSync(path.join(res.outDir, 'openpcdet', 'ImageSets', 'all.txt'), 'utf8').trim().split('\n');
  assert.deepEqual(imgSets, ['000000', '000000_2', 'nocalib']);
  const opcdPts = await readPointCloud(path.join(res.outDir, 'openpcdet', 'points', '000000.npy'));
  assert.equal(opcdPts.count, 3); // finite rows only

  // Check KITTI label_2 (2 accepted boxes, 15 tokens each, clipped to 1242x375)
  const kittiLines = readFileSync(path.join(res.outDir, 'kitti', 'label_2', '000000.txt'), 'utf8').trim().split('\n');
  assert.equal(kittiLines.length, 2);
  const kTok = kittiLines[0].split(' ');
  assert.equal(kTok.length, 15);
  assert.equal(kTok[0], 'car');
  assert.equal(kTok[1], '0.00');
  assert.equal(kTok[2], '0');
  assert.ok(Number(kTok[4]) >= 0 && Number(kTok[6]) <= 1242);
  assert.ok(Number(kTok[5]) >= 0 && Number(kTok[7]) <= 375);

  // Check nuScenes
  const nsAnn = JSON.parse(readFileSync(path.join(res.outDir, 'nuscenes', 'sample_annotation.json'), 'utf8'));
  assert.equal(nsAnn.length, 2);
  assert.equal(nsAnn[0].token, '000000_1');
  assert.deepEqual(nsAnn[0].size, [1.8, 4.2, 1.5]); // [dy, dx, dz]
  assert.equal(nsAnn[0].frame, 'sensor');

  // Check SemanticKITTI keeps all 4 rows including non-finite row 1
  const skBuf = readFileSync(path.join(res.outDir, 'semantickitti', 'sequences', '00', 'labels', '000000.label'));
  assert.equal(skBuf.length, 16);
  assert.equal(skBuf.readUInt32LE(4), (2 << 16) | 4);
  assert.equal(readFileSync(path.join(res.outDir, 'semantickitti', 'sequences', '00', 'velodyne', '000000.bin')).length, 64);

  // Check Pointcept files exist
  assert.equal(existsSync(path.join(res.outDir, 'pointcept', '000000', 'coord.npy')), true);
  assert.equal(existsSync(path.join(res.outDir, 'pointcept', '000000', 'strength.npy')), true);
  assert.equal(existsSync(path.join(res.outDir, 'pointcept', '000000', 'color.npy')), true);
  assert.equal(existsSync(path.join(res.outDir, 'pointcept', 'classes.json')), true);

  // Check PLY labels round-trip through readPointCloud
  const labeledCloud = await readPointCloud(path.join(res.outDir, 'ply-labels', '000000.ply'), { keepNonFinite: true });
  assert.equal(labeledCloud.count, 4);
  assert.deepEqual(labeledCloud.fields.map((f) => f.name), ['x', 'y', 'z', 'red', 'green', 'blue', 'label', 'instance']);

  // Check mesh-ply round-trip through readMesh (preserves quad!)
  const outMesh = await readMesh(path.join(res.outDir, 'mesh-ply', 'building.ply'));
  assert.equal(outMesh.faceCount, 3);
  assert.equal(outMesh.vertexCount, 5);
  assert.deepEqual(Array.from(outMesh.faceStart), [0, 4, 6, 9]);

  // Check mesh-obj + mtl
  const objText = readFileSync(path.join(res.outDir, 'mesh-obj', 'building.obj'), 'utf8');
  assert.match(objText, /mtllib building\.mtl/);
  assert.match(objText, /g building\nusemtl building\nf 1 2 3 4\n/);
  assert.match(objText, /g unlabeled\nusemtl unlabeled\nf 1 2 5\n/);
  const mtlText = readFileSync(path.join(res.outDir, 'mesh-obj', 'building.mtl'), 'utf8');
  assert.match(mtlText, /newmtl unlabeled/);
  assert.match(mtlText, /newmtl building/);

  // Second export creates pc3d-labels-2
  const res2 = await exportPc3d([{ file: mesh1, kind: 'mesh' }], outParent, { formats: ['mesh-npy'], classes });
  assert.equal(path.basename(res2.outDir), 'pc3d-labels-2');
});

test('parseKittiCalib and cuboidToKitti exact axis-aligned round-trip', () => {
  const calib = parseKittiCalib(KITTI_000000_CALIB);
  assert.ok(calib);
  const k = cuboidToKitti(
    { id: 1, label: 'car', center: [15.0, -2.0, -0.8], size: [4.4, 1.85, 1.6], yaw: 0.0 },
    calib,
    { width: 1242, height: 375 },
  );
  assert.deepEqual(k.dims, [1.6, 1.85, 4.4]); // [h, w, l]
  assert.ok(Math.abs(k.ry - -Math.PI / 2) < 0.01);
  assert.ok(k.loc[2] > 14 && k.loc[2] < 16);
});

test('ply-labels and mesh-ply switch to double precision when |coordinate| > 1e5', async () => {
  const dir = path.join(root, 'big-coords');
  const outParent = path.join(root, 'big-out');
  mkdirSync(dir, { recursive: true });
  mkdirSync(outParent, { recursive: true });

  const cloudFile = path.join(dir, 'utm.pcd');
  writeFileSync(
    cloudFile,
    'VERSION 0.7\nFIELDS x y z\nSIZE 8 8 8\nTYPE F F F\nWIDTH 2\nHEIGHT 1\nDATA ascii\n500000.25 4000000.5 10.0\n500002.75 4000003.5 12.0\n',
  );
  const meshFile = path.join(dir, 'utm_mesh.obj');
  writeFileSync(
    meshFile,
    'v 500000.25 4000000.5 10.0\nv 500002.25 4000000.5 10.0\nv 500000.25 4000002.5 10.0\nf 1 2 3\n',
  );

  const res = await exportPc3d(
    [{ file: cloudFile, kind: 'cloud' }, { file: meshFile, kind: 'mesh' }],
    outParent,
    { formats: ['ply-labels', 'mesh-ply'], classes: DEFAULT_CLASSES_TEMPLATE },
  );
  const cloudPlyHead = readFileSync(path.join(res.outDir, 'ply-labels', 'utm.ply'), 'latin1').slice(0, 200);
  const meshPlyHead = readFileSync(path.join(res.outDir, 'mesh-ply', 'utm_mesh.ply'), 'latin1').slice(0, 200);
  assert.match(cloudPlyHead, /property double x/);
  assert.match(meshPlyHead, /property double x/);
});
