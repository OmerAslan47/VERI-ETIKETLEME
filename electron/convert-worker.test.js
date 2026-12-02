// The conversion worker: reads and writes run off the calling thread, and the dataset stays in the worker in between.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { after, test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { parseNames } from './convert.js';

const root = mkdtempSync(path.join(tmpdir(), 'convert-worker-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** A worker plus ask(message, onProgress?), which resolves with its answer ('done' or 'error'). */
function start() {
  const worker = new Worker(new URL('./convert-worker.js', import.meta.url));
  /** @param {object} message @param {(done: number, total: number) => void} [onProgress] @returns {Promise<{ type: string, value?: any, message?: string }>} */
  const ask = (message, onProgress) =>
    new Promise((resolve) => {
      /** @param {{ type: string, done: number, total: number }} m */
      const listener = (m) => {
        if (m.type === 'progress') return onProgress?.(m.done, m.total);
        worker.off('message', listener);
        resolve(m);
      };
      worker.on('message', listener);
      worker.postMessage(message);
    });
  return { worker, ask };
}

test('the worker keeps the dataset between jobs; only a read the caller keeps replaces it', async () => {
  const { worker, ask } = start();
  try {
    /** @param {string} name @param {number[]} bbox */
    const coco = (name, bbox) => {
      writeFileSync(path.join(root, name), JSON.stringify({
        images: [{ id: 1, file_name: 'a.png', width: 10, height: 10 }],
        annotations: [{ id: 1, image_id: 1, category_id: 1, bbox }],
        categories: [{ id: 1, name: 'cat' }],
      }));
      return path.join(root, name);
    };
    let n = 0;
    const labelAfterWrite = async () => {
      const out = path.join(root, `out${++n}`);
      mkdirSync(out);
      assert.equal((await ask({ type: 'write', target: 'yolo', outDir: out, polygons: false })).type, 'done');
      return readFileSync(path.join(out, 'labels', 'a.txt'), 'utf8');
    };
    const read = await ask({ type: 'read', from: 'coco', file: coco('a.json', [1, 1, 4, 4]) });
    assert.deepEqual([read.type, read.value.images, read.value.objects, read.value.categories], ['done', 1, 1, 1]);
    worker.postMessage({ type: 'keep' });
    const first = '0 0.300000 0.300000 0.400000 0.400000\n';
    assert.equal(await labelAfterWrite(), first);
    assert.deepEqual(await ask({ type: 'read', from: 'coco', file: path.join(root, 'missing.json') }), { type: 'error', message: 'CONVERT_INVALID' });
    assert.equal(await labelAfterWrite(), first); // a failed read changes nothing
    assert.equal((await ask({ type: 'read', from: 'coco', file: coco('b.json', [0, 0, 10, 10]) })).type, 'done');
    worker.postMessage({ type: 'drop' }); // what the main process sends after a stop
    assert.equal(await labelAfterWrite(), first);
    assert.equal((await ask({ type: 'read', from: 'coco', file: coco('b.json', [0, 0, 10, 10]) })).type, 'done');
    worker.postMessage({ type: 'keep' });
    const second = '0 0.500000 0.500000 1.000000 1.000000\n';
    assert.equal(await labelAfterWrite(), second);
    // a read left without keep or drop, then a failed read: a later keep has nothing stale to bring back
    assert.equal((await ask({ type: 'read', from: 'coco', file: coco('c.json', [0, 0, 2, 2]) })).type, 'done');
    assert.equal((await ask({ type: 'read', from: 'coco', file: path.join(root, 'missing.json') })).type, 'error');
    worker.postMessage({ type: 'keep' });
    assert.equal(await labelAfterWrite(), second);
  } finally {
    await worker.terminate();
  }
});

test('the worker runs one job at a time and refuses a second one sent meanwhile', async () => {
  const worker = new Worker(new URL('./convert-worker.js', import.meta.url));
  try {
    /** @type {{ type: string }[]} */
    const answers = [];
    /** @type {Promise<{ type: string }[]>} */
    const two = new Promise((resolve) =>
      worker.on('message', (/** @type {{ type: string }} */ m) => m.type !== 'progress' && answers.push(m) === 2 && resolve(answers)),
    );
    const file = path.join(root, 'empty.json');
    writeFileSync(file, JSON.stringify({ images: [], annotations: [], categories: [] }));
    worker.postMessage({ type: 'read', from: 'coco', file });
    worker.postMessage({ type: 'read', from: 'coco', file }); // arrives while the first one waits for the disk
    assert.deepEqual((await two).map((m) => m.type), ['error', 'done']);
  } finally {
    await worker.terminate();
  }
});

test('a stop reaches the worker mid-read, and a large COCO file no longer holds the calling thread', async () => {
  const { worker, ask } = start();
  try {
    const dir = path.join(root, 'many');
    mkdirSync(path.join(dir, 'images'), { recursive: true });
    const head = Buffer.alloc(24); // a PNG header is all the size reader needs
    head.writeUInt32BE(0x89504e47, 0);
    head.writeUInt32BE(0x0d0a1a0a, 4);
    head.writeUInt32BE(13, 8);
    head.write('IHDR', 12, 'latin1');
    head.writeUInt32BE(8, 16);
    head.writeUInt32BE(8, 20);
    for (let i = 0; i < 400; i++) writeFileSync(path.join(dir, 'images', `${i}.png`), head);
    writeFileSync(path.join(dir, 'classes.txt'), 'x\n');
    const stopped = await ask({ type: 'read', from: 'yolo', file: dir }, (done) => done === 100 && worker.postMessage({ type: 'cancel' }));
    assert.deepEqual(stopped, { type: 'error', message: 'CANCELLED' });

    const big = path.join(root, 'big.json'); // about 30 MB: one JSON.parse of it takes some 300 ms
    const n = 60000;
    writeFileSync(big, JSON.stringify({
      images: Array.from({ length: n }, (_, i) => ({ id: i + 1, file_name: `${i}.jpg`, width: 640, height: 480 })),
      annotations: Array.from({ length: n * 4 }, (_, i) => ({
        id: i + 1, image_id: (i % n) + 1, category_id: 1, bbox: [10, 10, 30, 20], segmentation: [[10, 10, 40, 10, 40, 30]],
      })),
      categories: [{ id: 1, name: 'x' }],
    }));
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    const read = await ask({ type: 'read', from: 'coco', file: big });
    delay.disable();
    assert.equal(read.type, 'done');
    assert.equal(read.value.objects, n * 4);
    assert.ok(delay.max / 1e6 < 150, `the calling thread was held ${Math.round(delay.max / 1e6)} ms`);
  } finally {
    await worker.terminate();
  }
});

test('read returns per-class counts and write with classMap maps without mutating the kept dataset', async () => {
  const { worker, ask } = start();
  try {
    const file = path.join(root, 'classmap_src.json');
    writeFileSync(
      file,
      JSON.stringify({
        images: [
          { id: 1, file_name: 'im1.png', width: 20, height: 20 },
          { id: 2, file_name: 'im2.png', width: 20, height: 20 },
        ],
        categories: [
          { id: 1, name: 'car' },
          { id: 2, name: 'truck' },
          { id: 3, name: 'sign' },
        ],
        annotations: [
          { id: 1, image_id: 1, category_id: 1, bbox: [2, 2, 4, 4] },
          { id: 2, image_id: 1, category_id: 2, bbox: [10, 10, 4, 4] },
          { id: 3, image_id: 2, category_id: 3, bbox: [4, 4, 4, 4] },
        ],
      }),
    );

    const read = await ask({ type: 'read', from: 'coco', file });
    assert.equal(read.type, 'done');
    assert.deepEqual(read.value.classes, [
      { name: 'car', objects: 1 },
      { name: 'truck', objects: 1 },
      { name: 'sign', objects: 1 },
    ]);
    worker.postMessage({ type: 'keep' });

    const mappedDir = path.join(root, 'worker_mapped');
    mkdirSync(mappedDir);
    const mapped = await ask({
      type: 'write',
      target: 'yolo',
      outDir: mappedDir,
      polygons: false,
      classMap: {
        schemaVersion: 1,
        rules: { car: 'vehicle', truck: 'vehicle', sign: null },
        emptyImages: 'drop',
      },
    });
    assert.equal(mapped.type, 'done');
    assert.equal(mapped.value.images, 1);
    assert.equal(mapped.value.objects, 2);
    assert.deepEqual(mapped.value.mapping.classes, [{ name: 'vehicle', objects: 2 }]);
    assert.equal(mapped.value.mapping.droppedObjects, 1);
    assert.equal(mapped.value.mapping.becameEmpty, 1);
    assert.equal(mapped.value.mapping.droppedImages, 1);
    assert.deepEqual(parseNames(readFileSync(path.join(mappedDir, 'data.yaml'), 'utf8')), ['vehicle']);

    // A later write without classMap still writes the original unmapped dataset.
    const plainDir = path.join(root, 'worker_plain');
    mkdirSync(plainDir);
    const plain = await ask({ type: 'write', target: 'yolo', outDir: plainDir, polygons: false });
    assert.equal(plain.type, 'done');
    assert.equal(plain.value.images, 2);
    assert.equal(plain.value.objects, 3);
    assert.equal(plain.value.mapping, undefined);
    assert.deepEqual(parseNames(readFileSync(path.join(plainDir, 'data.yaml'), 'utf8')), ['car', 'truck', 'sign']);
  } finally {
    await worker.terminate();
  }
});

test('worker reads LabelMe folders with obb count and writes YOLO-OBB', async () => {
  const { worker, ask } = start();
  try {
    const dir = path.join(root, 'lm');
    mkdirSync(dir, { recursive: true });
    const head = Buffer.alloc(24);
    head.writeUInt32BE(0x89504e47, 0);
    head.writeUInt32BE(0x0d0a1a0a, 4);
    head.writeUInt32BE(13, 8);
    head.write('IHDR', 12, 'latin1');
    head.writeUInt32BE(100, 16);
    head.writeUInt32BE(80, 20);
    writeFileSync(path.join(dir, 'a.png'), head);
    writeFileSync(
      path.join(dir, 'a.json'),
      JSON.stringify({
        imageWidth: 100,
        imageHeight: 80,
        flags: {},
        shapes: [
          { label: 'box', shape_type: 'rotation', points: [[30, 20], [42, 36], [34, 42], [22, 26]] },
          { label: 'plain', shape_type: 'rectangle', points: [[10, 20], [50, 60]] },
        ],
      }),
    );
    const read = await ask({ type: 'read', from: 'labelme', file: dir });
    assert.equal(read.type, 'done');
    assert.deepEqual([read.value.images, read.value.objects, read.value.polygons, read.value.obb, read.value.categories], [1, 2, 1, 1, 2]);
    worker.postMessage({ type: 'keep' });

    const out = path.join(root, 'lm-obb');
    mkdirSync(out);
    const written = await ask({ type: 'write', target: 'yolo-obb', outDir: out, polygons: true });
    assert.equal(written.type, 'done');
    assert.deepEqual([written.value.images, written.value.objects], [1, 2]);
    assert.equal(
      readFileSync(path.join(out, 'labels', 'a.txt'), 'utf8'),
      '0 0.300000 0.250000 0.420000 0.450000 0.340000 0.525000 0.220000 0.325000\n1 0.100000 0.250000 0.500000 0.250000 0.500000 0.750000 0.100000 0.750000\n',
    );
  } finally {
    await worker.terminate();
  }
});
