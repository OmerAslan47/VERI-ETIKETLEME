import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import { httpHook, stdioHook } from './prelabel.js';
import {
  checkTrajectoryEdit,
  checkVlmEdit,
  checkVlmPrediction,
  clampBbox,
  clampPoint,
  exportImageChat,
  exportTrajectories,
  listTrajectories,
  listVlmImages,
  MAX_STEPS,
  probeImageSize,
  readTrajectory,
  readTrajectoryReview,
  readVlmLabels,
  resolveStepImage,
  reviewLabelPath,
  toFlorenceBoxTokens,
  toOsAtlasBbox,
  toQwen25Coord,
  toQwen3Coord,
  validateVlmInfo,
  vlmLabelPath,
  writeTrajectoryReview,
  writeVlmLabels,
} from './vlm-agent.js';

/** Minimal valid RGB PNG of arbitrary width x height (no external tools required). @param {number} width @param {number} height */
function makePng(width, height) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  /** @param {Buffer} buf */
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  /** @param {string} type @param {Buffer} data */
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  // 1-row-per-scanline raw image data (filter 0 + 3 bytes * width per row)
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x++) {
      raw[y * stride + 1 + x * 3] = (x + y) & 0xff;
      raw[y * stride + 2 + x * 3] = 80;
      raw[y * stride + 3 + x * 3] = 160;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('vlm-agent core (stage 1)', () => {
  it('1. scans image folders with sidecar isolation (a.png, a.jpg, LabelMe a.json untouched, *.mask.png skipped)', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'vlm-scan-'));
    try {
      await mkdir(path.join(dir, 'sub'), { recursive: true });
      const png = makePng(64, 48);
      await writeFile(path.join(dir, 'img1.png'), png);
      await writeFile(path.join(dir, 'img2.png'), png);
      await writeFile(path.join(dir, 'img10.png'), png);
      await writeFile(path.join(dir, 'sub', 'nested.png'), png);
      await writeFile(path.join(dir, 'a.png'), png);
      await writeFile(path.join(dir, 'a.jpg'), png);
      await writeFile(path.join(dir, 'a.png.mask.png'), png);
      const labelmeContent = JSON.stringify({ version: '5.0', shapes: [{ label: 'cat', points: [[1, 1], [10, 10]] }] });
      await writeFile(path.join(dir, 'a.json'), labelmeContent, 'utf8');

      const { items, truncated } = await listVlmImages(dir);
      assert.equal(truncated, false);
      assert.deepEqual(
        items.map((x) => x.rel),
        ['a.jpg', 'a.png', 'img1.png', 'img2.png', 'img10.png', 'sub/nested.png'],
      );
      assert.equal(items.every((x) => !x.labeled), true);

      // Write sidecar for a.png only
      const edit = checkVlmEdit({
        stamp: null,
        width: 64,
        height: 48,
        caption: 'PNG image',
        regions: [{ id: 'r1', type: 'bbox', points: [[2, 4], [20, 30]], label: 'box', source: 'manual', review: 'accepted' }],
        messages: [],
      });
      await writeVlmLabels(path.join(dir, 'a.png'), edit);

      const rescan = await listVlmImages(dir);
      assert.equal(rescan.items.find((x) => x.rel === 'a.png')?.labeled, true);
      assert.equal(rescan.items.find((x) => x.rel === 'a.jpg')?.labeled, false);
      // LabelMe a.json is untouched
      assert.equal(await readFile(path.join(dir, 'a.json'), 'utf8'), labelmeContent);
      // a.jpg readVlmLabels does not read a.png.vlm.json or a.json
      const jpgRead = await readVlmLabels(path.join(dir, 'a.jpg'));
      assert.equal(jpgRead.stamp, null);
      assert.equal(jpgRead.regions.length, 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('2. conflict detection, foreign JSON protection, unknown field preservation, untouched empty image', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'vlm-safe-'));
    try {
      const img = path.join(dir, 'screen.png');
      await writeFile(img, makePng(128, 96));

      // Untouched empty edit creates no file
      const empty = checkVlmEdit({ stamp: null, width: 128, height: 96, caption: '', regions: [], messages: [] });
      const res0 = await writeVlmLabels(img, empty);
      assert.equal(res0.stamp, null);

      // Foreign JSON -> LABEL_INVALID, never overwritten
      const sidecar = vlmLabelPath(img);
      await writeFile(sidecar, '{"foo":1}', 'utf8');
      await assert.rejects(() => readVlmLabels(img), /LABEL_INVALID/);
      const edit1 = checkVlmEdit({
        stamp: null,
        width: 128,
        height: 96,
        caption: 'hello',
        regions: [],
        messages: [],
      });
      await assert.rejects(() => writeVlmLabels(img, edit1), /LABEL_INVALID/);
      assert.equal(await readFile(sidecar, 'utf8'), '{"foo":1}');

      // Valid sidecar with unknown root, region, and message fields
      await writeFile(
        sidecar,
        JSON.stringify({
          format: 'veri-etiketleme-vlm',
          version: 1,
          kind: 'image-chat',
          image: 'screen.png',
          width: 128,
          height: 96,
          caption: 'init',
          customRoot: { keep: 42 },
          regions: [
            { id: 'r1', type: 'bbox', points: [[10, 10], [50, 50]], label: 'btn', source: 'manual', review: 'accepted', extraReg: 'yes' },
          ],
          messages: [
            { id: 'm1', role: 'user', text: 'hi', regionIds: ['r1'], extraMsg: 99 },
          ],
        }),
        'utf8',
      );
      const read1 = await readVlmLabels(img, { width: 128, height: 96 });
      assert.ok(read1.stamp !== null);
      assert.equal(read1.regions.length, 1);
      assert.equal(read1.messages.length, 1);

      // External modification -> LABEL_CONFLICT
      const future = new Date(Date.now() + 5000);
      await utimes(sidecar, future, future);
      const edit2 = checkVlmEdit({
        stamp: read1.stamp,
        width: 128,
        height: 96,
        caption: 'updated',
        regions: read1.regions,
        messages: read1.messages,
      });
      await assert.rejects(() => writeVlmLabels(img, edit2), /LABEL_CONFLICT/);

      // Re-read and save preserves unknown fields
      const read2 = await readVlmLabels(img, { width: 128, height: 96 });
      const edit3 = checkVlmEdit({
        stamp: read2.stamp,
        width: 128,
        height: 96,
        caption: 'updated',
        regions: read2.regions,
        messages: read2.messages,
      });
      await writeVlmLabels(img, edit3);
      const saved = JSON.parse(await readFile(sidecar, 'utf8'));
      assert.equal(saved.caption, 'updated');
      assert.deepEqual(saved.customRoot, { keep: 42 });
      assert.equal(saved.regions[0].extraReg, 'yes');
      assert.equal(saved.messages[0].extraMsg, 99);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('3. coordinate conversion accuracy (1280x720, zero edge preserved, Qwen2.5, Qwen3, Florence-2, OS-Atlas)', () => {
    assert.deepEqual(clampBbox([-5, -1, 1300, 725], 1280, 720), [0, 0, 1280, 720]);
    assert.deepEqual(clampPoint([-10, 999], 1280, 720), [0, 720]);

    const box = /** @type {[number, number, number, number]} */ ([128, 144, 320, 216]);
    assert.deepEqual(
      [toQwen25Coord(box[0], 1280), toQwen25Coord(box[1], 720), toQwen25Coord(box[2], 1280), toQwen25Coord(box[3], 720)],
      [128, 144, 320, 216],
    );
    assert.deepEqual(
      [toQwen3Coord(box[0], 1280), toQwen3Coord(box[1], 720), toQwen3Coord(box[2], 1280), toQwen3Coord(box[3], 720)],
      [100, 200, 250, 300],
    );
    assert.equal(toFlorenceBoxTokens(box, 1280, 720), '<loc_100><loc_200><loc_250><loc_300>');
    assert.equal(toFlorenceBoxTokens([0, 0, 1280, 720], 1280, 720), '<loc_0><loc_0><loc_999><loc_999>');
    assert.deepEqual(toOsAtlasBbox(box, 1280, 720), [0.1, 0.2, 0.25, 0.3]);
  });

  it('4. trajectory listing, schema validation, path jail, review sidecar safety, and trajectory exports', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'vlm-traj-'));
    try {
      await mkdir(path.join(dir, 'shots'), { recursive: true });
      await writeFile(path.join(dir, 'shots', 's0.png'), makePng(800, 600));
      await writeFile(path.join(dir, 'shots', 's1.png'), makePng(800, 600));
      // Image + LabelMe file should be excluded from trajectory listing
      await writeFile(path.join(dir, 'photo.png'), makePng(32, 32));
      await writeFile(path.join(dir, 'photo.json'), '{"shapes":[]}', 'utf8');
      await writeFile(path.join(dir, 'photo.png.vlm.json'), '{}', 'utf8');

      const traj1 = {
        goal: 'Enable dark theme',
        customMeta: 'keep-me',
        steps: [
          { image: 'shots/s0.png', thought: 'Open settings', action: { type: 'click', point: [100, 120] }, stepTag: 'a' },
          { image: 'shots/s1.png', thought: 'Click save', action: { type: 'click', point: [700, 500], toolCall: { name: 'click', arguments: '{"x":700,"y":500}' }, toolResult: '{"ok":false}' } },
        ],
      };
      const traj1Raw = JSON.stringify(traj1, null, 2);
      const traj1Path = path.join(dir, 'ep1.json');
      await writeFile(traj1Path, traj1Raw, 'utf8');

      // Trajectory with escaping path -> TRAJ_IMAGE_OUTSIDE
      const badEscape = path.join(dir, 'escape.json');
      await writeFile(badEscape, JSON.stringify({ goal: 'bad', steps: [{ image: '../outside.png', action: { type: 'wait' } }] }), 'utf8');
      assert.throws(() => resolveStepImage(dir, badEscape, '../outside.png'), /TRAJ_IMAGE_OUTSIDE/);
      assert.throws(() => resolveStepImage(dir, badEscape, 'C:\\Windows\\win.ini'), /TRAJ_IMAGE_OUTSIDE/);
      assert.throws(() => resolveStepImage(dir, badEscape, '/etc/passwd'), /TRAJ_IMAGE_OUTSIDE/);
      await assert.rejects(() => readTrajectory(badEscape, dir), /TRAJ_IMAGE_OUTSIDE/);

      // Invalid schema -> TRAJ_INVALID
      const badSchema = path.join(dir, 'broken.json');
      await writeFile(badSchema, JSON.stringify({ foo: 'bar' }), 'utf8');
      await assert.rejects(() => readTrajectory(badSchema, dir), /TRAJ_INVALID/);

      // Exceeding MAX_STEPS -> TRAJ_INVALID
      const hugeTraj = path.join(dir, 'huge.json');
      await writeFile(
        hugeTraj,
        JSON.stringify({
          goal: 'huge',
          steps: Array.from({ length: MAX_STEPS + 1 }, () => ({ image: 'shots/s0.png', action: { type: 'wait' } })),
        }),
        'utf8',
      );
      await assert.rejects(() => readTrajectory(hugeTraj, dir), /TRAJ_INVALID/);

      const listed = await listTrajectories(dir);
      assert.deepEqual(
        listed.items.map((x) => x.rel),
        ['broken.json', 'ep1.json', 'escape.json', 'huge.json'],
      );

      // Read valid trajectory & probe step image
      const parsed = await readTrajectory(traj1Path, dir);
      assert.equal(parsed.goal, 'Enable dark theme');
      assert.equal(parsed.steps.length, 2);
      const sz = await probeImageSize(parsed.steps[0].imagePath);
      assert.deepEqual(sz, { width: 800, height: 600 });

      // Untouched review writes no file
      const rev0 = await readTrajectoryReview(traj1Path, parsed.steps.length);
      assert.equal(rev0.stamp, null);
      const noWrite = await writeTrajectoryReview(
        traj1Path,
        checkTrajectoryEdit({ stamp: null, steps: rev0.steps }, parsed.steps.length),
        parsed,
      );
      assert.equal(noWrite.stamp, null);

      // Save review with step 0 correct, step 1 incorrect + correctedAction
      const editGood = checkTrajectoryEdit(
        {
          stamp: null,
          steps: [
            { stepIndex: 0, verdict: 'correct', errorType: null, correctedAction: null, note: '' },
            {
              stepIndex: 1,
              verdict: 'incorrect',
              errorType: 'wrong_target',
              correctedAction: { type: 'click', point: [200, 150], bbox: [180, 130, 220, 170] },
              note: 'Save is top-left',
            },
          ],
        },
        2,
      );
      const savedRev = await writeTrajectoryReview(traj1Path, editGood, parsed);
      assert.ok(savedRev.stamp !== null);
      // Original trajectory file is byte-for-byte unchanged
      assert.equal(await readFile(traj1Path, 'utf8'), traj1Raw);
      const revDisk = JSON.parse(await readFile(reviewLabelPath(traj1Path), 'utf8'));
      assert.equal(revDisk.format, 'veri-etiketleme-vlm');
      assert.equal(revDisk.kind, 'trajectory-review');
      assert.equal(revDisk.steps[1].verdict, 'incorrect');
      assert.deepEqual(revDisk.steps[1].correctedAction.point, [200, 150]);

      // Export trajectories: 1 accepted (corrected), 1 rejected (incorrect w/o fix), 1 skipped (unsure)
      const outDir = path.join(dir, 'out-traj');
      const exp = await exportTrajectories(
        [
          { rel: 'ep1.json', goal: parsed.goal, extra: parsed.extra, steps: parsed.steps, reviewSteps: editGood.steps },
          {
            rel: 'ep2.json',
            goal: 'Reject me',
            steps: parsed.steps,
            reviewSteps: [
              { stepIndex: 0, verdict: 'correct', errorType: null, correctedAction: null, note: '' },
              { stepIndex: 1, verdict: 'incorrect', errorType: 'hallucination', correctedAction: null, note: 'wrong' },
            ],
          },
          {
            rel: 'ep3.json',
            goal: 'Skip me',
            steps: parsed.steps,
            reviewSteps: [
              { stepIndex: 0, verdict: 'correct', errorType: null, correctedAction: null, note: '' },
              { stepIndex: 1, verdict: 'unsure', errorType: null, correctedAction: null, note: '' },
            ],
          },
        ],
        outDir,
      );
      assert.equal(exp.exportedCount, 1);
      assert.equal(exp.rejectedCount, 1);
      assert.equal(exp.skippedCount, 1);
      assert.deepEqual(exp.written.sort(), ['rejected.jsonl', 'trajectories.jsonl']);

      const accLines = (await readFile(path.join(outDir, 'trajectories.jsonl'), 'utf8')).trim().split('\n');
      assert.equal(accLines.length, 1);
      const accObj = JSON.parse(accLines[0]);
      assert.equal(accObj.customMeta, 'keep-me');
      assert.equal(accObj.steps[0].stepTag, 'a');
      assert.deepEqual(accObj.steps[1].action.point, [200, 150]); // corrected replaced original

      const rejLines = (await readFile(path.join(outDir, 'rejected.jsonl'), 'utf8')).trim().split('\n');
      assert.equal(rejLines.length, 1);
      const rejObj = JSON.parse(rejLines[0]);
      assert.equal(rejObj.steps[1].verdict, 'incorrect');
      assert.equal(rejObj.steps[1].errorType, 'hallucination');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('5. image-chat exports (LLaVA, ShareGPT, OpenAI base64 & relative warning, Qwen2.5/3, Florence-2, OS-Atlas) with 0 pending leakage', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'vlm-exp-'));
    try {
      const imgFile = path.join(dir, 'screen_001.png');
      await writeFile(imgFile, makePng(1280, 720));

      const items = [
        {
          rel: 'screen_001.png',
          file: imgFile,
          width: 1280,
          height: 720,
          caption: 'Ayarlar penceresi',
          captionReview: /** @type {const} */ ('accepted'),
          regions: [
            { id: 'r1', type: /** @type {const} */ ('bbox'), points: /** @type {[number, number][]} */ ([[128, 144], [320, 216]]), label: 'Kaydet düğmesi', source: /** @type {const} */ ('manual'), review: /** @type {const} */ ('accepted') },
            { id: 'r2', type: /** @type {const} */ ('point'), points: /** @type {[number, number][]} */ ([[224, 180]]), label: 'Tıkla', source: /** @type {const} */ ('manual'), review: /** @type {const} */ ('accepted') },
            { id: 'r3', type: /** @type {const} */ ('bbox'), points: /** @type {[number, number][]} */ ([[10, 10], [50, 50]]), label: 'PENDING_SECRET', source: /** @type {const} */ ('auto'), review: /** @type {const} */ ('pending'), score: 0.7 },
          ],
          messages: [
            { id: 'm1', role: /** @type {const} */ ('user'), text: 'Kaydet nerede?', regionIds: [] },
            { id: 'm2', role: /** @type {const} */ ('assistant'), text: 'Sağ üstte [r1].', regionIds: ['r1'] },
            { id: 'm3', role: /** @type {const} */ ('assistant'), text: 'PENDING_MSG', regionIds: [], source: /** @type {const} */ ('auto'), review: /** @type {const} */ ('pending') },
          ],
        },
      ];

      const out1 = path.join(dir, 'export-b64');
      const res1 = await exportImageChat(items, out1, { embedImages: true });
      assert.equal(res1.exportedCount, 1);
      assert.equal(res1.pendingCount, 2);
      assert.deepEqual(res1.warnings, []);
      assert.deepEqual(res1.written.sort(), [
        'florence2.jsonl',
        'llava.json',
        'openai_chat.jsonl',
        'osatlas.json',
        'qwen25vl_grounding.jsonl',
        'qwen3vl_grounding.jsonl',
        'sharegpt.json',
      ]);

      // Verify zero pending leakage across every exported file
      for (const name of res1.written) {
        const text = await readFile(path.join(out1, name), 'utf8');
        assert.ok(!text.includes('PENDING_SECRET'), `pending region leaked into ${name}`);
        assert.ok(!text.includes('PENDING_MSG'), `pending message leaked into ${name}`);
      }

      // LLaVA: exactly 1 <image> token in first human turn
      const llava = JSON.parse(await readFile(path.join(out1, 'llava.json'), 'utf8'));
      assert.equal(llava.length, 1);
      assert.ok(llava[0].conversations[0].value.startsWith('<image>\n'));
      const imgTokenCount = llava[0].conversations
        .map((/** @type {{ value: string }} */ c) => (c.value.match(/<image>/g) || []).length)
        .reduce((/** @type {number} */ a, /** @type {number} */ b) => a + b, 0);
      assert.equal(imgTokenCount, 1);

      // ShareGPT: images.length === <image> token count
      const sharegpt = JSON.parse(await readFile(path.join(out1, 'sharegpt.json'), 'utf8'));
      assert.equal(sharegpt[0].images.length, 1);
      assert.ok(sharegpt[0].conversations[0].value.startsWith('<image>\n'));

      // OpenAI JSONL with base64 data URL
      const oaLine = JSON.parse((await readFile(path.join(out1, 'openai_chat.jsonl'), 'utf8')).trim());
      assert.ok(oaLine.messages[0].content[1].image_url.url.startsWith('data:image/png;base64,'));

      // Qwen2.5-VL & Qwen3-VL
      const q25 = JSON.parse((await readFile(path.join(out1, 'qwen25vl_grounding.jsonl'), 'utf8')).trim());
      assert.deepEqual(q25.annotations[0].bbox_2d, [128, 144, 320, 216]);
      assert.deepEqual(q25.annotations[1].point_2d, [224, 180]);
      const q3 = JSON.parse((await readFile(path.join(out1, 'qwen3vl_grounding.jsonl'), 'utf8')).trim());
      assert.deepEqual(q3.annotations[0].bbox_2d, [100, 200, 250, 300]);
      assert.deepEqual(q3.annotations[1].point_2d, [175, 250]);

      // Florence-2
      const flLines = (await readFile(path.join(out1, 'florence2.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(flLines[0].suffix, 'Kaydet düğmesi<loc_100><loc_200><loc_250><loc_300>');
      assert.equal(flLines[1].prefix, '<CAPTION>');

      // OS-Atlas
      const osa = JSON.parse(await readFile(path.join(out1, 'osatlas.json'), 'utf8'));
      assert.deepEqual(osa[0].bbox, [0.1, 0.2, 0.25, 0.3]);

      // OpenAI with embedImages: false -> relative path + warning
      const out2 = path.join(dir, 'export-rel');
      const res2 = await exportImageChat(items, out2, { formats: ['openai'], embedImages: false });
      assert.deepEqual(res2.warnings, ['OPENAI_RELATIVE_PATHS']);
      const oaRel = JSON.parse((await readFile(path.join(out2, 'openai_chat.jsonl'), 'utf8')).trim());
      assert.equal(oaRel.messages[0].content[1].image_url.url, 'screen_001.png');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('6. hook contract validation with real local HTTP server and real Python --stdio script', async () => {
    // Unit checks for validateVlmInfo & checkVlmPrediction
    assert.throws(() => validateVlmInfo({ schemaVersion: 1, modelId: 'm', modelVersion: '1', tasks: [] }), /HOOK_INVALID_RESPONSE/);
    assert.throws(() => validateVlmInfo({ schemaVersion: 1, modelId: 'm', modelVersion: '1', tasks: ['bbox'] }), /HOOK_INVALID_RESPONSE/);
    assert.throws(() => validateVlmInfo({ schemaVersion: 1, error: 'boom' }), /HOOK_ERROR:boom/);

    const info = validateVlmInfo({
      schemaVersion: 1,
      modelId: 'test-vlm',
      modelVersion: '0.1',
      tasks: ['caption', 'grounding', 'trajectory-judge'],
    });
    assert.deepEqual(info.tasks, ['caption', 'grounding', 'trajectory-judge']);

    // Real local HTTP server
    const server = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ schemaVersion: 1, modelId: 'http-vlm', modelVersion: '1.0', tasks: ['caption', 'grounding'] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/predict') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const parsed = JSON.parse(body);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              schemaVersion: 1,
              modelId: 'http-vlm',
              modelVersion: '1.0',
              caption: `cap:${parsed.task}`,
              regions: [
                { type: 'bbox', points: [[-5, 10], [50, 60]], label: 'ok', score: 0.9 },
                { type: 'bbox', points: [[10, 10]], label: 'bad-pts' }, // dropped
              ],
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
    const h = httpHook(`http://127.0.0.1:${addr.port}`, { validate: validateVlmInfo });
    try {
      const hInfo = await h.info();
      const rawReply = await h.predict(
        /** @type {any} */ ({ schemaVersion: 1, kind: 'vlm', itemId: 'a.png', imagePath: 'a.png', width: 100, height: 100, task: 'grounding' }),
      );
      const checked = checkVlmPrediction(rawReply, hInfo, { width: 100, height: 100 });
      assert.equal(checked.caption, 'cap:grounding');
      assert.equal(checked.regions.length, 1);
      assert.equal(checked.regions[0].source, 'auto');
      assert.equal(checked.regions[0].review, 'pending');
      assert.deepEqual(checked.regions[0].points, [[0, 10], [50, 60]]);
      assert.equal(checked.dropped, 1);
    } finally {
      h.close();
      await new Promise((resolve) => server.close(resolve));
    }

    // Real Python --stdio script
    const dir = await mkdtemp(path.join(tmpdir(), 'vlm-stdio-'));
    try {
      const script = path.join(dir, 'hook.py');
      await writeFile(
        script,
        [
          'import json, sys',
          'for line in sys.stdin:',
          '    req = json.loads(line)',
          '    if req.get("op") == "info":',
          '        print(json.dumps({"schemaVersion": 1, "modelId": "py-vlm", "modelVersion": "1.0", "tasks": ["vqa", "trajectory-judge"]}), flush=True)',
          '    elif req.get("op") == "predict":',
          '        print(json.dumps({"schemaVersion": 1, "modelId": "py-vlm", "modelVersion": "1.0", "answer": "yes", "stepVerdict": {"verdict": "incorrect", "reason": "missed", "score": 0.82}}), flush=True)',
        ].join('\n'),
        'utf8',
      );
      const sh = stdioHook({
        command: 'py',
        args: ['-3.12', '-u', script, '--stdio'],
        cwd: dir,
        validate: validateVlmInfo,
      });
      try {
        const sInfo = await sh.info();
        assert.equal(sInfo.modelId, 'py-vlm');
        const reply = await sh.predict(
          /** @type {any} */ ({ schemaVersion: 1, kind: 'vlm', itemId: 'ep1:0', imagePath: 's0.png', width: 100, height: 100, task: 'trajectory-judge' }),
        );
        const checked = checkVlmPrediction(reply, sInfo, { width: 100, height: 100 });
        assert.equal(checked.answer, 'yes');
        assert.deepEqual(checked.stepVerdict, { verdict: 'incorrect', reason: 'missed', score: 0.82 });
      } finally {
        sh.close();
      }

      // Invalid info reply closes the hook and rejects subsequent predict
      const badScript = path.join(dir, 'bad_hook.py');
      await writeFile(
        badScript,
        [
          'import json, sys',
          'for line in sys.stdin:',
          '    print(json.dumps({"schemaVersion": 1, "modelId": "x", "modelVersion": "1", "tasks": ["unknown"]}), flush=True)',
        ].join('\n'),
        'utf8',
      );
      const badHook = stdioHook({
        command: 'py',
        args: ['-3.12', '-u', badScript, '--stdio'],
        cwd: dir,
        validate: validateVlmInfo,
      });
      try {
        await assert.rejects(() => badHook.info(), /HOOK_INVALID_RESPONSE/);
        await assert.rejects(() => badHook.predict(/** @type {any} */ ({})), /HOOK_UNREACHABLE/);
      } finally {
        badHook.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 50 });
    }
  });
});
