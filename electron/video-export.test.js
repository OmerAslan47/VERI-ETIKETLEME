// Node tests for electron/video-export.js: parses back every format in report 5.2, verifies VFR pts, pending exclusion,
// MOT 1-based frames, CVAT 1.1 XML well-formedness & keyframe-only output, AVA normalization, ActivityNet, and unique dir.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { exportVideoLabels } from './video-export.js';

const root = mkdtempSync(path.join(tmpdir(), 'video-export-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** Builds a synthetic VFR pts table: 10 frames @ 10 fps (0.0..0.9 s) + 30 frames @ 30 fps (1.0..1.9667 s) = 40 frames. */
function makeVfrPts() {
  const pts = new Float64Array(40);
  for (let i = 0; i < 10; i++) pts[i] = i * 0.1;
  for (let i = 0; i < 30; i++) pts[10 + i] = 1.0 + i / 30;
  return pts;
}

/** Builds a CFR 25 fps pts table with non-zero start_time = 2.0 s (50 frames = 2.0..3.96 s). */
function makeOffsetCfrPts() {
  const pts = new Float64Array(50);
  for (let i = 0; i < 50; i++) pts[i] = 2.0 + i * 0.04;
  return pts;
}

const hasPython = (() => {
  for (const [cmd, args] of [
    ['py', ['-3.12', '-c', 'import xml.etree.ElementTree']],
    ['python', ['-c', 'import xml.etree.ElementTree']],
  ]) {
    try {
      execFileSync(/** @type {string} */ (cmd), /** @type {string[]} */ (args), { stdio: 'ignore' });
      return { cmd: /** @type {string} */ (cmd), prefix: cmd === 'py' ? ['-3.12'] : [] };
    } catch {}
  }
  return null;
})();

test('exports all 7 formats accurately from pts, skips pending items, and never overwrites output dirs', async () => {
  const vfrPts = makeVfrPts();
  const cfrPts = makeOffsetCfrPts();

  /** @type {import('./video-export.js').VideoExportItem[]} */
  const items = [
    {
      rel: 'clip_vfr.mkv',
      video: { name: 'clip_vfr.mkv', frames: 40, fps: 30, width: 1000, height: 500, durationSec: 2, vfr: true },
      pts: vfrPts,
      videoLabels: ['street'],
      segments: [
        { id: 's1', label: 'walk', start: 2, end: 9, note: '', source: 'manual', review: 'accepted' },
        { id: 's2', label: 'talk, "loud"', start: 8, end: 15, note: '', source: 'manual', review: 'accepted' },
        { id: 's_pend', label: 'SECRET_PENDING_SEG', start: 0, end: 39, note: '', source: 'auto', review: 'pending' },
      ],
      events: [
        { id: 'e1', label: 'horn', frame: 10, source: 'manual', review: 'accepted' },
        { id: 'e_pend', label: 'SECRET_PENDING_EVT', frame: 5, source: 'auto', review: 'pending' },
      ],
      tracks: [
        {
          id: 1,
          label: 'person & "vip" <1>',
          source: 'manual',
          review: 'accepted',
          keyframes: [
            { frame: 0, box: [100, 50, 300, 250], outside: false, occluded: false },
            { frame: 10, box: [200, 100, 400, 300], outside: false, occluded: true },
            { frame: 20, box: [200, 100, 400, 300], outside: true, occluded: false },
          ],
          actions: [
            { id: 'a1', label: 'walking', start: 0, end: 15 },
            { id: 'a2', label: 'waving', start: 10, end: 15 },
            { id: 'a_pend', label: 'SECRET_PENDING_ACT', start: 0, end: 39, source: 'auto', review: 'pending' },
          ],
        },
        {
          // Single-keyframe open-ended track (must not divide by zero, counted in openEndedTracks)
          id: 2,
          label: 'car',
          source: 'manual',
          review: 'accepted',
          keyframes: [{ frame: 30, box: [500, 250, 900, 450], outside: false, occluded: false }],
          actions: [],
        },
        {
          id: 99,
          label: 'SECRET_PENDING_TRACK',
          source: 'auto',
          review: 'pending',
          keyframes: [{ frame: 0, box: [0, 0, 50, 50], outside: false, occluded: false }],
          actions: [{ id: 'pa', label: 'SECRET_PENDING_TRACK_ACT', start: 0, end: 10 }],
        },
      ],
    },
    {
      rel: 'sub/offset_cfr.mp4',
      video: { name: 'offset_cfr.mp4', frames: 50, fps: 25, width: 640, height: 480, durationSec: 2, vfr: false },
      pts: cfrPts,
      videoLabels: [],
      segments: [{ id: 's3', label: 'run', start: 0, end: 24, note: '', source: 'manual', review: 'accepted' }],
      events: [],
      tracks: [
        {
          id: 5,
          label: 'person',
          source: 'manual',
          review: 'accepted',
          keyframes: [{ frame: 0, box: [64, 48, 320, 240], outside: false, occluded: false }],
          actions: [{ id: 'a3', label: 'running', start: 0, end: 49 }],
        },
      ],
    },
  ];

  const out1 = await exportVideoLabels(items, root);
  assert.equal(path.basename(out1.dir), 'video-labels');
  assert.equal(out1.files, 2);
  assert.equal(out1.segments, 3);
  assert.equal(out1.events, 1);
  assert.equal(out1.tracks, 3);
  assert.equal(out1.pending, 4); // 1 seg + 1 evt + 1 track + 1 action
  assert.equal(out1.openEndedTracks, 2); // track 2 in clip_vfr + track 5 in offset_cfr

  // Second run must create video-labels-2 without overwriting video-labels
  const out2 = await exportVideoLabels(items, root);
  assert.equal(path.basename(out2.dir), 'video-labels-2');

  // Assert zero pending leakage across every written file
  for (const rel of out1.written) {
    const content = readFileSync(path.join(out1.dir, rel), 'utf8');
    assert.ok(!content.includes('SECRET_PENDING'), `pending item leaked into ${rel}`);
  }

  // 1. ActivityNet JSON
  const actNet = JSON.parse(readFileSync(path.join(out1.dir, 'activitynet.json'), 'utf8'));
  const vfrAnns = actNet.database['clip_vfr'].annotations;
  assert.equal(vfrAnns.length, 2);
  // s1: frames 2..9 in 10fps section -> pts[2] = 0.2, pts[9] + (pts[10]-pts[9]) = 0.9 + 0.1 = 1.0
  assert.ok(Math.abs(vfrAnns[0].segment[0] - 0.2) < 1e-6);
  assert.ok(Math.abs(vfrAnns[0].segment[1] - 1.0) < 1e-6);
  assert.equal(vfrAnns[0].label, 'walk');
  // s2: frames 8..15 spans VFR boundary -> pts[8] = 0.8, pts[15] + 1/30 = 1.0 + 6/30 = 1.2
  assert.ok(Math.abs(vfrAnns[1].segment[0] - 0.8) < 1e-6);
  assert.ok(Math.abs(vfrAnns[1].segment[1] - 1.2) < 1e-6);
  // offset_cfr: frames 0..24 -> pts[0] = 2.0, pts[24] + 0.04 = 3.0
  const offAnns = actNet.database['sub/offset_cfr'].annotations;
  assert.ok(Math.abs(offAnns[0].segment[0] - 2.0) < 1e-6);
  assert.ok(Math.abs(offAnns[0].segment[1] - 3.0) < 1e-6);

  // 2. Segment CSV & Events CSV
  const segCsvLines = readFileSync(path.join(out1.dir, 'segments.csv'), 'utf8').trim().split('\n');
  assert.equal(segCsvLines[0], 'video,label,start_frame,end_frame,start_sec,end_sec');
  assert.equal(segCsvLines.length, 4);
  assert.ok(segCsvLines[2].includes('"talk, ""loud"""'));
  const evtCsvLines = readFileSync(path.join(out1.dir, 'events.csv'), 'utf8').trim().split('\n');
  assert.equal(evtCsvLines[0], 'video,label,frame,sec');
  assert.equal(evtCsvLines.length, 2);
  assert.equal(evtCsvLines[1], 'clip_vfr,horn,10,1.000000');

  // 3. Per-frame label txt
  const pfLines = readFileSync(path.join(out1.dir, 'per-frame', 'clip_vfr.txt'), 'utf8').trim().split('\n');
  assert.equal(pfLines.length, 40);
  assert.equal(pfLines[0], 'background');
  assert.equal(pfLines[2], 'walk');
  assert.equal(pfLines[8], 'walk+talk, "loud"');
  assert.equal(pfLines[10], 'talk, "loud"');
  assert.equal(pfLines[16], 'background');

  // 4. MOTChallenge (1-based frames, interpolated boxes, visibility 0.5 when occluded)
  const motLabels = readFileSync(path.join(out1.dir, 'mot', 'clip_vfr', 'gt', 'labels.txt'), 'utf8').trim().split('\n');
  assert.deepEqual(motLabels, ['car', 'person & "vip" <1>']);
  const motGtLines = readFileSync(path.join(out1.dir, 'mot', 'clip_vfr', 'gt', 'gt.txt'), 'utf8').trim().split('\n');
  // Track 1 visible frames 0..19 (20 rows) + Track 2 visible frames 30..39 (10 rows) = 30 rows
  assert.equal(motGtLines.length, 30);
  // Frame 0 (1-based: 1): box [100, 50, 300, 250] -> x=100, y=50, w=200, h=200, cls=2, vis=1
  assert.equal(motGtLines[0], '1,1,100.00,50.00,200.00,200.00,1,2,1');
  // Frame 5 (1-based: 6): midpoint between [100,50,300,250] and [200,100,400,300] -> [150,75,350,275], w=200, h=200
  assert.equal(motGtLines[5], '6,1,150.00,75.00,200.00,200.00,1,2,1');
  // Frame 10 (1-based: 11): occluded=true -> vis=0.5
  assert.equal(motGtLines[10], '11,1,200.00,100.00,200.00,200.00,1,2,0.5');
  // Frame 30 (1-based: 31): track 2 car -> cls=1
  assert.equal(motGtLines[20], '31,2,500.00,250.00,400.00,200.00,1,1,1');
  const seqInfo = readFileSync(path.join(out1.dir, 'mot', 'clip_vfr', 'seqinfo.ini'), 'utf8');
  assert.ok(seqInfo.includes('seqLength=40'));
  assert.ok(seqInfo.includes('imWidth=1000'));
  assert.ok(seqInfo.includes('imHeight=500'));

  // 5. CVAT for video 1.1 XML (keyframes & outside frames only, keyframe="1", well-formed XML)
  const cvatPath = path.join(out1.dir, 'cvat', 'clip_vfr.xml');
  const cvatXml = readFileSync(cvatPath, 'utf8');
  assert.ok(cvatXml.includes('<version>1.1</version>'));
  assert.ok(cvatXml.includes('person &amp; &quot;vip&quot; &lt;1&gt;'));
  const boxMatches = [...cvatXml.matchAll(/<box\b[^>]*\/>/g)];
  assert.equal(boxMatches.length, 4); // 3 keyframes on track 1 (incl. outside) + 1 keyframe on track 2
  for (const m of boxMatches) assert.ok(m[0].includes('keyframe="1"'));
  if (hasPython) {
    const pyCheck = execFileSync(
      hasPython.cmd,
      [
        ...hasPython.prefix,
        '-c',
        `import sys, xml.etree.ElementTree as ET
root = ET.parse(sys.argv[1]).getroot()
assert root.find('version').text == '1.1'
tracks = root.findall('track')
assert len(tracks) == 2
assert tracks[0].attrib['label'] == 'person & "vip" <1>'
boxes = tracks[0].findall('box')
assert [int(b.attrib['frame']) for b in boxes] == [0, 10, 20]
assert [b.attrib['outside'] for b in boxes] == ['0', '0', '1']
assert all(b.attrib['keyframe'] == '1' for b in boxes)
print('XML_OK')`,
        cvatPath,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(pyCheck.trim(), 'XML_OK');
  }

  // 6. AVA CSV + label_map.pbtxt
  const pbtxt = readFileSync(path.join(out1.dir, 'ava', 'label_map.pbtxt'), 'utf8');
  assert.ok(pbtxt.includes('name: "running"\n  id: 1'));
  assert.ok(pbtxt.includes('name: "walking"\n  id: 2'));
  assert.ok(pbtxt.includes('name: "waving"\n  id: 3'));
  const avaLines = readFileSync(path.join(out1.dir, 'ava', 'ava.csv'), 'utf8').trim().split('\n');
  // clip_vfr integer seconds: t=0 (frame 0: walking), t=1 (frame 10: walking + waving) -> 3 rows
  // offset_cfr integer seconds: t=2 (frame 0: running), t=3 (frame 25: running) -> 2 rows
  assert.equal(avaLines.length, 5);
  assert.deepEqual(avaLines, [
    'clip_vfr,0,0.100,0.100,0.300,0.500,2,1',
    'clip_vfr,1,0.200,0.200,0.400,0.600,2,1',
    'clip_vfr,1,0.200,0.200,0.400,0.600,3,1',
    'sub/offset_cfr,2,0.100,0.100,0.500,0.500,1,5',
    'sub/offset_cfr,3,0.100,0.100,0.500,0.500,1,5',
  ]);
  for (const row of avaLines) {
    const cols = row.split(',');
    assert.equal(cols.length, 8);
    for (const c of cols.slice(2, 6)) {
      assert.match(c, /^\d\.\d{3}$/);
      const v = Number(c);
      assert.ok(v >= 0 && v <= 1);
    }
  }

  // 7. Per-frame JSONL
  const jsonlLines = readFileSync(path.join(out1.dir, 'per-frame-jsonl', 'clip_vfr.jsonl'), 'utf8').trim().split('\n');
  assert.equal(jsonlLines.length, 40);
  const frame10 = JSON.parse(jsonlLines[10]);
  assert.equal(frame10.frame, 10);
  assert.equal(frame10.sec, 1);
  assert.deepEqual(frame10.events, ['horn']);
  assert.deepEqual(frame10.objects, [
    { id: 1, label: 'person & "vip" <1>', box: [200, 100, 400, 300], occluded: true, actions: ['walking', 'waving'] },
  ]);
  const frame20 = JSON.parse(jsonlLines[20]);
  assert.deepEqual(frame20.objects, []); // track 1 is outside at frame 20
});
