// Tests for versioning.js: tracking, multi-modality scan, review status, content-addressed versions,
// diff, full/selective restore & undo, path/media jail, pruning & GC, save health/repair, corrupt recovery, and log.
import assert from 'node:assert/strict';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import {
  checkHealth,
  createVersion,
  diffVersion,
  folderKey,
  listTracked,
  listVersions,
  MAX_LABEL_BYTES,
  pruneAuto,
  readLog,
  readStatus,
  repair,
  restoreVersion,
  scanFolder,
  setAuto,
  setStatus,
  track,
  untrack,
} from './versioning.js';

const root = mkdtempSync(path.join(tmpdir(), 'versioning-test-'));
after(() => rmSync(root, { recursive: true, force: true }));
let seq = 0;

function freshPair() {
  const base = path.join(root, `t${++seq}`);
  const store = path.join(base, 'store');
  const data = path.join(base, 'dataset');
  mkdirSync(store, { recursive: true });
  mkdirSync(data, { recursive: true });
  return { base, store, data };
}

/** @param {string} base @param {string} rel @param {string | Uint8Array} content */
function put(base, rel, content) {
  const full = path.join(base, ...rel.split('/'));
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
}

/** Counts all object files stored under `<store>/<key>/objects/`. @param {string} store @param {string} key */
function countObjects(store, key) {
  const objDir = path.join(store, key, 'objects');
  if (!existsSync(objDir)) return 0;
  let total = 0;
  for (const bucket of readdirSync(objDir)) {
    const sub = path.join(objDir, bucket);
    total += readdirSync(sub).length;
  }
  return total;
}

/** Builds a multi-modality mini dataset matching 2D, audio, 3D, YOLO, text, video, and series editors. @param {string} dir */
function seedMiniDataset(dir) {
  // 2D image editor folder (png + json + mask.png + natural order)
  put(dir, 'frame2.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  put(dir, 'frame2.json', JSON.stringify({ shapes: [{ label: 'cat' }] }, null, 2) + '\n');
  put(dir, 'frame2.png.mask.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9, 9]));
  put(dir, 'frame10.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 4, 5, 6]));

  // Audio editor
  put(dir, 'audio/talk.wav', new Uint8Array([0x52, 0x49, 0x46, 0x46]));
  put(dir, 'audio/talk.wav.json', JSON.stringify({ format: 'veri-etiketleme-audio', regions: [] }) + '\n');

  // 3D cloud + mesh
  put(dir, 'lidar/scan.pcd', 'VERSION .7\n');
  put(dir, 'lidar/scan.pcd.pc3d.json', JSON.stringify({ format: 'veri-etiketleme-pc3d', cuboids: [] }) + '\n');
  put(dir, 'lidar/scan.pcd.label', new Uint8Array([1, 0, 0, 0, 2, 0, 0, 0]));
  put(dir, 'lidar/cloud.ply', 'ply\n');
  put(dir, 'lidar/part.obj', 'v 0 0 0\n');
  put(dir, 'lidar/part.obj.mesh.json', JSON.stringify({ format: 'veri-etiketleme-mesh', faces: [] }) + '\n');
  put(dir, 'lidar/part.obj.facelabel', new Uint8Array([3, 0, 0, 0]));

  // YOLO labels/*.txt (label files, never text items)
  put(dir, 'labels/frame2.txt', '0 0.5 0.5 0.2 0.2\n');
  put(dir, 'train/labels/img1.txt', '1 0.3 0.3 0.1 0.1\n');

  // Regular text document (outside labels/) + video + series
  put(dir, 'docs/note.txt', 'hello world\n');
  put(dir, 'docs/note.txt.json', JSON.stringify({ spans: [] }) + '\n');
  put(dir, 'vid/clip.mp4', new Uint8Array([0, 0, 0, 0x18]));
  put(dir, 'vid/clip.mp4.video.json', JSON.stringify({ tracks: [] }) + '\n');
  put(dir, 'ts/sensor.csv', 't,v\n0,1\n');
  put(dir, 'ts/sensor.csv.json', JSON.stringify({ regions: [] }) + '\n');
  put(dir, 'ts/raw.tsv', 't\tv\n0\t1\n');
  put(dir, 'ts/ignored.jsonl', '{"t":0,"v":1}\n');

  // Skipped folders
  put(dir, '.git/config.json', '{"skip":true}');
  put(dir, '.hidden/secret.png', new Uint8Array([1, 2]));
  put(dir, 'node_modules/pkg/package.json', '{"name":"skip"}');
}

test('track, listTracked, setAuto, untrack and corrupt index.json recovery', async () => {
  const { store, data } = freshPair();

  const first = await track(store, data);
  assert.equal(first.key, folderKey(data));
  assert.equal(first.path, path.resolve(data));
  assert.equal(first.name, path.basename(data));
  assert.deepEqual(first.auto, { enabled: true, minutes: 10 });
  assert.equal(first.lastVersionAt, null);
  assert.equal(first.exists, true);

  // Idempotent track does not duplicate or reset auto settings.
  const updated = await setAuto(store, first.key, { enabled: false, minutes: 30 });
  assert.deepEqual(updated.auto, { enabled: false, minutes: 30 });
  const again = await track(store, data);
  assert.deepEqual(again.auto, { enabled: false, minutes: 30 });
  assert.equal((await listTracked(store)).length, 1);

  // Reject invalid auto config.
  await assert.rejects(setAuto(store, first.key, { enabled: true, minutes: 15 }), { message: 'INVALID_AUTO_CONFIG' });
  await assert.rejects(setAuto(store, first.key, { minutes: 0 }), { message: 'INVALID_AUTO_CONFIG' });

  // Untrack without deleting history keeps <key>, deleting removes it.
  put(data, 'a.json', '{"ok":1}\n');
  const v1 = await createVersion(store, first.key, data, { kind: 'manual' });
  assert.ok(v1);
  assert.equal((await listTracked(store))[0].lastVersionAt, v1.createdAt);

  await untrack(store, first.key, { deleteHistory: false });
  assert.equal((await listTracked(store)).length, 0);
  assert.ok(existsSync(path.join(store, first.key)));

  const retracked = await track(store, data);
  assert.equal(retracked.lastVersionAt, v1.createdAt);

  await untrack(store, first.key, { deleteHistory: true });
  assert.ok(!existsSync(path.join(store, first.key)));

  // Missing folder reports exists: false.
  const ghostDir = path.join(path.dirname(data), 'ghost');
  mkdirSync(ghostDir);
  const ghost = await track(store, ghostDir);
  rmSync(ghostDir, { recursive: true, force: true });
  const trackedAfterRm = await listTracked(store);
  assert.equal(trackedAfterRm.find((f) => f.key === ghost.key)?.exists, false);

  // Corrupt index.json is renamed aside and returns recovered: true once.
  writeFileSync(path.join(store, 'index.json'), '{not-valid-json');
  const recoveredList = await listTracked(store);
  assert.equal(recoveredList.recovered, true);
  assert.deepEqual(recoveredList, []);
  assert.ok(readdirSync(store).some((n) => n.startsWith('index.json.corrupt-')));
  const nextList = await listTracked(store);
  assert.equal(nextList.recovered, undefined);
  assert.deepEqual(nextList, []);
});

test('scanFolder classifies all modalities, skips hidden/node_modules, natural-sorts, and enforces 64 MB limit', async () => {
  const { store, data } = freshPair();
  seedMiniDataset(data);

  // Create a 64 MB + 1 byte label file to verify tooLarge handling without slow writes.
  const hugePath = put(data, 'huge.json', '');
  truncateSync(hugePath, MAX_LABEL_BYTES + 1);

  const scan = await scanFolder(data);
  assert.equal(scan.truncated, false);
  assert.deepEqual(scan.tooLarge, ['huge.json']);

  const byRel = new Map(scan.items.map((it) => [it.rel, it]));

  // Natural order check: frame2.png before frame10.png
  const imgRels = scan.items.filter((i) => i.kind === 'image').map((i) => i.rel);
  assert.deepEqual(imgRels, ['frame2.png', 'frame10.png']);

  assert.deepEqual(byRel.get('frame2.png'), {
    rel: 'frame2.png',
    kind: 'image',
    labeled: true,
    labelFiles: ['frame2.json', 'frame2.png.mask.png'],
  });
  assert.deepEqual(byRel.get('frame10.png'), {
    rel: 'frame10.png',
    kind: 'image',
    labeled: false,
    labelFiles: [],
  });
  // *.mask.png must never appear as an item.
  assert.equal(byRel.has('frame2.png.mask.png'), false);

  // Audio, video, 3D cloud (.ply -> cloud), mesh, text, series (only .csv/.tsv)
  assert.deepEqual(byRel.get('audio/talk.wav'), {
    rel: 'audio/talk.wav',
    kind: 'audio',
    labeled: true,
    labelFiles: ['audio/talk.wav.json'],
  });
  assert.deepEqual(byRel.get('lidar/scan.pcd'), {
    rel: 'lidar/scan.pcd',
    kind: 'cloud',
    labeled: true,
    labelFiles: ['lidar/scan.pcd.label', 'lidar/scan.pcd.pc3d.json'],
  });
  assert.equal(byRel.get('lidar/cloud.ply')?.kind, 'cloud');
  assert.deepEqual(byRel.get('lidar/part.obj'), {
    rel: 'lidar/part.obj',
    kind: 'mesh',
    labeled: true,
    labelFiles: ['lidar/part.obj.facelabel', 'lidar/part.obj.mesh.json'],
  });
  assert.deepEqual(byRel.get('docs/note.txt'), {
    rel: 'docs/note.txt',
    kind: 'text',
    labeled: true,
    labelFiles: ['docs/note.txt.json'],
  });
  assert.deepEqual(byRel.get('vid/clip.mp4'), {
    rel: 'vid/clip.mp4',
    kind: 'video',
    labeled: true,
    labelFiles: ['vid/clip.mp4.video.json'],
  });
  assert.deepEqual(byRel.get('ts/sensor.csv'), {
    rel: 'ts/sensor.csv',
    kind: 'series',
    labeled: true,
    labelFiles: ['ts/sensor.csv.json'],
  });
  assert.equal(byRel.get('ts/raw.tsv')?.kind, 'series');
  assert.equal(byRel.has('ts/ignored.jsonl'), false);

  // YOLO labels/*.txt are label files, NEVER text items.
  assert.equal(byRel.has('labels/frame2.txt'), false);
  assert.equal(byRel.has('train/labels/img1.txt'), false);
  const labelRels = scan.labelFiles.map((l) => l.rel);
  assert.ok(labelRels.includes('labels/frame2.txt'));
  assert.ok(labelRels.includes('train/labels/img1.txt'));
  assert.ok(!labelRels.includes('huge.json'));
  assert.ok(!labelRels.some((r) => r.startsWith('.git') || r.startsWith('node_modules')));

  // huge.json must not be versioned.
  const key = folderKey(data);
  const v1 = await createVersion(store, key, data, { kind: 'manual' });
  assert.ok(v1);
  assert.equal(v1.files, labelRels.length);

  // Truncation & abort signal.
  const smallScan = await scanFolder(data, { limit: 3 });
  assert.equal(smallScan.truncated, true);
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(scanFolder(data, { signal: ac.signal }), { name: 'AbortError' });
});

test('review status round-trip, returned log, 50-rel cap, broken last log line, and corrupt status.json recovery', async () => {
  const { store, data } = freshPair();
  const key = folderKey(data);

  assert.deepEqual(await readStatus(store, key), { items: {} });
  // 'unlabeled' is derived and never stored.
  await assert.rejects(
    setStatus(store, key, ['frame2.png'], /** @type {any} */ ('unlabeled')),
    { message: 'INVALID_STATUS' },
  );

  // Bulk update with 60 rels caps log entry rels at 50 while storing all 60.
  const many = Array.from({ length: 60 }, (_, i) => `img_${i}.png`);
  await setStatus(store, key, many, 'reviewed');
  const st1 = await readStatus(store, key);
  assert.equal(Object.keys(st1.items).length, 60);
  assert.equal(st1.items['img_0.png'].status, 'reviewed');
  assert.equal(st1.recovered, undefined);

  await setStatus(store, key, ['img_0.png'], 'approved');
  await setStatus(store, key, ['img_0.png'], 'draft', { returned: true });

  const st2 = await readStatus(store, key);
  assert.equal(st2.items['img_0.png'].status, 'draft');

  // Append a truncated/broken last line to log.jsonl and verify readLog skips it and returns newest first.
  appendFileSync(path.join(store, key, 'log.jsonl'), '{"at":"2026-12-09","type":"trunc');
  const log = await readLog(store, key);
  assert.equal(log.length, 3);
  assert.equal(log[0].type, 'returned');
  assert.equal(log[0].status, 'draft');
  assert.equal(log[1].type, 'status');
  assert.equal(log[1].status, 'approved');
  assert.equal(log[2].type, 'status');
  assert.equal(log[2].count, 60);
  assert.equal(/** @type {string[]} */ (log[2].rels).length, 50);

  // Corrupt status.json recovery.
  writeFileSync(path.join(store, key, 'status.json'), '<<<corrupt>>>');
  const rec1 = await readStatus(store, key);
  assert.deepEqual(rec1, { items: {}, recovered: true });
  assert.ok(readdirSync(path.join(store, key)).some((n) => n.startsWith('status.json.corrupt-')));
  const rec2 = await readStatus(store, key);
  assert.deepEqual(rec2, { items: {} });
});

test('versions deduplicate unchanged files, skip no-op auto versions, and diffVersion reports all change kinds', async () => {
  const { store, data } = freshPair();
  const key = folderKey(data);

  put(data, 'a.png', new Uint8Array([1, 2, 3]));
  put(data, 'a.json', '{"label":"cat"}\n');
  put(data, 'b.json', '{"label":"cat"}\n'); // identical content -> shared object
  put(data, 'labels/a.txt', '0 0.5 0.5 0.2 0.2\n');

  const v1 = await createVersion(store, key, data, { kind: 'manual', note: 'initial' });
  assert.ok(v1);
  assert.equal(v1.id, '000001');
  assert.equal(v1.files, 3);
  assert.equal(v1.added, 3);
  assert.equal(v1.changed, 0);
  assert.equal(v1.removed, 0);
  // a.json and b.json have identical content, so only 2 unique objects exist.
  assert.equal(countObjects(store, key), 2);

  // Auto version with no changes writes nothing and returns null.
  const noOpAuto = await createVersion(store, key, data, { kind: 'auto' });
  assert.equal(noOpAuto, null);
  assert.equal((await listVersions(store, key)).length, 1);

  // Modify a.json (same length! verify diffVersion catches same-size edits too), delete b.json, create c.json.
  put(data, 'a.json', '{"label":"dog"}\n');
  const future = new Date(Date.now() + 5000);
  utimesSync(path.join(data, 'a.json'), future, future);
  rmSync(path.join(data, 'b.json'));
  put(data, 'c.json', '{"label":"bird"}\n');

  const diff = await diffVersion(store, key, data, '000001');
  assert.deepEqual(diff, [
    { rel: 'a.json', change: 'modified' },
    { rel: 'b.json', change: 'deleted' },
    { rel: 'c.json', change: 'created' },
  ]);

  // Second version adds only 2 new objects (a.json + c.json); labels/a.txt is reused without new object.
  const v2 = await createVersion(store, key, data, { kind: 'auto' });
  assert.ok(v2);
  assert.equal(v2.id, '000002');
  assert.equal(v2.added, 1);
  assert.equal(v2.changed, 1);
  assert.equal(v2.removed, 1);
  assert.equal(countObjects(store, key), 4);

  const list = await listVersions(store, key);
  assert.deepEqual(list.map((v) => v.id), ['000002', '000001']);
});

test('restoreVersion supports full restore, selective restore, before-restore undo, tamper detection, and path/media jail', async () => {
  const { store, data, base } = freshPair();
  seedMiniDataset(data);
  const key = folderKey(data);

  const origImageBytes = readFileSync(path.join(data, 'frame2.png'));
  const origFrame2Json = readFileSync(path.join(data, 'frame2.json'), 'utf8');
  const origYolo = readFileSync(path.join(data, 'labels/frame2.txt'), 'utf8');

  const v1 = await createVersion(store, key, data, { kind: 'manual', note: 'v1' });
  assert.ok(v1);

  // Mutate labels after v1: modify frame2.json, delete labels/frame2.txt, add extra.json.
  const editedJson = '{"shapes":[{"label":"edited"}]}\n';
  put(data, 'frame2.json', editedJson);
  rmSync(path.join(data, 'labels/frame2.txt'));
  put(data, 'extra.json', '{"extra":true}\n');

  // Selective restore of only frame2.json: creates before-restore v2, leaves labels/frame2.txt deleted and extra.json intact.
  const sel = await restoreVersion(store, key, data, v1.id, { rels: ['frame2.json'] });
  assert.equal(sel.restored, 1);
  assert.equal(sel.deleted, 0);
  assert.equal(sel.backupId, '000002');
  assert.equal(readFileSync(path.join(data, 'frame2.json'), 'utf8'), origFrame2Json);
  assert.equal(existsSync(path.join(data, 'labels/frame2.txt')), false);
  assert.equal(existsSync(path.join(data, 'extra.json')), true);

  // Full restore of v1: restores deleted labels/frame2.txt and removes extra.json; media is untouched. Files that
  // already hold v1's bytes (frame2.json after the selective restore, and the rest) are not rewritten, so an editor
  // that has one open sees no change.
  const keptMtime = statSync(path.join(data, 'frame2.json')).mtimeMs;
  const full = await restoreVersion(store, key, data, v1.id);
  assert.equal(full.deleted, 1);
  assert.equal(full.restored, 1);
  assert.equal(statSync(path.join(data, 'frame2.json')).mtimeMs, keptMtime);
  assert.equal(full.backupId, '000003');
  assert.equal(readFileSync(path.join(data, 'labels/frame2.txt'), 'utf8'), origYolo);
  assert.equal(existsSync(path.join(data, 'extra.json')), false);
  assert.deepEqual(readFileSync(path.join(data, 'frame2.png')), origImageBytes);

  // Undo the very first restore by restoring backupId '000002' (pre-restore edited state).
  const undo = await restoreVersion(store, key, data, '000002');
  assert.ok(undo.backupId);
  assert.equal(readFileSync(path.join(data, 'frame2.json'), 'utf8'), editedJson);
  assert.equal(existsSync(path.join(data, 'labels/frame2.txt')), false);
  assert.equal(existsSync(path.join(data, 'extra.json')), true);

  // Path traversal and non-label (media) targets must be rejected before touching disk.
  await assert.rejects(
    restoreVersion(store, key, data, v1.id, { rels: ['../escape.json'] }),
    { message: 'VERSION_PATH_OUTSIDE' },
  );
  await assert.rejects(
    restoreVersion(store, key, data, v1.id, { rels: ['frame2.png'] }),
    { message: 'RESTORE_NOT_LABEL_FILE' },
  );
  await assert.rejects(
    restoreVersion(store, key, data, v1.id, { rels: ['docs/note.txt'] }),
    { message: 'RESTORE_NOT_LABEL_FILE' },
  );
  assert.equal(existsSync(path.join(base, 'escape.json')), false);

  // Symlink escape guard (if OS permits creating symlinks without elevation; skip symlink sub-check if EPERM).
  const outsideDir = path.join(base, 'outside');
  mkdirSync(outsideDir);
  let symlinkCreated = false;
  try {
    symlinkSync(outsideDir, path.join(data, 'linkdir'), 'junction');
    symlinkCreated = true;
  } catch {
    // Windows without Developer Mode may disallow symlinks; junctions normally work.
  }
  if (symlinkCreated) {
    await assert.rejects(
      restoreVersion(store, key, data, v1.id, { rels: ['linkdir/evil.json'] }),
      { message: 'VERSION_PATH_OUTSIDE' },
    );
    assert.equal(existsSync(path.join(outsideDir, 'evil.json')), false);
  }

  // Tampering with an object file must fail with VERSION_CORRUPT and not corrupt the dataset.
  const manifestRaw = JSON.parse(readFileSync(path.join(store, key, 'versions', '000001.json'), 'utf8'));
  const [sha] = manifestRaw.files['frame2.json'];
  const objFile = path.join(store, key, 'objects', sha.slice(0, 2), sha.slice(2));
  writeFileSync(objFile, '{"tampered":true}\n');
  await assert.rejects(
    restoreVersion(store, key, data, v1.id, { rels: ['frame2.json'] }),
    { message: 'VERSION_CORRUPT' },
  );
  assert.equal(readFileSync(path.join(data, 'frame2.json'), 'utf8'), editedJson);
});

test('pruneAuto removes oldest auto versions beyond keep, preserves manual/before-restore, and cleans unreferenced objects', async () => {
  const { store, data } = freshPair();
  const key = folderKey(data);

  put(data, 'a.json', '{"step":"manual-1"}\n');
  const m1 = await createVersion(store, key, data, { kind: 'manual', note: 'keep me' });
  assert.ok(m1);

  for (let i = 1; i <= 5; i++) {
    put(data, 'a.json', `{"step":"auto-${i}","pad":"${'x'.repeat(i)}"}\n`);
    const v = await createVersion(store, key, data, { kind: 'auto' });
    assert.ok(v);
  }

  // Trigger a before-restore version so we verify it is never pruned either.
  put(data, 'a.json', '{"step":"before-restore-state"}\n');
  const res = await restoreVersion(store, key, data, m1.id);
  assert.ok(res.backupId);

  // Before pruning: 1 manual + 5 auto + 1 before-restore = 7 versions, 7 distinct objects.
  assert.equal((await listVersions(store, key)).length, 7);
  assert.equal(countObjects(store, key), 7);

  const pruned = await pruneAuto(store, key, 2);
  assert.equal(pruned.prunedVersions, 3);
  assert.equal(pruned.prunedObjects, 3);

  const remaining = await listVersions(store, key);
  assert.equal(remaining.length, 4);
  assert.deepEqual(
    remaining.map((v) => `${v.id}:${v.kind}`),
    ['000007:before-restore', '000006:auto', '000005:auto', '000001:manual'],
  );
  assert.equal(countObjects(store, key), 4);
});

test('checkHealth and repair find/clean stale temps, skip young temps, and recover broken json/mask from newest valid version', async () => {
  const { store, data } = freshPair();
  const key = folderKey(data);

  put(data, 'img.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  const goodJson = '{"shapes":[{"label":"car"}]}\n';
  const goodMask = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  put(data, 'img.json', goodJson);
  put(data, 'img.png.mask.png', goodMask);
  put(data, 'bom.json', '\uFEFF{"bom":true}\n');
  await createVersion(store, key, data, { kind: 'manual', note: 'good' });

  // Create a newer version that accidentally captures broken JSON so repair must fall back to v1!
  put(data, 'img.json', '{"broken":');
  put(data, 'img.png.mask.png', new Uint8Array(0));
  put(data, 'never_good.json', '');
  await createVersion(store, key, data, { kind: 'manual', note: 'broken-snap' });

  // Create temp files: two stale (> 60s), one fresh (< 60s), one non-label temp.
  const now = Date.now();
  const oldDate = new Date(now - 120_000);
  const youngDate = new Date(now - 10_000);

  const stale1 = put(data, 'img.json.1234.tmp', 'partial');
  utimesSync(stale1, oldDate, oldDate);
  const stale2 = put(data, 'labels/a.txt.999.1700000000000.ab12cd.tmp', 'partial');
  utimesSync(stale2, oldDate, oldDate);
  const young = put(data, 'img.json.5678.tmp', 'saving-now');
  utimesSync(young, youngDate, youngDate);
  const nonLabelTmp = put(data, 'img.png.1234.tmp', 'not-a-label');
  utimesSync(nonLabelTmp, oldDate, oldDate);

  const health = await checkHealth(data, { now });
  assert.deepEqual(
    health.temps.map((t) => t.rel),
    ['img.json.1234.tmp', 'labels/a.txt.999.1700000000000.ab12cd.tmp'],
  );
  assert.deepEqual(health.broken, [
    { rel: 'img.json', reason: 'invalidJson' },
    { rel: 'img.png.mask.png', reason: 'empty' },
    { rel: 'never_good.json', reason: 'empty' },
  ]);

  // Pass even the young temp and non-label temp to repair: repair must re-check and NOT delete them!
  const rep = await repair(store, key, data, {
    temps: ['img.json.1234.tmp', 'labels/a.txt.999.1700000000000.ab12cd.tmp', 'img.json.5678.tmp', 'img.png.1234.tmp'],
    broken: ['img.json', 'img.png.mask.png', 'never_good.json'],
    now,
  });
  assert.equal(rep.deleted, 2);
  assert.equal(rep.restored, 2);
  assert.deepEqual(rep.unrecoverable, ['never_good.json']);

  assert.equal(existsSync(stale1), false);
  assert.equal(existsSync(stale2), false);
  assert.equal(existsSync(young), true);
  assert.equal(existsSync(nonLabelTmp), true);
  assert.equal(readFileSync(path.join(data, 'img.json'), 'utf8'), goodJson);
  assert.deepEqual(new Uint8Array(readFileSync(path.join(data, 'img.png.mask.png'))), goodMask);

  const log = await readLog(store, key);
  assert.equal(log[0].type, 'repair');
  assert.equal(log[0].deleted, 2);
  assert.equal(log[0].restored, 2);
});

test('per-key serialization keeps concurrent auto version and restore from interleaving', async () => {
  const { store, data } = freshPair();
  const key = folderKey(data);

  put(data, 'a.json', '{"v":1}\n');
  const v1 = await createVersion(store, key, data, { kind: 'manual' });
  assert.ok(v1);

  put(data, 'a.json', '{"v":2,"longer":true}\n');
  const [autoRes, restoreRes] = await Promise.all([
    createVersion(store, key, data, { kind: 'auto' }),
    restoreVersion(store, key, data, v1.id),
  ]);
  assert.ok(autoRes);
  assert.equal(autoRes.id, '000002');
  // Because auto version ran first and captured v2, restoreVersion's before-restore sees no change vs v2 (backupId null)
  // and cleanly restores v1!
  assert.equal(restoreRes.restored, 1);
  assert.equal(readFileSync(path.join(data, 'a.json'), 'utf8'), '{"v":1}\n');
});
