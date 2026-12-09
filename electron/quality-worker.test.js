// Real worker-thread tests for electron/quality-worker.js via convertClient: analyze, progress, cancel mid-hash, clean.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { convertClient } from './convert-client.js';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const root = mkdtempSync(path.join(tmpdir(), 'quality-worker-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

const workerUrl = new URL('./quality-worker.js', import.meta.url);

/** @param {string} file @param {string} src */
function makeRealImage(file, src) {
  mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', src, '-frames:v', '1', file]);
}

test('worker: clean before analyze rejects with QUALITY_INVALID, analyze emits phased progress and clean writes copy', async (t) => {
  if (!hasFfmpeg) return t.skip('ffmpeg not on PATH');
  const ds = path.join(root, 'ds-basic');
  mkdirSync(ds, { recursive: true });
  writeFileSync(path.join(ds, 'data.yaml'), 'names: [cat]\n');
  makeRealImage(path.join(ds, 'images', 'train', 'a.png'), 'testsrc=s=64x64:d=1');
  mkdirSync(path.join(ds, 'images', 'val'), { recursive: true });
  copyFileSync(path.join(ds, 'images', 'train', 'a.png'), path.join(ds, 'images', 'val', 'a_dup.png'));
  mkdirSync(path.join(ds, 'labels', 'train'), { recursive: true });
  mkdirSync(path.join(ds, 'labels', 'val'), { recursive: true });
  writeFileSync(path.join(ds, 'labels', 'train', 'a.txt'), '0 0.5 0.5 0.4 0.4\n');
  writeFileSync(path.join(ds, 'labels', 'val', 'a_dup.txt'), '0 0.5 0.5 0.4 0.4\n');

  const client = convertClient({ url: workerUrl });

  // Clean before analyze -> QUALITY_INVALID
  await assert.rejects(
    client.ask({ type: 'clean', choices: { exact: true, near: false, leaks: false, labelErrors: false } }, () => {}),
    { message: 'QUALITY_INVALID' },
  );

  // Analyze with progress phase tracking
  /** @type {Set<string>} */
  const phases = new Set();
  const analyzed = await client.ask(
    { type: 'analyze', dir: ds, format: 'yolo', nearThreshold: 10 },
    (_done, _total, phase) => {
      if (phase) phases.add(phase);
    },
  );
  assert.ok(analyzed.report);
  assert.ok(Array.isArray(analyzed.paths));
  assert.equal(analyzed.paths.length, 2);
  assert.equal('state' in analyzed, false, 'internal state stays inside the worker');
  assert.equal(analyzed.report.duplicates.exact.length, 1);
  assert.ok(phases.has('read'));
  assert.ok(phases.has('hash'));
  assert.ok(phases.has('compare'));
  assert.ok(phases.has('labels'));

  // Clean using worker's stored state
  /** @type {Set<string>} */
  const cleanPhases = new Set();
  const cleaned = await client.ask(
    { type: 'clean', choices: { exact: true, near: false, leaks: false, labelErrors: false } },
    (_done, _total, phase) => {
      if (phase) cleanPhases.add(phase);
    },
  );
  assert.equal(cleaned.folder, 'ds-basic_clean');
  assert.equal(cleaned.removed, 1);
  assert.ok(cleaned.copied >= 3);
  assert.ok(cleanPhases.has('clean'));
  assert.equal(existsSync(path.join(root, 'ds-basic_clean', 'images', 'train', 'a.png')), true);
  assert.equal(existsSync(path.join(root, 'ds-basic_clean', 'images', 'val', 'a_dup.png')), false);
});

test('worker: cancel mid-hash aborts with CANCELLED and leaves worker reusable', async (t) => {
  if (!hasFfmpeg) return t.skip('ffmpeg not on PATH');
  const ds = path.join(root, 'ds-cancel');
  mkdirSync(path.join(ds, 'images'), { recursive: true });
  mkdirSync(path.join(ds, 'labels'), { recursive: true });
  writeFileSync(path.join(ds, 'data.yaml'), 'names: [obj]\n');

  // Create 24 distinct real PNGs so hashing takes multiple ffmpeg batches
  const basePng = path.join(root, 'seed.png');
  makeRealImage(basePng, 'testsrc=s=64x64:d=1');
  const baseBytes = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=64x64:d=1', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-']);
  for (let i = 0; i < 24; i++) {
    // Append a tiny trailing comment/padding byte sequence after IEND so each file has a unique SHA-256 and triggers its own ffmpeg pHash
    const unique = Buffer.concat([baseBytes, Buffer.from(`pad-${i}`)]);
    writeFileSync(path.join(ds, 'images', `img_${String(i).padStart(2, '0')}.png`), unique);
    writeFileSync(path.join(ds, 'labels', `img_${String(i).padStart(2, '0')}.txt`), '0 0.5 0.5 0.4 0.4\n');
  }

  const client = convertClient({ url: workerUrl });
  let cancelled = false;
  await assert.rejects(
    client.ask(
      { type: 'analyze', dir: ds, format: 'yolo', nearThreshold: 10, concurrency: 2 },
      (done, total, phase) => {
        if (!cancelled && phase === 'hash' && done > 0 && done < total) {
          cancelled = true;
          client.tell({ type: 'cancel' });
        }
      },
    ),
    { message: 'CANCELLED' },
  );
  assert.equal(cancelled, true, 'expected to trigger cancel mid-hash');

  // A failed/cancelled analyze clears state, so clean must fail with QUALITY_INVALID
  await assert.rejects(
    client.ask({ type: 'clean', choices: { exact: true, near: false, leaks: false, labelErrors: false } }, () => {}),
    { message: 'QUALITY_INVALID' },
  );

  // Worker stays alive and succeeds on a subsequent analyze
  const small = path.join(root, 'ds-after');
  mkdirSync(path.join(small, 'images'), { recursive: true });
  mkdirSync(path.join(small, 'labels'), { recursive: true });
  writeFileSync(path.join(small, 'data.yaml'), 'names: [obj]\n');
  copyFileSync(basePng, path.join(small, 'images', 'one.png'));
  writeFileSync(path.join(small, 'labels', 'one.txt'), '0 0.5 0.5 0.4 0.4\n');

  const ok = await client.ask({ type: 'analyze', dir: small, format: 'yolo', nearThreshold: 10 }, () => {});
  assert.equal(ok.report.counts.images, 1);

  // A new analyze replaces stored state so clean targets the new dataset
  const cleanedSmall = await client.ask(
    { type: 'clean', choices: { exact: true, near: false, leaks: false, labelErrors: false } },
    () => {},
  );
  assert.equal(cleanedSmall.folder, 'ds-after_clean');
  assert.equal(cleanedSmall.removed, 0);
  assert.equal(existsSync(path.join(root, 'ds-after_clean', 'images', 'one.png')), true);
});
