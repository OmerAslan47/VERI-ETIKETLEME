import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  checkMeshEdit,
  meshJsonPath,
  meshLabelPath,
  readMesh,
  readMeshLabels,
  writeMeshLabels,
} from './mesh.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mesh-test-'));
test.after(() => rmSync(root, { recursive: true, force: true }));
/** @param {string} name */
const tmp = (name) => path.join(root, name);

test('PLY mesh: ascii, binary LE, binary BE with quad+triangle, vertex colors, degenerate face & extra elements', async () => {
  const verts = [
    [0, 0, 0, 255, 0, 0],
    [2, 0, 0, 0, 255, 0],
    [2, 2, 0, 0, 0, 255],
    [0, 2, 0, 255, 255, 0],
    [1, 1, 2, 128, 128, 128],
  ];
  // Face 0: quad [0,1,2,3] -> 2 triangles (0,1,2) and (0,2,3)
  // Face 1: degenerate 2-vertex [0,1] -> 0 triangles, keeps face slot 1
  // Face 2: triangle [0,1,4] -> 1 triangle (0,1,4)
  const faces = [
    [0, 1, 2, 3],
    [0, 1],
    [0, 1, 4],
  ];

  // ASCII PLY with extra element + extra property
  const asciiFile = tmp('quad.ply');
  writeFileSync(
    asciiFile,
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
      'property float extra_v',
      'element face 3',
      'property list uchar int vertex_indices',
      'property int extra_f',
      'element edge 1',
      'property int v1',
      'property int v2',
      'end_header',
      ...verts.map((v) => `${v.join(' ')} 1.5`),
      ...faces.map((f) => `${f.length} ${f.join(' ')} 99`),
      '0 1',
    ].join('\n') + '\n',
  );

  // Binary LE & BE PLY
  /** @param {boolean} le */
  const makeBinPly = (le) => {
    const hdr = Buffer.from(
      [
        'ply',
        `format ${le ? 'binary_little_endian' : 'binary_big_endian'} 1.0`,
        'element vertex 5',
        'property float x',
        'property float y',
        'property float z',
        'property uchar red',
        'property uchar green',
        'property uchar blue',
        'element face 3',
        'property list uchar short vertex_index',
        'end_header',
      ].join('\n') + '\n',
      'latin1',
    );
    const vBuf = Buffer.alloc(5 * 15);
    const vDv = new DataView(vBuf.buffer, vBuf.byteOffset, vBuf.byteLength);
    verts.forEach((v, i) => {
      const o = i * 15;
      vDv.setFloat32(o, v[0], le);
      vDv.setFloat32(o + 4, v[1], le);
      vDv.setFloat32(o + 8, v[2], le);
      vBuf[o + 12] = v[3];
      vBuf[o + 13] = v[4];
      vBuf[o + 14] = v[5];
    });
    const fParts = faces.map((f) => {
      const b = Buffer.alloc(1 + f.length * 2);
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      b[0] = f.length;
      f.forEach((idx, k) => dv.setInt16(1 + k * 2, idx, le));
      return b;
    });
    return Buffer.concat([hdr, vBuf, ...fParts]);
  };

  const leFile = tmp('quad-le.ply');
  const beFile = tmp('quad-be.ply');
  writeFileSync(leFile, makeBinPly(true));
  writeFileSync(beFile, makeBinPly(false));

  for (const [label, file, chunkBytes] of /** @type {const} */ ([
    ['ascii', asciiFile, 64],
    ['le', leFile, 17],
    ['be', beFile, 19],
  ])) {
    const mesh = await readMesh(file, { chunkBytes });
    assert.equal(mesh.vertexCount, 5, label);
    assert.equal(mesh.faceCount, 3, label);
    assert.equal(mesh.triangleCount, 3, label);
    assert.deepEqual(mesh.origin, [1, 1, 1], label);
    assert.deepEqual(mesh.bounds, { min: [-1, -1, -1], max: [1, 1, 1] }, label);
    assert.deepEqual(Array.from(mesh.faceStart), [0, 4, 6, 9], label);
    assert.deepEqual(Array.from(mesh.faceVerts), [0, 1, 2, 3, 0, 1, 0, 1, 4], label);
    assert.deepEqual(Array.from(mesh.indices), [0, 1, 2, 0, 2, 3, 0, 1, 4], label);
    assert.deepEqual(Array.from(mesh.triFace), [0, 0, 2], label);
    assert.ok(mesh.colors instanceof Uint8Array, label);
    assert.deepEqual(Array.from(mesh.colors.subarray(0, 6)), [255, 0, 0, 0, 255, 0], label);
    assert.ok(mesh.warnings.includes('degenerateFaces'), label);
    if (label === 'ascii') {
      assert.ok(mesh.warnings.includes('extraElements'));
      assert.ok(mesh.warnings.includes('extraProperties'));
    }
  }

  // Out-of-range face index -> MESH_INVALID
  const badIdx = tmp('bad-idx.ply');
  writeFileSync(
    badIdx,
    'ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n1 0 0\n0 1 0\n3 0 1 5\n',
  );
  await assert.rejects(readMesh(badIdx), { message: 'MESH_INVALID' });
});

test('OBJ mesh: v colors, i/t/n variants, negative indices, ignored directives, unknown lines & errors', async () => {
  const file = tmp('scene.obj');
  writeFileSync(
    file,
    [
      '# test obj',
      'mtllib test.mtl',
      'o obj1',
      'g grp1',
      's 1',
      'usemtl mat1',
      'v 0 0 0 1 0 0',
      'v 2 0 0 0 1 0',
      'v 2 2 0 0 0 1',
      'v 0 2 0 0.5 0.5 0.5',
      'vt 0 0',
      'vn 0 0 1',
      'l 1 2',
      'p 1',
      'weird_directive foo bar',
      'another_unknown 123',
      'f 1 2/1 3//1 4/1/1',
      'f -4 -3 -1',
    ].join('\r\n') + '\r\n',
  );

  const mesh = await readMesh(file, { chunkBytes: 40 });
  assert.equal(mesh.vertexCount, 4);
  assert.equal(mesh.faceCount, 2);
  assert.equal(mesh.triangleCount, 3);
  assert.deepEqual(mesh.origin, [1, 1, 0]);
  assert.deepEqual(Array.from(mesh.faceStart), [0, 4, 7]);
  assert.deepEqual(Array.from(mesh.faceVerts), [0, 1, 2, 3, 0, 1, 3]);
  assert.deepEqual(Array.from(mesh.indices), [0, 1, 2, 0, 2, 3, 0, 1, 3]);
  assert.deepEqual(Array.from(mesh.triFace), [0, 0, 1]);
  assert.ok(mesh.colors instanceof Uint8Array);
  assert.deepEqual(Array.from(mesh.colors.subarray(0, 9)), [255, 0, 0, 0, 255, 0, 0, 0, 255]);
  assert.ok(mesh.warnings.includes('unknownLines:2'));

  // Out-of-range positive and negative indices -> MESH_INVALID
  const badPos = tmp('bad-pos.obj');
  writeFileSync(badPos, 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n');
  await assert.rejects(readMesh(badPos), { message: 'MESH_INVALID' });

  const badNeg = tmp('bad-neg.obj');
  writeFileSync(badNeg, 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf -1 -2 -5\n');
  await assert.rejects(readMesh(badNeg), { message: 'MESH_INVALID' });
});

test('STL mesh: binary (including solid-prefix header) and ASCII', async () => {
  // Binary STL whose 80-byte header starts with "solid" — must still be detected as binary via 84 + 50*n === size
  const binFile = tmp('bin.stl');
  const buf = Buffer.alloc(84 + 50 * 2);
  buf.write('solid tricky binary header', 0, 'ascii');
  buf.writeUInt32LE(2, 80);
  const tris = [
    [[0, 0, 0], [2, 0, 0], [0, 2, 0]],
    [[0, 0, 2], [2, 0, 2], [0, 2, 2]],
  ];
  tris.forEach((tri, f) => {
    const off = 84 + f * 50;
    buf.writeFloatLE(0, off);
    buf.writeFloatLE(0, off + 4);
    buf.writeFloatLE(1, off + 8);
    tri.forEach((v, k) => {
      buf.writeFloatLE(v[0], off + 12 + k * 12);
      buf.writeFloatLE(v[1], off + 16 + k * 12);
      buf.writeFloatLE(v[2], off + 20 + k * 12);
    });
  });
  writeFileSync(binFile, buf);

  const binMesh = await readMesh(binFile, { chunkBytes: 64 });
  assert.equal(binMesh.faceCount, 2);
  assert.equal(binMesh.vertexCount, 6);
  assert.equal(binMesh.triangleCount, 2);
  assert.deepEqual(binMesh.origin, [1, 1, 1]);
  assert.equal(binMesh.colors, null);

  // ASCII STL
  const ascFile = tmp('asc.stl');
  writeFileSync(
    ascFile,
    [
      'solid box',
      '  facet normal 0 0 1',
      '    outer loop',
      '      vertex 0 0 0',
      '      vertex 2 0 0',
      '      vertex 0 2 0',
      '    endloop',
      '  endfacet',
      'endsolid box',
    ].join('\n') + '\n',
  );
  const ascMesh = await readMesh(ascFile, { chunkBytes: 32 });
  assert.equal(ascMesh.faceCount, 1);
  assert.equal(ascMesh.vertexCount, 3);
  assert.equal(ascMesh.triangleCount, 1);
  assert.deepEqual(ascMesh.origin, [1, 1, 0]);
});

test('mesh sidecar: round-trip, conflict, invalid, empty behavior & unknown fields', async () => {
  const file = tmp('labeled.ply');
  writeFileSync(file, 'dummy');

  assert.equal((await readMeshLabels(file, 4)).stamp, null);

  // Empty new edit creates nothing
  const noOp = await writeMeshLabels(file, { instances: [], labels: new Uint32Array(4), faceCount: 4, vertices: 6 }, null);
  assert.equal(noOp.stamp, null);
  assert.equal(existsSync(meshJsonPath(file)), false);
  assert.equal(existsSync(meshLabelPath(file)), false);

  const faceLabels = new Uint32Array([1, (2 << 16) | 3, 0, 1]);
  const w1 = await writeMeshLabels(
    file,
    { instances: [{ id: 2, classId: 3 }], labels: faceLabels, faceCount: 4, vertices: 6 },
    null,
  );
  assert.ok(w1.stamp);
  assert.equal(statSync(meshLabelPath(file)).size, 16);

  // Inject unknown top-level field
  const raw = JSON.parse(readFileSync(meshJsonPath(file), 'utf8'));
  raw.customNote = 'mesh-extra';
  writeFileSync(meshJsonPath(file), `${JSON.stringify(raw, null, 2)}\n`);

  // Stale stamp -> LABEL_CONFLICT
  await assert.rejects(
    writeMeshLabels(file, { instances: [], labels: null, faceCount: 4, vertices: 6 }, w1.stamp),
    { message: 'LABEL_CONFLICT' },
  );

  const r1 = await readMeshLabels(file, 4);
  assert.deepEqual(r1.instances, [{ id: 2, classId: 3 }]);
  assert.deepEqual(Array.from(/** @type {Uint32Array} */ (r1.labels)), Array.from(faceLabels));
  assert.deepEqual(r1.extra, { customNote: 'mesh-extra' });

  // Face count mismatch -> LABEL_INVALID
  await assert.rejects(readMeshLabels(file, 5), { message: 'LABEL_INVALID' });

  // Emptying keeps sidecar and preserves unknown field
  const wEmpty = await writeMeshLabels(
    file,
    { instances: [], labels: new Uint32Array(4), faceCount: 4, vertices: 6 },
    r1.stamp,
  );
  assert.ok(wEmpty.stamp);
  assert.equal(existsSync(meshJsonPath(file)), true);
  const rEmpty = await readMeshLabels(file, 4);
  assert.deepEqual(rEmpty.extra, { customNote: 'mesh-extra' });
  assert.deepEqual(Array.from(/** @type {Uint32Array} */ (rEmpty.labels)), [0, 0, 0, 0]);

  // checkMeshEdit rejects classId > 255
  assert.throws(() => checkMeshEdit({ instances: [], labels: new Uint32Array([300, 0, 0, 0]) }, 4), {
    message: 'PC3D_BAD_REQUEST',
  });
});

test('readMesh enforces limits (MESH_TOO_LARGE) and AbortSignal', async () => {
  const bigFaces = tmp('too-many-faces.ply');
  writeFileSync(
    bigFaces,
    'ply\nformat binary_little_endian 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 5000001\nproperty list uchar int vertex_indices\nend_header\n',
  );
  await assert.rejects(readMesh(bigFaces), { message: 'MESH_TOO_LARGE' });

  const bigVerts = tmp('too-many-verts.ply');
  writeFileSync(
    bigVerts,
    'ply\nformat binary_little_endian 1.0\nelement vertex 20000001\nproperty float x\nproperty float y\nproperty float z\nelement face 0\nproperty list uchar int vertex_indices\nend_header\n',
  );
  await assert.rejects(readMesh(bigVerts), { message: 'MESH_TOO_LARGE' });

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(readMesh(bigFaces, { signal: ac.signal }), { name: 'AbortError' });
});
