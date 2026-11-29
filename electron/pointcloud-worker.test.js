// The point cloud worker driven through convert-client.js, as the IPC drives it: frames are converted off the calling
// thread with progress up to the total, an error names the file, and "cancel" reaches a run in the middle of a file.
import assert from 'node:assert/strict';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { convertClient } from './convert-client.js';

const root = mkdtempSync(path.join(tmpdir(), 'pointcloud-worker-test-'));
after(() => rmSync(root, { recursive: true, force: true }));
const client = () => convertClient({ url: new URL('./pointcloud-worker.js', import.meta.url) });
/** A fresh empty folder. @param {string} name */
const dir = (name) => {
  const d = path.join(root, name);
  mkdirSync(d);
  return d;
};
/** A KITTI-style frame: n records of float32 x, y, z, intensity. @param {string} file @param {number} n */
const bin = (file, n) => writeFileSync(file, new Float32Array(n * 4).map((_, i) => i * 0.25));

test('a run converts every frame in the worker and reports progress up to the total', async () => {
  const src = dir('frames');
  const files = [path.join(src, '000001.bin'), path.join(src, '000002.bin')];
  bin(files[0], 10);
  bin(files[1], 20);
  const out = dir('out-run');
  /** @type {number[][]} */
  const progress = [];
  const summary = await client().ask({ type: 'run', files, outDir: out, target: 'npy', binColumns: 4 }, (done, total) =>
    progress.push([done, total]),
  );
  assert.equal(summary.frames, 2);
  assert.equal(summary.points, 30);
  assert.ok(existsSync(path.join(out, '000001.npy')) && existsSync(path.join(out, '000002.npy')));
  assert.deepEqual(progress.at(-1), [30 * 16, 30 * 16]); // bytes read of the two files
});

test('a file that cannot be read stops the run with its code and name', async () => {
  const src = dir('bad');
  const file = path.join(src, 'bad.bin');
  writeFileSync(file, Buffer.alloc(18)); // not a whole number of 16-byte records
  await assert.rejects(client().ask({ type: 'run', files: [file], outDir: dir('out-bad'), target: 'pcd', binColumns: 4 }, () => {}), {
    message: 'PC_BIN_SIZE:bad.bin',
  });
});

test('cancel reaches a run in the middle of a large ASCII frame, and the worker takes the next job', async () => {
  const file = path.join(root, 'big.pcd');
  const n = 1_500_000; // about 50 MB of text: several read chunks, so the run is still going when the stop arrives
  const fd = openSync(file, 'w');
  writeSync(fd, `VERSION 0.7\nFIELDS x y z intensity\nSIZE 4 4 4 4\nTYPE F F F F\nCOUNT 1 1 1 1\nWIDTH ${n}\nHEIGHT 1\nPOINTS ${n}\nDATA ascii\n`);
  for (let start = 0; start < n; start += 100_000) {
    let block = '';
    for (let i = start; i < start + 100_000; i++) block += `${i * 0.001} ${i * 0.002} ${i * 0.003} ${i % 256}\n`;
    writeSync(fd, block);
  }
  closeSync(fd);
  const c = client();
  const total = statSync(file).size;
  let last = 0;
  const run = c.ask({ type: 'run', files: [file], outDir: dir('out-cancel'), target: 'bin', binColumns: 4 }, (done) => {
    if (!last && done > 0) c.tell({ type: 'cancel' }); // at the first count of bytes read
    last = done;
  });
  await assert.rejects(run, { message: 'CANCELLED' });
  assert.ok(last > 0 && last < total, `stopped after ${last} of ${total} bytes`);
  const small = path.join(dir('after-cancel'), '000001.bin');
  bin(small, 3);
  const summary = await c.ask({ type: 'run', files: [small], outDir: dir('out-after'), target: 'ply', binColumns: 4 }, () => {});
  assert.equal(summary.points, 3);
});
