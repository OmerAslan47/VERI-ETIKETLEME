// Tests for interruption-safe writes (durable.js): content, temp cleanup, serialization, failure safety, and real fsync.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { appendDurable, writeExclusiveDurable, writeFileDurable } from './durable.js';

const root = mkdtempSync(path.join(tmpdir(), 'durable-test-'));
after(() => rmSync(root, { recursive: true, force: true }));
let seq = 0;
const fresh = () => {
  const dir = path.join(root, `t${++seq}`);
  mkdirSync(dir);
  return dir;
};

test('writeFileDurable writes string and Uint8Array content and leaves no temp file', async () => {
  const dir = fresh();
  const textFile = path.join(dir, 'labels.json');
  await writeFileDurable(textFile, '{"hello":"dünya"}\n');
  assert.equal(readFileSync(textFile, 'utf8'), '{"hello":"dünya"}\n');
  assert.deepEqual(readdirSync(dir), ['labels.json']);

  await writeFileDurable(textFile, '{"updated":true}\n');
  assert.equal(readFileSync(textFile, 'utf8'), '{"updated":true}\n');
  assert.deepEqual(readdirSync(dir), ['labels.json']);

  const binFile = path.join(dir, 'mask.bin');
  const bytes = new Uint8Array([0, 1, 127, 128, 255]);
  await writeFileDurable(binFile, bytes);
  assert.deepEqual(new Uint8Array(readFileSync(binFile)), bytes);
  assert.deepEqual(readdirSync(dir).sort(), ['labels.json', 'mask.bin']);
});

test('two concurrent writes to the same file serialize and end with the last one', async () => {
  const dir = fresh();
  const file = path.join(dir, 'race.json');
  // Make the first payload much larger so an unserialized write would often finish second and clobber the last write.
  const first = JSON.stringify({ order: 1, pad: 'x'.repeat(256 * 1024) });
  const second = JSON.stringify({ order: 2 });

  for (let i = 0; i < 5; i++) {
    const p1 = writeFileDurable(file, first);
    const p2 = writeFileDurable(file, second);
    await Promise.all([p1, p2]);
    assert.equal(readFileSync(file, 'utf8'), second);
    assert.deepEqual(readdirSync(dir), ['race.json']);
  }
});

test('a failing write (target is a folder) rethrows and leaves no temp file', async () => {
  const dir = fresh();
  const targetDir = path.join(dir, 'as-folder.json');
  mkdirSync(targetDir);

  await assert.rejects(writeFileDurable(targetDir, '{"a":1}\n'));
  assert.deepEqual(readdirSync(dir), ['as-folder.json']);
});

test('FileHandle.prototype.sync is really called by writeFileDurable, appendDurable and writeExclusiveDurable', async () => {
  const dir = fresh();
  const probe = path.join(dir, 'probe.tmp');
  const fh = await open(probe, 'w');
  const proto = Object.getPrototypeOf(fh);
  await fh.close();
  rmSync(probe);

  const origSync = proto.sync;
  let syncCalls = 0;
  proto.sync = function wrappedSync() {
    syncCalls++;
    return origSync.call(this);
  };

  try {
    const file = path.join(dir, 'a.json');
    await writeFileDurable(file, '{"v":1}\n');
    assert.equal(syncCalls, 1);

    const logFile = path.join(dir, 'log.jsonl');
    await Promise.all([
      appendDurable(logFile, '{"n":1}\n'),
      appendDurable(logFile, '{"n":2}\n'),
    ]);
    assert.equal(syncCalls, 3);
    assert.equal(readFileSync(logFile, 'utf8'), '{"n":1}\n{"n":2}\n');

    const exclFile = path.join(dir, 'once.json');
    await writeExclusiveDurable(exclFile, '{"once":true}\n');
    assert.equal(syncCalls, 4);
    await assert.rejects(writeExclusiveDurable(exclFile, '{"again":true}\n'), { code: 'EEXIST' });
    assert.equal(readFileSync(exclFile, 'utf8'), '{"once":true}\n');
  } finally {
    proto.sync = origSync;
  }
});

test('write error during sync leaves existing target untouched and cleans temp file', async () => {
  const dir = fresh();
  const file = path.join(dir, 'keep.json');
  await writeFileDurable(file, '{"orig":1}\n');

  const probe = path.join(dir, 'probe2.tmp');
  const fh = await open(probe, 'w');
  const proto = Object.getPrototypeOf(fh);
  await fh.close();
  rmSync(probe);

  const origSync = proto.sync;
  proto.sync = async function failingSync() {
    throw new Error('SIMULATED_SYNC_FAIL');
  };
  try {
    await assert.rejects(writeFileDurable(file, '{"broken":2}\n'), { message: 'SIMULATED_SYNC_FAIL' });
    assert.equal(readFileSync(file, 'utf8'), '{"orig":1}\n');
    assert.deepEqual(readdirSync(dir), ['keep.json']);
  } finally {
    proto.sync = origSync;
  }
});
