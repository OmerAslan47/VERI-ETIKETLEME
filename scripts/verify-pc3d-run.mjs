// Helper invoked by scripts/verify-pc3d.py: builds cloud & mesh fixtures, writes sidecars via
// electron/pc3d.js and electron/mesh.js, runs all 9 exports via electron/pc3d-export.js, and prints
// a JSON manifest of expected values to stdout.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { writeMeshLabels } from '../electron/mesh.js';
import { PC3D_EXPORT_FORMATS, exportPc3d } from '../electron/pc3d-export.js';
import { createClassesTemplate, writePc3dLabels } from '../electron/pc3d.js';

const workDir = process.argv[2];
if (!workDir) {
  console.error('Usage: node scripts/verify-pc3d-run.mjs <workDir>');
  process.exit(2);
}

const srcDir = path.join(workDir, 'src');
const outParent = path.join(workDir, 'out');
mkdirSync(path.join(srcDir, 'calib'), { recursive: true });
mkdirSync(path.join(srcDir, 'image_2'), { recursive: true });
mkdirSync(outParent, { recursive: true });

// Real KITTI 000000 calibration matrices
const KITTI_000000_CALIB = [
  'P0: 7.070493000000e+02 0.000000000000e+00 6.040814000000e+02 0.000000000000e+00 0.000000000000e+00 7.070493000000e+02 1.805066000000e+02 0.000000000000e+00 0.000000000000e+00 0.000000000000e+00 1.000000000000e+00 0.000000000000e+00',
  'P1: 7.070493000000e+02 0.000000000000e+00 6.040814000000e+02 -3.797842000000e+02 0.000000000000e+00 7.070493000000e+02 1.805066000000e+02 0.000000000000e+00 0.000000000000e+00 0.000000000000e+00 1.000000000000e+00 0.000000000000e+00',
  'P2: 7.070493000000e+02 0.000000000000e+00 6.040814000000e+02 4.575831000000e+01 0.000000000000e+00 7.070493000000e+02 1.805066000000e+02 -3.454157000000e-01 0.000000000000e+00 0.000000000000e+00 1.000000000000e+00 4.981016000000e-03',
  'P3: 7.070493000000e+02 0.000000000000e+00 6.040814000000e+02 -3.341081000000e+02 0.000000000000e+00 7.070493000000e+02 1.805066000000e+02 2.330660000000e+00 0.000000000000e+00 0.000000000000e+00 1.000000000000e+00 3.201153000000e-03',
  'R0_rect: 9.999239000000e-01 9.837760000000e-03 -7.445048800000e-03 -9.869795000000e-03 9.999421000000e-01 -4.278459000000e-03 7.402527000000e-03 4.351614000000e-03 9.999631000000e-01',
  'Tr_velo_to_cam: 7.533745000000e-03 -9.999714000000e-01 -6.166020000000e-04 -4.069766000000e-03 1.480249000000e-02 7.280733000000e-04 -9.998902000000e-01 -7.631618000000e-02 9.998621000000e-01 7.523790000000e-03 1.480755000000e-02 -2.717806000000e-01',
  'Tr_imu_to_velo: 9.999976000000e-01 7.553071000000e-04 -2.035826000000e-03 -8.086759000000e-01 -7.854027000000e-04 9.998898000000e-01 -1.482298000000e-02 3.195559000000e-01 2.024406000000e-03 1.482454000000e-02 9.998881000000e-01 -7.997231000000e-01',
].join('\n') + '\n';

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

const classes = await createClassesTemplate(srcDir);

// 1. Cloud 000000.pcd: 6 rows (row 1 and row 4 are NaN/Inf), intensity + uint8 RGB
const cloudPoints = [
  { x: 10.5, y: -1.5, z: -0.8, intensity: 0.25, rgb: [210, 40, 60] },
  { x: null, y: 0.0, z: 0.0, intensity: 0.1, rgb: [0, 0, 0] }, // NaN row
  { x: 14.2, y: 2.3, z: -0.4, intensity: 0.65, rgb: [50, 180, 90] },
  { x: 18.0, y: -3.0, z: 0.1, intensity: 0.9, rgb: [30, 80, 220] },
  { x: 20.0, y: 'inf', z: 0.0, intensity: 0.5, rgb: [1, 2, 3] }, // Inf row
  { x: 25.0, y: 0.5, z: -1.2, intensity: 0.4, rgb: [255, 200, 10] },
];

const cloud1File = path.join(srcDir, '000000.pcd');
writeFileSync(
  cloud1File,
  [
    'VERSION 0.7',
    'FIELDS x y z intensity rgb',
    'SIZE 4 4 4 4 4',
    'TYPE F F F F U',
    `WIDTH ${cloudPoints.length}`,
    'HEIGHT 1',
    'DATA ascii',
    ...cloudPoints.map((p) => {
      const xs = p.x === null ? 'nan' : String(p.x);
      const ys = String(p.y);
      const rgbU = ((p.rgb[0] << 16) | (p.rgb[1] << 8) | p.rgb[2]) >>> 0;
      return `${xs} ${ys} ${p.z} ${p.intensity} ${rgbU}`;
    }),
  ].join('\n') + '\n',
);
writeFileSync(path.join(srcDir, 'calib', '000000.txt'), KITTI_000000_CALIB);
writeFileSync(path.join(srcDir, 'image_2', '000000.png'), makePngHeader(1242, 375));

const cloud1Cuboids = [
  { id: 1, label: 'car', center: [14.5, -1.8, -0.75], size: [4.4, 1.85, 1.55], yaw: 0.42 },
  { id: 2, label: 'pedestrian', center: [11.0, 2.4, -0.6], size: [0.8, 0.7, 1.75], yaw: -1.85 },
  { id: 3, label: 'delivery truck', center: [24.0, -3.5, 0.2], size: [6.8, 2.5, 2.9], yaw: 2.3 },
  { id: 4, label: 'car', center: [9.0, 0.0, -0.9], size: [4.0, 1.8, 1.5], yaw: 0.1, review: 'pending' },
];
const cloud1Labels = [
  (1 << 16) | 1, // car inst 1
  (2 << 16) | 4, // pedestrian inst 2 (on NaN row!)
  (3 << 16) | 2, // truck inst 3
  6,             // road (no inst)
  11,            // ground (on Inf row!)
  0,             // unlabeled
];
await writePc3dLabels(
  cloud1File,
  {
    cuboids: cloud1Cuboids,
    instances: [{ id: 1, classId: 1 }, { id: 2, classId: 4 }, { id: 3, classId: 2 }],
    labels: new Uint32Array(cloud1Labels),
    rows: cloudPoints.length,
  },
  null,
);

// 2. Second cloud without calib (tests skipped.noCalib)
const cloud2File = path.join(srcDir, '000001_nocalib.bin');
const binBuf = Buffer.alloc(2 * 16);
binBuf.writeFloatLE(8.0, 0); binBuf.writeFloatLE(1.0, 4); binBuf.writeFloatLE(-0.5, 8); binBuf.writeFloatLE(0.5, 12);
binBuf.writeFloatLE(9.0, 16); binBuf.writeFloatLE(-1.0, 20); binBuf.writeFloatLE(0.2, 24); binBuf.writeFloatLE(0.8, 28);
writeFileSync(cloud2File, binBuf);
await writePc3dLabels(
  cloud2File,
  {
    cuboids: [{ id: 10, label: 'bus', center: [16.0, 0.5, 0.4], size: [9.5, 2.6, 3.1], yaw: -0.5 }],
    instances: [],
    labels: new Uint32Array([3, 0]),
    rows: 2,
  },
  null,
);

// 3. Quad + triangle + degenerate PLY mesh with vertex colors
const meshPlyFile = path.join(srcDir, 'scene_quad.ply');
writeFileSync(
  meshPlyFile,
  [
    'ply',
    'format ascii 1.0',
    'element vertex 5',
    'property float x',
    'property float y',
    'property float z',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    'element face 3',
    'property list uchar int vertex_indices',
    'end_header',
    '0 0 0 255 0 0',
    '4 0 0 0 255 0',
    '4 4 0 0 0 255',
    '0 4 0 255 255 0',
    '2 2 3 128 128 128',
    '4 0 1 2 3',
    '2 0 1',
    '3 0 1 4',
  ].join('\n') + '\n',
);
const meshPlyLabels = [(7 << 16) | 8, 1, 0];
await writeMeshLabels(
  meshPlyFile,
  {
    instances: [{ id: 7, classId: 8 }],
    labels: new Uint32Array(meshPlyLabels),
    faceCount: 3,
    vertices: 5,
  },
  null,
);

// 4. OBJ mesh with negative indices
const meshObjFile = path.join(srcDir, 'neg_idx.obj');
writeFileSync(
  meshObjFile,
  [
    'v 1 0 0',
    'v 3 0 0',
    'v 3 2 0',
    'v 1 2 0',
    'f -4 -3 -2 -1',
    'f 1 2 3',
  ].join('\n') + '\n',
);
const meshObjLabels = [(2 << 16) | 6, (4 << 16) | 9];
await writeMeshLabels(
  meshObjFile,
  {
    instances: [{ id: 2, classId: 6 }, { id: 4, classId: 9 }],
    labels: new Uint32Array(meshObjLabels),
    faceCount: 2,
    vertices: 4,
  },
  null,
);

const result = await exportPc3d(
  [
    { file: cloud1File, kind: 'cloud' },
    { file: cloud2File, kind: 'cloud' },
    { file: meshPlyFile, kind: 'mesh' },
    { file: meshObjFile, kind: 'mesh' },
  ],
  outParent,
  { formats: PC3D_EXPORT_FORMATS, classes },
);

console.log(
  JSON.stringify({
    outDir: result.outDir,
    srcDir,
    classes,
    result,
    cloud1: {
      base: '000000',
      points: cloudPoints,
      cuboids: cloud1Cuboids,
      labels: cloud1Labels,
      imageSize: [1242, 375],
    },
    cloud2: {
      base: '000001_nocalib',
      cuboids: [{ id: 10, label: 'bus', center: [16.0, 0.5, 0.4], size: [9.5, 2.6, 3.1], yaw: -0.5 }],
      labels: [3, 0],
    },
    meshPly: {
      base: 'scene_quad',
      faces: [[0, 1, 2, 3], [0, 1], [0, 1, 4]],
      labels: meshPlyLabels,
    },
    meshObj: {
      base: 'neg_idx',
      faces: [[0, 1, 2, 3], [0, 1, 2]],
      labels: meshObjLabels,
    },
  }),
);
