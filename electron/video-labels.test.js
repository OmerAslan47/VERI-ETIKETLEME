// Node tests for electron/video-labels.js: boxAt/visibleRange, sidecar conflict/foreign/limits, and model hook contract.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { httpHook } from './prelabel.js';
import {
  FORMAT,
  LIMITS,
  boxAt,
  checkVideoEdit,
  checkVideoPrediction,
  folderVocabulary,
  readVideoLabels,
  trackStateAt,
  validateVideoInfo,
  videoLabelPath,
  visibleRange,
  writeVideoLabels,
} from './video-labels.js';

const root = mkdtempSync(path.join(tmpdir(), 'video-labels-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

const SAMPLE_META = {
  name: 'clip.mp4',
  frames: 100,
  fps: 25,
  width: 1280,
  height: 720,
  durationSec: 4,
  vfr: false,
};

test('boxAt and trackStateAt interpolate every frame including outside, re-entry, open-ended persistence, and single keyframe', () => {
  // Track with 4 keyframes: visible 10..19 -> linear interp 10..20, visible 20..29 (holds before outside),
  // outside at 30..39 -> re-entry visible at 40 (persists to end).
  const track = {
    keyframes: [
      { frame: 10, box: /** @type {[number, number, number, number]} */ ([0, 10, 100, 110]), outside: false, occluded: false },
      { frame: 20, box: /** @type {[number, number, number, number]} */ ([100, 110, 200, 210]), outside: false, occluded: true },
      { frame: 30, box: /** @type {[number, number, number, number]} */ ([999, 999, 1000, 1000]), outside: true, occluded: false },
      { frame: 40, box: /** @type {[number, number, number, number]} */ ([50, 60, 150, 160]), outside: false, occluded: false },
    ],
  };

  for (let f = 0; f <= 50; f++) {
    const box = boxAt(track, f);
    const state = trackStateAt(track, f);
    if (f < 10) {
      assert.equal(box, null, `frame ${f} before first keyframe must be null`);
      assert.equal(state, null);
    } else if (f <= 20) {
      const t = (f - 10) / 10;
      const expected = [100 * t, 10 + 100 * t, 100 + 100 * t, 110 + 100 * t];
      assert.ok(box, `frame ${f} should be visible`);
      for (let k = 0; k < 4; k++) assert.ok(Math.abs(box[k] - expected[k]) < 1e-9, `frame ${f} coord ${k}`);
      assert.equal(state?.occluded, f === 20);
      assert.equal(state?.keyframe, f === 10 || f === 20);
    } else if (f < 30) {
      // Between visible kf(20) and outside kf(30): holds kf(20) box (never drifts toward outside dummy box)
      assert.deepEqual(box, [100, 110, 200, 210], `frame ${f} before outside must hold prev box`);
      assert.equal(state?.occluded, true);
      assert.equal(state?.keyframe, false);
    } else if (f < 40) {
      // Outside at 30 hides 30..39 until re-entry at 40
      assert.equal(box, null, `frame ${f} during outside gap must be null`);
      assert.equal(state, null);
    } else {
      // After last visible keyframe at 40: persists to the end
      assert.deepEqual(box, [50, 60, 150, 160], `frame ${f} after last visible kf must persist`);
      assert.equal(state?.occluded, false);
      assert.equal(state?.keyframe, f === 40);
    }
  }

  // Track ending with outside: hidden after outside
  const closedTrack = {
    keyframes: [
      { frame: 5, box: /** @type {[number, number, number, number]} */ ([10, 10, 20, 20]), outside: false, occluded: false },
      { frame: 10, box: /** @type {[number, number, number, number]} */ ([30, 30, 40, 40]), outside: false, occluded: false },
      { frame: 15, box: /** @type {[number, number, number, number]} */ ([30, 30, 40, 40]), outside: true, occluded: false },
    ],
  };
  assert.deepEqual(boxAt(closedTrack, 7), [18, 18, 28, 28]);
  assert.deepEqual(boxAt(closedTrack, 14), [30, 30, 40, 40]);
  assert.equal(boxAt(closedTrack, 15), null);
  assert.equal(boxAt(closedTrack, 99), null);

  // Single-keyframe track: no division by zero
  const singleKf = {
    keyframes: [{ frame: 3, box: /** @type {[number, number, number, number]} */ ([1, 2, 3, 4]), outside: false, occluded: false }],
  };
  assert.equal(boxAt(singleKf, 2), null);
  assert.deepEqual(boxAt(singleKf, 3), [1, 2, 3, 4]);
  assert.deepEqual(boxAt(singleKf, 50), [1, 2, 3, 4]);

  // visibleRange
  assert.deepEqual(visibleRange(track, 50), {
    start: 10,
    end: 49,
    spans: [
      { start: 10, end: 29 },
      { start: 40, end: 49 },
    ],
    openEnded: true,
  });
  assert.deepEqual(visibleRange(closedTrack, 50), {
    start: 5,
    end: 14,
    spans: [{ start: 5, end: 14 }],
    openEnded: false,
  });
  assert.equal(
    visibleRange({ keyframes: [{ frame: 0, box: [0, 0, 10, 10], outside: true, occluded: false }] }, 50),
    null,
  );
});

test('sidecar round-trip preserves unknown fields, out-of-frame items, skips creating empty files, and avoids rewriting untouched files', async () => {
  const vid = path.join(root, 'match.mp4');
  const sidecar = videoLabelPath(vid);

  // Empty edit on unlabeled video creates no file
  const emptyEdit = checkVideoEdit({ stamp: null, videoLabels: [], segments: [], events: [], tracks: [] }, SAMPLE_META);
  const emptyRes = await writeVideoLabels(vid, emptyEdit);
  assert.equal(emptyRes.stamp, null);
  assert.equal(existsSync(sidecar), false);

  // Write real labels
  const edit1 = checkVideoEdit(
    {
      stamp: null,
      videoLabels: ['football'],
      segments: [{ id: 's1', label: 'run', start: 5, end: 20, note: 'fast', source: 'manual', review: 'accepted' }],
      events: [{ id: 'e1', label: 'goal', frame: 50, source: 'manual', review: 'accepted' }],
      tracks: [
        {
          id: 1,
          label: 'person',
          source: 'manual',
          review: 'accepted',
          keyframes: [
            { frame: 0, box: [10, 20, 100, 200], outside: false, occluded: false },
            { frame: 40, box: [50, 20, 140, 200], outside: false, occluded: true },
          ],
          actions: [{ id: 'a1', label: 'walk', start: 0, end: 30 }],
        },
      ],
    },
    SAMPLE_META,
  );
  const saved1 = await writeVideoLabels(vid, edit1);
  assert.ok(typeof saved1.stamp === 'string');

  // Rewriting identical content must NOT rewrite the file (check via mtime pinned back)
  const oldDate = new Date(Date.now() - 60_000);
  utimesSync(sidecar, oldDate, oldDate);
  const readUnchanged = await readVideoLabels(vid, 100);
  const mtimeBefore = statSync(sidecar).mtimeMs;
  const untouchedEdit = checkVideoEdit(
    {
      stamp: readUnchanged.stamp,
      videoLabels: readUnchanged.videoLabels,
      segments: readUnchanged.segments,
      events: readUnchanged.events,
      tracks: readUnchanged.tracks,
    },
    SAMPLE_META,
  );
  const savedUnchanged = await writeVideoLabels(vid, untouchedEdit);
  assert.equal(savedUnchanged.stamp, readUnchanged.stamp);
  assert.equal(statSync(sidecar).mtimeMs, mtimeBefore, 'untouched file must not be rewritten');

  // Inject unknown fields + out-of-frame items (for a shorter 30-frame view)
  const raw = JSON.parse(readFileSync(sidecar, 'utf8'));
  raw.customTop = { keep: true };
  raw.segments[0].customSeg = 42;
  raw.segments.push({ id: 's_oof', label: 'late', start: 60, end: 80, note: '', source: 'manual', review: 'accepted' });
  raw.tracks[0].customTrack = 'hello';
  raw.tracks[0].keyframes[0].customKf = 'kf-meta';
  writeFileSync(sidecar, JSON.stringify(raw, null, 2), 'utf8');

  // Read with shorter frameCount=30: s_oof and kf(40) are kept out-of-frame, not returned for editing
  const shortRead = await readVideoLabels(vid, 30);
  assert.equal(shortRead.segments.length, 1);
  assert.equal(shortRead.kept.segments, 1);
  assert.equal(shortRead.events.length, 0);
  assert.equal(shortRead.kept.events, 1);
  assert.equal(shortRead.tracks[0].keyframes.length, 1);
  assert.equal(shortRead.kept.keyframes, 1);
  assert.equal(shortRead.tracks[0].actions.length, 0);
  assert.equal(shortRead.kept.actions, 1);

  // Save edited in-range label: unknown fields and all out-of-frame entries must survive intact
  const shortMeta = { ...SAMPLE_META, frames: 30 };
  const shortEdit = checkVideoEdit(
    {
      stamp: shortRead.stamp,
      videoLabels: ['football', 'outdoor'],
      segments: [{ ...shortRead.segments[0], note: 'updated' }],
      events: [],
      tracks: shortRead.tracks,
    },
    shortMeta,
  );
  await writeVideoLabels(vid, shortEdit);
  const afterSave = JSON.parse(readFileSync(sidecar, 'utf8'));
  assert.deepEqual(afterSave.customTop, { keep: true });
  assert.equal(afterSave.segments.find((/** @type {any} */ s) => s.id === 's1').customSeg, 42);
  assert.equal(afterSave.segments.find((/** @type {any} */ s) => s.id === 's_oof').start, 60);
  assert.equal(afterSave.events.find((/** @type {any} */ e) => e.id === 'e1').frame, 50);
  assert.equal(afterSave.tracks[0].customTrack, 'hello');
  assert.equal(afterSave.tracks[0].keyframes[0].customKf, 'kf-meta');
  assert.deepEqual(
    afterSave.tracks[0].keyframes.map((/** @type {any} */ k) => k.frame),
    [0, 40],
  );
  assert.equal(afterSave.tracks[0].actions[0].id, 'a1');
});

test('sidecar rejects foreign JSON (LABEL_INVALID) and external edits (LABEL_CONFLICT)', async () => {
  const foreignVid = path.join(root, 'foreign.mp4');
  const foreignJson = videoLabelPath(foreignVid);
  writeFileSync(foreignJson, '{"otherTool": true, "items": [1,2,3]}', 'utf8');
  await assert.rejects(readVideoLabels(foreignVid, 100), { message: 'LABEL_INVALID' });
  const edit = checkVideoEdit({ stamp: null, videoLabels: ['x'], segments: [], events: [], tracks: [] }, SAMPLE_META);
  await assert.rejects(writeVideoLabels(foreignVid, edit), { message: 'LABEL_INVALID' });
  assert.equal(readFileSync(foreignJson, 'utf8'), '{"otherTool": true, "items": [1,2,3]}');

  // Broken JSON
  const brokenVid = path.join(root, 'broken.mp4');
  writeFileSync(videoLabelPath(brokenVid), '{not json', 'utf8');
  await assert.rejects(readVideoLabels(brokenVid, 100), { message: 'LABEL_INVALID' });

  // Conflict: external write changes size even if mtime is forced identical
  const confVid = path.join(root, 'conflict.mp4');
  const confJson = videoLabelPath(confVid);
  const first = await writeVideoLabels(
    confVid,
    checkVideoEdit({ stamp: null, videoLabels: ['a'], segments: [], events: [], tracks: [] }, SAMPLE_META),
  );
  const stBefore = statSync(confJson);
  const modified = JSON.parse(readFileSync(confJson, 'utf8'));
  modified.videoLabels = ['a', 'external-longer-label'];
  writeFileSync(confJson, JSON.stringify(modified, null, 2), 'utf8');
  utimesSync(confJson, stBefore.atime, stBefore.mtime); // same mtimeMs, different size!
  await assert.rejects(
    writeVideoLabels(
      confVid,
      checkVideoEdit({ stamp: first.stamp, videoLabels: ['b'], segments: [], events: [], tracks: [] }, SAMPLE_META),
    ),
    { message: 'LABEL_CONFLICT' },
  );
  // Disk keeps external edit
  assert.deepEqual(JSON.parse(readFileSync(confJson, 'utf8')).videoLabels, ['a', 'external-longer-label']);
});

test('checkVideoEdit enforces uniqueness, keyframe ordering, valid boxes, ranges, and size limits', () => {
  const base = { stamp: null, videoLabels: [], segments: [], events: [], tracks: [] };

  // Duplicate segment ids
  assert.throws(
    () =>
      checkVideoEdit(
        {
          ...base,
          segments: [
            { id: 's1', label: 'a', start: 0, end: 5, note: '', source: 'manual', review: 'accepted' },
            { id: 's1', label: 'b', start: 6, end: 10, note: '', source: 'manual', review: 'accepted' },
          ],
        },
        SAMPLE_META,
      ),
    { message: 'VIDEO_BAD_REQUEST' },
  );

  // start > end
  assert.throws(
    () =>
      checkVideoEdit(
        { ...base, segments: [{ id: 's1', label: 'a', start: 10, end: 5, note: '', source: 'manual', review: 'accepted' }] },
        SAMPLE_META,
      ),
    { message: 'VIDEO_BAD_REQUEST' },
  );

  // Duplicate event ids
  assert.throws(
    () =>
      checkVideoEdit(
        {
          ...base,
          events: [
            { id: 'e1', label: 'a', frame: 1, source: 'manual', review: 'accepted' },
            { id: 'e1', label: 'b', frame: 2, source: 'manual', review: 'accepted' },
          ],
        },
        SAMPLE_META,
      ),
    { message: 'VIDEO_BAD_REQUEST' },
  );

  // Track id must be positive integer and unique
  for (const badId of [0, -1, 1.5, '1']) {
    assert.throws(
      () =>
        checkVideoEdit(
          {
            ...base,
            tracks: [
              {
                id: badId,
                label: 'car',
                source: 'manual',
                review: 'accepted',
                keyframes: [{ frame: 0, box: [0, 0, 10, 10], outside: false, occluded: false }],
                actions: [],
              },
            ],
          },
          SAMPLE_META,
        ),
      { message: 'VIDEO_BAD_REQUEST' },
    );
  }

  // Unsorted or duplicate keyframes
  assert.throws(
    () =>
      checkVideoEdit(
        {
          ...base,
          tracks: [
            {
              id: 1,
              label: 'car',
              source: 'manual',
              review: 'accepted',
              keyframes: [
                { frame: 5, box: [0, 0, 10, 10], outside: false, occluded: false },
                { frame: 5, box: [1, 1, 11, 11], outside: false, occluded: false },
              ],
              actions: [],
            },
          ],
        },
        SAMPLE_META,
      ),
    { message: 'VIDEO_BAD_REQUEST' },
  );
  assert.throws(
    () =>
      checkVideoEdit(
        {
          ...base,
          tracks: [
            {
              id: 1,
              label: 'car',
              source: 'manual',
              review: 'accepted',
              keyframes: [
                { frame: 10, box: [0, 0, 10, 10], outside: false, occluded: false },
                { frame: 5, box: [1, 1, 11, 11], outside: false, occluded: false },
              ],
              actions: [],
            },
          ],
        },
        SAMPLE_META,
      ),
    { message: 'VIDEO_BAD_REQUEST' },
  );

  // Invalid boxes (inverted, NaN, Infinity)
  for (const badBox of [
    [10, 0, 10, 20],
    [0, 20, 10, 10],
    [NaN, 0, 10, 10],
    [0, 0, Infinity, 10],
  ]) {
    assert.throws(
      () =>
        checkVideoEdit(
          {
            ...base,
            tracks: [
              {
                id: 1,
                label: 'car',
                source: 'manual',
                review: 'accepted',
                keyframes: [{ frame: 0, box: badBox, outside: false, occluded: false }],
                actions: [],
              },
            ],
          },
          SAMPLE_META,
        ),
      { message: 'VIDEO_BAD_REQUEST' },
    );
  }

  // Limits: > 100k segments, > 10k tracks, > 1M keyframes
  const tooManySegments = new Array(LIMITS.MAX_SEGMENTS + 1);
  assert.throws(() => checkVideoEdit({ ...base, segments: tooManySegments }, SAMPLE_META), { message: 'VIDEO_BAD_REQUEST' });
  const tooManyTracks = new Array(LIMITS.MAX_TRACKS + 1);
  assert.throws(() => checkVideoEdit({ ...base, tracks: tooManyTracks }, SAMPLE_META), { message: 'VIDEO_BAD_REQUEST' });
  const hugeTrack = {
    id: 1,
    label: 'car',
    source: 'manual',
    review: 'accepted',
    keyframes: new Array(LIMITS.MAX_KEYFRAMES + 1),
    actions: [],
  };
  assert.throws(() => checkVideoEdit({ ...base, tracks: [hugeTrack] }, SAMPLE_META), { message: 'VIDEO_BAD_REQUEST' });
});

test('folderVocabulary aggregates labels across labeled files', async () => {
  const v1 = path.join(root, 'vocab1.mp4');
  await writeVideoLabels(
    v1,
    checkVideoEdit(
      {
        stamp: null,
        videoLabels: ['sports'],
        segments: [{ id: 's1', label: 'jump', start: 0, end: 5, note: '', source: 'manual', review: 'accepted' }],
        events: [{ id: 'e1', label: 'whistle', frame: 3, source: 'manual', review: 'accepted' }],
        tracks: [
          {
            id: 1,
            label: 'player',
            source: 'manual',
            review: 'accepted',
            keyframes: [{ frame: 0, box: [1, 1, 20, 20], outside: false, occluded: false }],
            actions: [{ id: 'a1', label: 'kick', start: 0, end: 5 }],
          },
        ],
      },
      SAMPLE_META,
    ),
  );
  const vocab = await folderVocabulary([{ file: v1, labeled: true }]);
  assert.deepEqual(vocab, {
    videoLabels: ['sports'],
    segmentLabels: ['jump'],
    eventLabels: ['whistle'],
    trackLabels: ['player'],
    actionLabels: ['kick'],
  });
});

test('model hook validation works over real local HTTP hook and forces review: pending on all suggestions', async () => {
  let receivedPath = '';
  const server = http.createServer((req, res) => {
    if (req.url === '/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          schemaVersion: 1,
          modelId: 'demo-tracker',
          modelVersion: '1.0',
          tasks: ['temporal-action', 'tracking'],
        }),
      );
      return;
    }
    if (req.url === '/predict') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const parsed = JSON.parse(body);
        receivedPath = parsed.videoPath;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            modelId: 'demo-tracker',
            modelVersion: '1.0',
            videoLabels: ['indoor'],
            segments: [
              { label: 'wave', start: 0, end: 10, review: 'accepted', source: 'manual', score: 0.9 },
              { label: 'bad-range', start: 200, end: 210 },
            ],
            events: [{ label: 'clap', frame: 5, review: 'accepted' }],
            tracks: [
              {
                id: 7,
                label: 'person',
                review: 'accepted',
                keyframes: [{ frame: 2, box: [-10, 5, 2000, 100], outside: false, occluded: false }],
                actions: [{ label: 'stand', start: 0, end: 10, review: 'accepted' }],
              },
              {
                id: 8,
                label: 'bad-track',
                keyframes: [{ frame: 2, box: [100, 100, 50, 50], outside: false, occluded: false }],
              },
            ],
          }),
        );
      });
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  try {
    const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
    const hook = httpHook(`http://127.0.0.1:${addr.port}`, { validate: validateVideoInfo });
    const info = /** @type {ReturnType<typeof validateVideoInfo>} */ (/** @type {unknown} */ (await hook.info()));
    assert.equal(info.modelId, 'demo-tracker');

    const reply = await hook.predict(
      /** @type {any} */ ({
        schemaVersion: 1,
        kind: 'video',
        videoId: 'clip.mp4',
        videoPath: path.join(root, 'clip.mp4'),
        frames: 100,
        fps: 25,
        width: 1280,
        height: 720,
        durationSec: 4,
        tasks: info.tasks,
      }),
    );
    assert.equal(receivedPath, path.join(root, 'clip.mp4'));
    const checked = checkVideoPrediction(reply, info, { frameCount: 100, width: 1280, height: 720 });
    assert.equal(checked.dropped, 2);
    assert.equal(checked.segments.length, 1);
    assert.equal(checked.segments[0].review, 'pending');
    assert.equal(checked.segments[0].source, 'auto');
    assert.equal(checked.events.length, 1);
    assert.equal(checked.events[0].review, 'pending');
    assert.equal(checked.tracks.length, 1);
    assert.equal(checked.tracks[0].review, 'pending');
    assert.equal(checked.tracks[0].source, 'auto');
    assert.deepEqual(checked.tracks[0].keyframes[0].box, [0, 5, 1280, 100]); // clamped to video bounds
    assert.equal(checked.tracks[0].actions[0].review, 'pending');
    assert.equal(checked.tracks[0].actions[0].source, 'auto');
    assert.equal(FORMAT, 'veri-etiketleme-video');
  } finally {
    server.close();
  }
});
