// Tests for automatic pre-labeling hooks (electron/prelabel.js) with real images (ffmpeg),
// a real loopback HTTP server and a real Python 3.12 stdio subprocess (stdlib only).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { imageSize, readCoco } from './convert.js';
import { checkDetections, checkHookUrl, httpHook, runPrelabel, stdioHook, validateInfo } from './prelabel.js';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const hasPy312 = (() => {
  try {
    execFileSync('py', ['-3.12', '--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const skipFfmpeg = hasFfmpeg ? false : 'ffmpeg/ffprobe not on PATH';
const skipStdio = !hasFfmpeg ? 'ffmpeg/ffprobe not on PATH' : !hasPy312 ? 'py -3.12 not available' : false;
const skipPyOnly = hasPy312 ? false : 'py -3.12 not available';

const root = mkdtempSync(path.join(tmpdir(), 'prelabel-test-'));
const imagesDir = path.join(root, 'frames');
/** @type {Map<string, Buffer>} */
const originalBytes = new Map();
/** @type {Map<string, { width: number, height: number }>} */
const realSizes = new Map();

/** @param {string} file @param {string} size */
const makeImage = (file, size) =>
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=blue:s=${size}:d=1`, '-frames:v', '1', file]);

/** @param {Buffer} jpg */
function addExifOrientation6(jpg) {
  const tiff = Buffer.alloc(26);
  tiff.write('II', 0, 'latin1');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(6, 18);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2);
  return Buffer.concat([jpg.subarray(0, 2), Buffer.from([0xff, 0xe1]), length, payload, jpg.subarray(2)]);
}

/** Deterministic detections computed from image dimensions per test contract. @param {number} w @param {number} h */
function sampleDetections(w, h) {
  return [
    // In-bounds box above threshold 0.25 -> kept
    { className: 'person', score: 0.9, bbox: [4, 4, Math.floor(w / 2), Math.floor(h / 2)] },
    // Below threshold 0.25 -> belowThreshold (not a warning)
    { className: 'car', score: 0.1, bbox: [2, 2, 10, 10] },
    // Partly outside box + partly outside polygon -> clipped box + clamped polygon, kept
    {
      className: 'car',
      score: 0.8,
      bbox: [-10, -5, 25, 20],
      polygon: [-10, -5, 15, -5, 15, h + 10, -10, h + 10],
    },
    // Invalid score > 1 -> badScore warning, dropped
    { className: 'person', score: 1.5, bbox: [1, 1, 10, 10] },
    // Unknown class -> unknownClass warning, dropped
    { className: 'alien', score: 0.85, bbox: [1, 1, 10, 10] },
  ];
}

/** Starts a local HTTP hook server on 127.0.0.1:0 with a request counter. */
async function startHttpTestHook(
  /** @type {{ modelId?: string, modelVersion?: string, customHandler?: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void }} */ opts = {},
) {
  const modelId = opts.modelId ?? 'test-detector';
  const modelVersion = opts.modelVersion ?? '1.0.0';
  let infoCalls = 0;
  let predictCalls = 0;
  /** @type {string[]} */
  const predictedIds = [];

  const server = http.createServer((req, res) => {
    const chunks = /** @type {Buffer[]} */ ([]);
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (opts.customHandler) {
        opts.customHandler(req, res, body);
        return;
      }
      if (req.method === 'GET' && req.url === '/info') {
        infoCalls++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            modelId,
            modelVersion,
            runtime: 'node-test-http',
            tasks: ['bbox', 'polygon'],
            classes: ['person', 'car'],
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/predict') {
        predictCalls++;
        const payload = JSON.parse(body);
        predictedIds.push(payload.imageId);
        const raw = Buffer.from(payload.imageBase64, 'base64');
        const expectedBuf = originalBytes.get(payload.imageId);
        const expectedSize = realSizes.get(payload.imageId);
        if (
          !expectedBuf ||
          !expectedSize ||
          raw.byteLength !== expectedBuf.byteLength ||
          payload.width !== expectedSize.width ||
          payload.height !== expectedSize.height
        ) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ schemaVersion: 1, error: `image mismatch for ${payload.imageId}` }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            modelId,
            modelVersion,
            detections: sampleDetections(payload.width, payload.height),
          }),
        );
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ schemaVersion: 1, error: 'not found' }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    get infoCalls() {
      return infoCalls;
    },
    get predictCalls() {
      return predictCalls;
    },
    predictedIds,
    resetCounters() {
      infoCalls = 0;
      predictCalls = 0;
      predictedIds.length = 0;
    },
    close: () => new Promise((resolve) => server.close(() => resolve(undefined))),
  };
}

/** Writes the stdlib-only Python stdio test hook into dir and returns its path. @param {string} dir @param {string} countFile */
function writePythonStdioHook(dir, countFile) {
  const scriptPath = path.join(dir, 'test_hook.py');
  const script = `import base64, json, os, struct, sys

IMAGES_DIR = ${JSON.stringify(imagesDir)}
COUNT_FILE = ${JSON.stringify(countFile)}

def exif_turned(tiff):
    try:
        le = tiff[:2] == b'II'
        endian = '<' if le else '>'
        ifd = struct.unpack(endian + 'I', tiff[4:8])[0]
        n = struct.unpack(endian + 'H', tiff[ifd:ifd+2])[0]
        for i in range(n):
            off = ifd + 2 + i * 12
            tag = struct.unpack(endian + 'H', tiff[off:off+2])[0]
            if tag == 0x0112:
                return struct.unpack(endian + 'H', tiff[off+8:off+10])[0] >= 5
    except Exception:
        pass
    return False

def image_dims(data):
    if data[:8] == b'\\x89PNG\\r\\n\\x1a\\n':
        return struct.unpack('>II', data[16:24])
    if data[:2] == b'BM':
        w, h = struct.unpack('<ii', data[18:26])
        return w, abs(h)
    if data[:2] == b'\\xff\\xd8':
        pos = 2
        turned = False
        while pos + 4 <= len(data):
            if data[pos] != 0xff:
                break
            marker = data[pos + 1]
            if marker == 0xff:
                pos += 1
                continue
            length = struct.unpack('>H', data[pos+2:pos+4])[0]
            if 0xc0 <= marker <= 0xcf and marker not in (0xc4, 0xc8, 0xcc):
                h, w = struct.unpack('>HH', data[pos+5:pos+9])
                return (h, w) if turned else (w, h)
            if marker == 0xe1 and data[pos+4:pos+10] == b'Exif\\x00\\x00':
                turned = exif_turned(data[pos+10:pos+2+length])
            pos += 2 + length
    return None

assert '--stdio' in sys.argv, 'missing --stdio'

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req = json.loads(line)
    op = req.get('op')
    if op == 'info':
        reply = {
            'schemaVersion': 1,
            'modelId': 'test-detector',
            'modelVersion': '1.0.0',
            'runtime': 'python-stdio-test',
            'tasks': ['bbox', 'polygon'],
            'classes': ['person', 'car'],
        }
    elif op == 'predict':
        with open(COUNT_FILE, 'a', encoding='utf-8') as cf:
            cf.write(req['imageId'] + '\\n')
        raw = base64.b64decode(req['imageBase64'])
        real_path = os.path.join(IMAGES_DIR, *req['imageId'].split('/'))
        dims = image_dims(raw)
        if not os.path.isfile(real_path) or len(raw) != os.path.getsize(real_path) or dims != (req['width'], req['height']):
            reply = {'schemaVersion': 1, 'error': f"image mismatch for {req['imageId']}"}
        else:
            w, h = dims
            reply = {
                'schemaVersion': 1,
                'modelId': 'test-detector',
                'modelVersion': '1.0.0',
                'detections': [
                    {'className': 'person', 'score': 0.9, 'bbox': [4, 4, w // 2, h // 2]},
                    {'className': 'car', 'score': 0.1, 'bbox': [2, 2, 10, 10]},
                    {
                        'className': 'car',
                        'score': 0.8,
                        'bbox': [-10, -5, 25, 20],
                        'polygon': [-10, -5, 15, -5, 15, h + 10, -10, h + 10],
                    },
                    {'className': 'person', 'score': 1.5, 'bbox': [1, 1, 10, 10]},
                    {'className': 'alien', 'score': 0.85, 'bbox': [1, 1, 10, 10]},
                ],
            }
    else:
        reply = {'schemaVersion': 1, 'error': f'unknown op: {op}'}
    sys.stdout.write(json.dumps(reply) + '\\n')
    sys.stdout.flush()
`;
  writeFileSync(scriptPath, script, 'utf8');
  return scriptPath;
}

/** Asserts all 5 input images in imagesDir are byte-identical to their snapshots taken before tests. */
function assertInputsUnchanged() {
  for (const [rel, expected] of originalBytes.entries()) {
    const actual = readFileSync(path.join(imagesDir, ...rel.split('/')));
    assert.ok(actual.equals(expected), `input file changed: ${rel}`);
  }
}

before(async () => {
  mkdirSync(path.join(imagesDir, 'sub'), { recursive: true });
  if (!hasFfmpeg) return;
  const specs = [
    ['a.png', '64x48'],
    ['b.jpg', '80x60'],
    ['c.bmp', '32x24'],
    ['sub/d.png', '48x36'],
  ];
  for (const [rel, size] of specs) {
    makeImage(path.join(imagesDir, ...rel.split('/')), size);
  }
  const jpg = readFileSync(path.join(imagesDir, 'b.jpg'));
  writeFileSync(path.join(imagesDir, 'sub', 'e_exif.jpg'), addExifOrientation6(jpg));

  const allRels = ['a.png', 'b.jpg', 'c.bmp', 'sub/d.png', 'sub/e_exif.jpg'];
  for (const rel of allRels) {
    const full = path.join(imagesDir, ...rel.split('/'));
    originalBytes.set(rel, readFileSync(full));
    const size = await imageSize(full);
    assert.ok(size, `imageSize failed for ${rel}`);
    realSizes.set(rel, size);
  }
  assert.deepEqual(realSizes.get('sub/e_exif.jpg'), { width: 60, height: 80 });
});

after(() => rmSync(root, { recursive: true, force: true }));

test('checkHookUrl accepts valid loopback HTTP origins and rejects everything else', () => {
  assert.equal(checkHookUrl('http://127.0.0.1:8765'), 'http://127.0.0.1:8765');
  assert.equal(checkHookUrl('http://127.0.0.1:8765/'), 'http://127.0.0.1:8765');
  assert.equal(checkHookUrl('http://localhost:80'), 'http://localhost:80');
  assert.equal(checkHookUrl('  HTTP://LOCALHOST:5000/ '), 'http://localhost:5000');
  assert.equal(checkHookUrl('http://[::1]:65535/'), 'http://[::1]:65535');

  const bad = [
    'https://127.0.0.1:8765',
    'http://192.168.1.5:8765',
    'http://example.com:8765',
    'http://127.0.0.2:8765',
    'http://127.0.0.1',
    'http://localhost/',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'http://127.0.0.1:8765/predict',
    'http://user:pass@127.0.0.1:8765',
    'http://user@127.0.0.1:8765',
    'http://127.0.0.1:8765/?a=1',
    'http://127.0.0.1:8765/#frag',
    'http://127.0.0.1:8765?',
    'http://127.0.0.1:8765#',
    '',
    'not a url',
  ];
  for (const url of bad) {
    assert.throws(() => checkHookUrl(url), /HOOK_URL_INVALID/, `should reject ${url}`);
  }
  assert.throws(() => checkHookUrl(null), /HOOK_URL_INVALID/);
});

test('validateInfo normalizes valid info, rejects malformed info, and maps error replies', () => {
  const valid = validateInfo({
    schemaVersion: 1,
    modelId: 'yolo11n',
    modelVersion: '1.0',
    runtime: 'onnxruntime',
    tasks: ['polygon', 'bbox'],
    classes: ['person', 'car'],
  });
  assert.deepEqual(valid, {
    schemaVersion: 1,
    modelId: 'yolo11n',
    modelVersion: '1.0',
    runtime: 'onnxruntime',
    tasks: ['bbox', 'polygon'],
    classes: ['person', 'car'],
  });

  assert.throws(
    () => validateInfo({ schemaVersion: 1, error: 'model missing' }),
    /^Error: HOOK_ERROR:model missing$/,
  );

  const invalid = [
    null,
    [],
    { schemaVersion: 2, modelId: 'a', modelVersion: '1', tasks: ['bbox'], classes: ['a'] },
    { schemaVersion: 1, modelId: '', modelVersion: '1', tasks: ['bbox'], classes: ['a'] },
    { schemaVersion: 1, modelId: 'a'.repeat(201), modelVersion: '1', tasks: ['bbox'], classes: ['a'] },
    { schemaVersion: 1, modelId: 'a', modelVersion: ' ', tasks: ['bbox'], classes: ['a'] },
    { schemaVersion: 1, modelId: 'a', modelVersion: '1', runtime: 42, tasks: ['bbox'], classes: ['a'] },
    { schemaVersion: 1, modelId: 'a', modelVersion: '1', tasks: [], classes: ['a'] },
    { schemaVersion: 1, modelId: 'a', modelVersion: '1', tasks: ['polygon'], classes: ['a'] },
    { schemaVersion: 1, modelId: 'a', modelVersion: '1', tasks: ['bbox', 'obb'], classes: ['a'] },
    { schemaVersion: 1, modelId: 'a', modelVersion: '1', tasks: ['bbox'], classes: [] },
    { schemaVersion: 1, modelId: 'a', modelVersion: '1', tasks: ['bbox'], classes: ['a', 'a'] },
    { schemaVersion: 1, modelId: 'a', modelVersion: '1', tasks: ['bbox'], classes: ['   '] },
    { schemaVersion: 1, modelId: 'a', modelVersion: '1', tasks: ['bbox'], classes: ['x'.repeat(257)] },
  ];
  for (const sample of invalid) {
    assert.throws(() => validateInfo(sample), /HOOK_INVALID_RESPONSE/);
  }
});

test('checkDetections validates headers, clips boxes, clamps/strips polygons and counts warnings', () => {
  const info = validateInfo({
    schemaVersion: 1,
    modelId: 'm1',
    modelVersion: 'v1',
    tasks: ['bbox', 'polygon'],
    classes: ['person', 'car'],
  });
  const req = { width: 100, height: 80, threshold: 0.3 };

  // Model change mid-run must fail with HOOK_INVALID_RESPONSE
  assert.throws(
    () => checkDetections({ schemaVersion: 1, modelId: 'm2', modelVersion: 'v1', detections: [] }, info, req),
    /HOOK_INVALID_RESPONSE/,
  );
  assert.throws(
    () => checkDetections({ schemaVersion: 1, modelId: 'm1', modelVersion: 'v2', detections: [] }, info, req),
    /HOOK_INVALID_RESPONSE/,
  );
  assert.throws(
    () => checkDetections({ schemaVersion: 1, error: 'oom' }, info, req),
    /^Error: HOOK_ERROR:oom$/,
  );

  const res = checkDetections(
    {
      schemaVersion: 1,
      modelId: 'm1',
      modelVersion: 'v1',
      detections: [
        { className: 'person', score: 0.9, bbox: [-5, 10, 25, 20], polygon: [0, 10, 20] }, // badPolygon, box kept
        { className: 'car', score: 0.7, bbox: [120, 10, 20, 20] }, // completely outside -> badBox
        { className: 'car', score: 0.7, bbox: [10, 10, 0, 20] }, // w == 0 -> badBox
        { className: 'car', score: 0.2, bbox: [10, 10, 20, 20] }, // below threshold
        { className: 'car', score: -0.1, bbox: [10, 10, 20, 20] }, // badScore
        { className: 'unknown', score: 0.9, bbox: [10, 10, 20, 20] }, // unknownClass
      ],
    },
    info,
    req,
  );
  assert.equal(res.detections.length, 1);
  assert.deepEqual(res.detections[0], {
    className: 'person',
    score: 0.9,
    bbox: [0, 10, 20, 20],
    source: 'auto',
    reviewStatus: 'pending',
  });
  assert.equal(res.belowThreshold, 1);
  assert.deepEqual(res.warnings, { unknownClass: 1, badScore: 1, badBox: 2, badPolygon: 1 });
});

test('HTTP hook: info, full run with subfolder & EXIF, COCO readback, and inputs untouched', { skip: skipFfmpeg }, async () => {
  const srv = await startHttpTestHook();
  const outParent = mkdtempSync(path.join(root, 'http-full-'));
  try {
    const hook = httpHook(srv.origin);
    const info = await hook.info();
    assert.equal(srv.infoCalls, 1);
    assert.equal(info.modelId, 'test-detector');
    assert.deepEqual(info.classes, ['person', 'car']);

    const progress = /** @type {[number, number][]} */ ([]);
    const res = await runPrelabel({
      hook,
      info,
      sourceDir: imagesDir,
      outputParent: outParent,
      threshold: 0.25,
      resume: true,
      onProgress: (done, total) => progress.push([done, total]),
    });

    assert.equal(srv.predictCalls, 5);
    assert.equal(res.resumed, false);
    assert.equal(res.skipped, 0);
    assert.equal(res.images, 5);
    assert.equal(res.detections, 10);
    assert.equal(res.belowThreshold, 5);
    assert.equal(res.total, 5);
    assert.deepEqual(res.warnings, { noSize: 0, unknownClass: 5, badScore: 5, badBox: 0, badPolygon: 0, hookError: 0 });
    assert.equal(res.hookErrorDetail, '');
    assert.equal(res.outDir, path.join(outParent, 'frames_prelabels'));
    assert.deepEqual(progress[progress.length - 1], [5, 5]);

    const lines = readFileSync(path.join(res.outDir, 'prelabels.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.equal(lines.length, 5);
    assert.deepEqual(
      lines.map((l) => l.imageId),
      ['a.png', 'b.jpg', 'c.bmp', 'sub/d.png', 'sub/e_exif.jpg'],
    );
    // Verify clipping & clamping on a.png (64x48)
    const aRec = lines[0];
    assert.equal(aRec.width, 64);
    assert.equal(aRec.height, 48);
    assert.deepEqual(aRec.detections[0], {
      className: 'person',
      score: 0.9,
      bbox: [4, 4, 32, 24],
      source: 'auto',
      reviewStatus: 'pending',
    });
    assert.deepEqual(aRec.detections[1], {
      className: 'car',
      score: 0.8,
      bbox: [0, 0, 15, 15],
      polygon: [0, 0, 15, 0, 15, 48, 0, 48],
      source: 'auto',
      reviewStatus: 'pending',
    });

    // Verify EXIF-rotated image dimensions in JSONL & COCO
    const exifRec = lines[4];
    assert.equal(exifRec.width, 60);
    assert.equal(exifRec.height, 80);

    // Verify scored COCO JSON structure & readCoco compatibility
    const cocoPath = path.join(res.outDir, 'prelabels_coco.json');
    const rawCoco = JSON.parse(readFileSync(cocoPath, 'utf8'));
    assert.deepEqual(rawCoco.info, {
      description: 'VERI-ETIKETLEME prelabels',
      model_id: 'test-detector',
      model_version: '1.0.0',
      threshold: 0.25,
    });
    assert.equal(rawCoco.annotations.length, 10);
    assert.equal(rawCoco.annotations[0].score, 0.9);
    assert.equal(rawCoco.annotations[0].source, 'auto');
    assert.equal(rawCoco.annotations[0].review_status, 'pending');
    assert.equal(rawCoco.annotations[0].model_id, 'test-detector');
    assert.equal(rawCoco.annotations[0].model_version, '1.0.0');

    const dataset = await readCoco(cocoPath);
    assert.deepEqual(dataset.categories, ['person', 'car']);
    assert.equal(dataset.images.length, 5);
    assert.equal(
      dataset.images.reduce((sum, im) => sum + im.objects.length, 0),
      10,
    );
    assert.ok(Object.values(dataset.warnings).every((v) => v === 0));

    assertInputsUnchanged();
    hook.close();
  } finally {
    await srv.close();
  }
});

test('HTTP hook: stop after 2 of 5, resume asks only 3 remaining, different threshold makes -2, truncated line re-asked', { skip: skipFfmpeg }, async () => {
  const srv = await startHttpTestHook();
  const outParent = mkdtempSync(path.join(root, 'http-resume-'));
  try {
    const hook = httpHook(srv.origin);
    const info = await hook.info();

    // 1. Stop after 2 of 5 images
    const ac = new AbortController();
    await assert.rejects(
      () =>
        runPrelabel({
          hook,
          info,
          sourceDir: imagesDir,
          outputParent: outParent,
          threshold: 0.25,
          resume: true,
          signal: ac.signal,
          onProgress: (done) => {
            if (done === 2) ac.abort();
          },
        }),
      /CANCELLED/,
    );
    assert.equal(srv.predictCalls, 2);
    const dir1 = path.join(outParent, 'frames_prelabels');
    const jsonl1 = path.join(dir1, 'prelabels.jsonl');
    const coco1 = path.join(dir1, 'prelabels_coco.json');
    assert.equal(readFileSync(jsonl1, 'utf8').trim().split('\n').length, 2);
    const partialDs = await readCoco(coco1);
    assert.equal(partialDs.images.length, 2);

    // 2. Resumed run asks ONLY the 3 remaining images
    srv.resetCounters();
    const resumed = await runPrelabel({
      hook,
      info,
      sourceDir: imagesDir,
      outputParent: outParent,
      threshold: 0.25,
      resume: true,
    });
    assert.equal(srv.predictCalls, 3);
    assert.deepEqual(srv.predictedIds, ['c.bmp', 'sub/d.png', 'sub/e_exif.jpg']);
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.skipped, 2);
    assert.equal(resumed.images, 3);
    assert.equal(resumed.total, 5);
    assert.equal(resumed.outDir, dir1);
    assert.equal(readFileSync(jsonl1, 'utf8').trim().split('\n').length, 5);
    assert.equal((await readCoco(coco1)).images.length, 5);

    // 3. Resume with a different threshold writes into a new -2 folder
    srv.resetCounters();
    const diffThreshold = await runPrelabel({
      hook,
      info,
      sourceDir: imagesDir,
      outputParent: outParent,
      threshold: 0.5,
      resume: true,
    });
    assert.equal(srv.predictCalls, 5);
    assert.equal(diffThreshold.resumed, false);
    assert.equal(diffThreshold.skipped, 0);
    assert.equal(diffThreshold.outDir, path.join(outParent, 'frames_prelabels-2'));

    // 4. Truncated last line is cut off and that image is asked again
    const truncParent = mkdtempSync(path.join(root, 'http-trunc-'));
    const truncDir = path.join(truncParent, 'frames_prelabels');
    mkdirSync(truncDir, { recursive: true });
    const allLines = readFileSync(jsonl1, 'utf8').trim().split('\n');
    const threeLines = `${allLines.slice(0, 3).join('\n')}\n`;
    const truncJsonl = path.join(truncDir, 'prelabels.jsonl');
    writeFileSync(truncJsonl, threeLines, 'utf8');
    // Cut 15 bytes off the end of line 3 (removes '\n' and truncates JSON of c.bmp)
    truncateSync(truncJsonl, statSync(truncJsonl).size - 15);

    srv.resetCounters();
    const afterTrunc = await runPrelabel({
      hook,
      info,
      sourceDir: imagesDir,
      outputParent: truncParent,
      threshold: 0.25,
      resume: true,
    });
    assert.equal(afterTrunc.resumed, true);
    assert.equal(afterTrunc.skipped, 2);
    assert.equal(afterTrunc.images, 3);
    assert.equal(afterTrunc.total, 5);
    assert.equal(srv.predictCalls, 3);
    assert.deepEqual(srv.predictedIds, ['c.bmp', 'sub/d.png', 'sub/e_exif.jpg']);
    assert.equal(readFileSync(truncJsonl, 'utf8').trim().split('\n').length, 5);
    assert.equal((await readCoco(path.join(truncDir, 'prelabels_coco.json'))).images.length, 5);

    hook.close();
  } finally {
    await srv.close();
  }
});

test('HTTP hook errors: unreachable, non-JSON reply, error reply, and zero-line run leaves no folder', { skip: skipFfmpeg }, async () => {
  // 1. Hook down -> HOOK_UNREACHABLE (bind port 0 then close so port is closed)
  const deadSrv = await startHttpTestHook();
  const deadOrigin = deadSrv.origin;
  await deadSrv.close();
  await assert.rejects(() => httpHook(deadOrigin).info(), /HOOK_UNREACHABLE/);

  // 2. Non-JSON reply -> HOOK_INVALID_RESPONSE
  const badJsonSrv = await startHttpTestHook({
    customHandler: (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('<html>not json</html>');
    },
  });
  try {
    await assert.rejects(() => httpHook(badJsonSrv.origin).info(), /HOOK_INVALID_RESPONSE/);
  } finally {
    await badJsonSrv.close();
  }

  // 3. Error reply (any HTTP status) -> HOOK_ERROR:<message>
  const errSrv = await startHttpTestHook({
    customHandler: (_req, res) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ schemaVersion: 1, error: 'gpu memory full' }));
    },
  });
  try {
    await assert.rejects(() => httpHook(errSrv.origin).info(), /^Error: HOOK_ERROR:gpu memory full$/);
  } finally {
    await errSrv.close();
  }

  // 4. A run that wrote no line leaves no folder (failed on first image, or aborted before first image)
  const outParent = mkdtempSync(path.join(root, 'http-empty-'));
  const fakeInfo = validateInfo({
    schemaVersion: 1,
    modelId: 'm',
    modelVersion: '1',
    tasks: ['bbox'],
    classes: ['person'],
  });
  await assert.rejects(
    () =>
      runPrelabel({
        hook: httpHook(deadOrigin),
        info: fakeInfo,
        sourceDir: imagesDir,
        outputParent: outParent,
        threshold: 0.25,
        resume: true,
      }),
    /HOOK_UNREACHABLE/,
  );
  assert.deepEqual(readdirSync(outParent), []);

  // Also when all images have unreadable size (noSize), no folder is left behind
  const brokenDir = mkdtempSync(path.join(root, 'broken-img-'));
  writeFileSync(path.join(brokenDir, 'corrupt.png'), Buffer.from('not a png'));
  const srv = await startHttpTestHook();
  try {
    const res = await runPrelabel({
      hook: httpHook(srv.origin),
      info: fakeInfo,
      sourceDir: brokenDir,
      outputParent: outParent,
      threshold: 0.25,
      resume: true,
    });
    assert.equal(res.images, 0);
    assert.equal(res.warnings.noSize, 1);
    assert.deepEqual(readdirSync(outParent), []);
  } finally {
    await srv.close();
  }
});

test('Python stdio hook: info, full run, stop + resume, readCoco, and inputs untouched', { skip: skipStdio }, async () => {
  const workDir = mkdtempSync(path.join(root, 'py-stdio-'));
  const countFile = path.join(workDir, 'calls.log');
  const scriptPath = writePythonStdioHook(workDir, countFile);
  const outParent = mkdtempSync(path.join(root, 'stdio-full-'));

  const hook = stdioHook({
    command: 'py',
    args: ['-3.12', '-u', scriptPath, '--stdio'],
    cwd: workDir,
  });
  try {
    const info = await hook.info();
    assert.equal(info.modelId, 'test-detector');
    assert.equal(info.runtime, 'python-stdio-test');
    assert.deepEqual(info.classes, ['person', 'car']);

    // Stop after 2 of 5 images
    const ac = new AbortController();
    await assert.rejects(
      () =>
        runPrelabel({
          hook,
          info,
          sourceDir: imagesDir,
          outputParent: outParent,
          threshold: 0.25,
          resume: true,
          signal: ac.signal,
          onProgress: (done) => {
            if (done === 2) ac.abort();
          },
        }),
      /CANCELLED/,
    );
    const firstCalls = readFileSync(countFile, 'utf8').trim().split('\n');
    assert.equal(firstCalls.length, 2);

    // Resume on the same live stdio process: asks only the 3 remaining images
    const res = await runPrelabel({
      hook,
      info,
      sourceDir: imagesDir,
      outputParent: outParent,
      threshold: 0.25,
      resume: true,
    });
    const allCalls = readFileSync(countFile, 'utf8').trim().split('\n');
    assert.equal(allCalls.length, 5);
    assert.equal(res.resumed, true);
    assert.equal(res.skipped, 2);
    assert.equal(res.images, 3);
    assert.equal(res.detections, 6);
    assert.equal(res.belowThreshold, 3);
    assert.equal(res.total, 5);
    assert.deepEqual(res.warnings, { noSize: 0, unknownClass: 3, badScore: 3, badBox: 0, badPolygon: 0, hookError: 0 });
    assert.equal(res.hookErrorDetail, '');

    const cocoPath = path.join(res.outDir, 'prelabels_coco.json');
    const dataset = await readCoco(cocoPath);
    assert.deepEqual(dataset.categories, ['person', 'car']);
    assert.equal(dataset.images.length, 5);
    assert.equal(
      dataset.images.reduce((sum, im) => sum + im.objects.length, 0),
      10,
    );
    assertInputsUnchanged();
  } finally {
    hook.close();
  }
});

test('Python stdio hook errors: immediate exit with stderr, non-JSON reply, error reply, and timeout', { skip: skipPyOnly }, async () => {
  const workDir = mkdtempSync(path.join(root, 'py-err-'));

  // 1. Exits at once with stderr message -> HOOK_UNREACHABLE:<stderr>
  const exitScript = path.join(workDir, 'exit_now.py');
  writeFileSync(exitScript, 'import sys\nsys.stderr.write("missing onnxruntime package\\n")\nsys.exit(1)\n', 'utf8');
  const exitHook = stdioHook({ command: 'py', args: ['-3.12', '-u', exitScript, '--stdio'], cwd: workDir });
  try {
    await assert.rejects(() => exitHook.info(), /HOOK_UNREACHABLE:.*missing onnxruntime package/);
  } finally {
    exitHook.close();
  }

  // 2. Non-JSON reply -> HOOK_INVALID_RESPONSE:<line>
  const badJsonScript = path.join(workDir, 'bad_json.py');
  writeFileSync(badJsonScript, 'import sys\nsys.stdin.readline()\nprint("not-json-at-all", flush=True)\n', 'utf8');
  const badJsonHook = stdioHook({ command: 'py', args: ['-3.12', '-u', badJsonScript, '--stdio'], cwd: workDir });
  try {
    await assert.rejects(() => badJsonHook.info(), /^Error: HOOK_INVALID_RESPONSE:not-json-at-all$/);
  } finally {
    badJsonHook.close();
  }

  // 2b. Empty reply line -> plain HOOK_INVALID_RESPONSE (no trailing colon)
  const emptyLineScript = path.join(workDir, 'empty_line.py');
  writeFileSync(emptyLineScript, 'import sys\nsys.stdin.readline()\nprint("", flush=True)\n', 'utf8');
  const emptyLineHook = stdioHook({ command: 'py', args: ['-3.12', '-u', emptyLineScript, '--stdio'], cwd: workDir });
  try {
    await assert.rejects(() => emptyLineHook.info(), /^Error: HOOK_INVALID_RESPONSE$/);
  } finally {
    emptyLineHook.close();
  }

  // 3. Error reply -> HOOK_ERROR:<message>
  const errReplyScript = path.join(workDir, 'err_reply.py');
  writeFileSync(
    errReplyScript,
    'import json, sys\nsys.stdin.readline()\nprint(json.dumps({"schemaVersion": 1, "error": "bad model file"}), flush=True)\n',
    'utf8',
  );
  const errReplyHook = stdioHook({ command: 'py', args: ['-3.12', '-u', errReplyScript, '--stdio'], cwd: workDir });
  try {
    await assert.rejects(() => errReplyHook.info(), /^Error: HOOK_ERROR:bad model file$/);
  } finally {
    errReplyHook.close();
  }

  // 4. Timeout -> HOOK_UNREACHABLE and kills child
  const hangScript = path.join(workDir, 'hang.py');
  writeFileSync(hangScript, 'import sys, time\nsys.stdin.readline()\ntime.sleep(30)\n', 'utf8');
  const hangHook = stdioHook({
    command: 'py',
    args: ['-3.12', '-u', hangScript, '--stdio'],
    cwd: workDir,
    timeoutMs: 300,
  });
  try {
    await assert.rejects(() => hangHook.info(), /HOOK_UNREACHABLE/);
  } finally {
    hangHook.close();
  }

  // 5. Missing executable -> HOOK_START_FAILED:<message>
  const missingHook = stdioHook({ command: 'definitely_nonexistent_python_binary_xyz', args: [], cwd: workDir });
  try {
    await assert.rejects(() => missingHook.info(), /HOOK_START_FAILED:/);
  } finally {
    missingHook.close();
  }
});

test('Python stdio hook: chatty stdout, extra post-info lines and invalid info close the hook and never misalign replies', { skip: skipPyOnly }, async () => {
  const workDir = mkdtempSync(path.join(root, 'py-chatty-'));
  const dummyReq = (/** @type {string} */ imageId) => ({
    schemaVersion: /** @type {const} */ (1),
    imageId,
    width: 10,
    height: 10,
    mime: /** @type {const} */ ('image/png'),
    imageBase64: '',
    threshold: 0.25,
  });

  // 1. Chatty hook: prints "processing <imageId>" on stdout before each JSON reply
  const chattyScript = path.join(workDir, 'chatty.py');
  writeFileSync(
    chattyScript,
    `import json, sys
INFO = {"schemaVersion": 1, "modelId": "m", "modelVersion": "1", "tasks": ["bbox"], "classes": ["person"]}
for line in sys.stdin:
    req = json.loads(line)
    if req.get("op") == "info":
        sys.stdout.write(json.dumps(INFO) + "\\n")
        sys.stdout.flush()
    else:
        sys.stdout.write(f"processing {req['imageId']}\\n")
        sys.stdout.write(json.dumps({"schemaVersion": 1, "modelId": "m", "modelVersion": "1", "detections": []}) + "\\n")
        sys.stdout.flush()
`,
    'utf8',
  );
  const chattyHook = stdioHook({ command: 'py', args: ['-3.12', '-u', chattyScript, '--stdio'], cwd: workDir });
  try {
    const info = await chattyHook.info();
    assert.equal(info.modelId, 'm');
    await assert.rejects(
      () => chattyHook.predict(dummyReq('first.png')),
      /HOOK_INVALID_RESPONSE:processing first\.png/,
    );
    await assert.rejects(() => chattyHook.predict(dummyReq('second.png')));
  } finally {
    chattyHook.close();
  }

  // 2. Extra line written after info reply: next request closes hook and rejects HOOK_INVALID_RESPONSE without writing
  const extraScript = path.join(workDir, 'extra_after_info.py');
  writeFileSync(
    extraScript,
    `import json, sys
INFO = {"schemaVersion": 1, "modelId": "m", "modelVersion": "1", "tasks": ["bbox"], "classes": ["person"]}
for line in sys.stdin:
    req = json.loads(line)
    if req.get("op") == "info":
        sys.stdout.write(json.dumps(INFO) + "\\nstray log line\\n")
        sys.stdout.flush()
    else:
        sys.stdout.write(json.dumps({"schemaVersion": 1, "modelId": "m", "modelVersion": "1", "detections": []}) + "\\n")
        sys.stdout.flush()
`,
    'utf8',
  );
  const extraHook = stdioHook({ command: 'py', args: ['-3.12', '-u', extraScript, '--stdio'], cwd: workDir });
  try {
    const info = await extraHook.info();
    assert.equal(info.modelId, 'm');
    await assert.rejects(() => extraHook.predict(dummyReq('a.png')), /^Error: HOOK_INVALID_RESPONSE:stray log line$/);
    await assert.rejects(() => extraHook.predict(dummyReq('b.png')));
  } finally {
    extraHook.close();
  }

  // 3. Info that is valid JSON but breaks the contract (empty modelId): the hook is closed, a later request is not sent
  const badInfoScript = path.join(workDir, 'bad_info.py');
  writeFileSync(
    badInfoScript,
    `import json, sys
for line in sys.stdin:
    info = json.loads(line).get("op") == "info"
    reply = {"schemaVersion": 1, "modelId": "" if info else "m", "modelVersion": "1"} | ({} if info else {"detections": []})
    sys.stdout.write(json.dumps(reply) + "\\n")
    sys.stdout.flush()
`,
    'utf8',
  );
  const badInfoHook = stdioHook({ command: 'py', args: ['-3.12', '-u', badInfoScript, '--stdio'], cwd: workDir });
  try {
    await assert.rejects(() => badInfoHook.info(), /^Error: HOOK_INVALID_RESPONSE$/);
    await assert.rejects(() => badInfoHook.predict(dummyReq('a.png')), /^Error: HOOK_UNREACHABLE/);
  } finally {
    badInfoHook.close();
  }
});

test('HTTP hook: per-image HOOK_ERROR skips only that image and resume retries only it', { skip: skipFfmpeg }, async () => {
  /** @type {string[]} */
  const asked = [];
  let failCbmb = true;
  const srv = await startHttpTestHook({
    customHandler: (req, res, body) => {
      if (req.method === 'GET' && req.url === '/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            modelId: 'test-detector',
            modelVersion: '1.0.0',
            tasks: ['bbox', 'polygon'],
            classes: ['person', 'car'],
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/predict') {
        const payload = JSON.parse(body);
        asked.push(payload.imageId);
        if (payload.imageId === 'c.bmp' && failCbmb) {
          res.writeHead(422, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ schemaVersion: 1, error: 'cannot decode' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            modelId: 'test-detector',
            modelVersion: '1.0.0',
            detections: sampleDetections(payload.width, payload.height),
          }),
        );
      }
    },
  });
  const outParent = mkdtempSync(path.join(root, 'http-img-err-'));
  try {
    const hook = httpHook(srv.origin);
    const info = await hook.info();

    const first = await runPrelabel({
      hook,
      info,
      sourceDir: imagesDir,
      outputParent: outParent,
      threshold: 0.25,
      resume: true,
    });
    assert.equal(first.images, 4);
    assert.equal(first.total, 4);
    assert.equal(first.warnings.hookError, 1);
    assert.equal(first.hookErrorDetail, 'c.bmp: cannot decode');
    const lines = readFileSync(path.join(first.outDir, 'prelabels.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.deepEqual(
      lines.map((l) => l.imageId),
      ['a.png', 'b.jpg', 'sub/d.png', 'sub/e_exif.jpg'],
    );

    // Second run with resume asks ONLY c.bmp
    asked.length = 0;
    failCbmb = false;
    const second = await runPrelabel({
      hook,
      info,
      sourceDir: imagesDir,
      outputParent: outParent,
      threshold: 0.25,
      resume: true,
    });
    assert.deepEqual(asked, ['c.bmp']);
    assert.equal(second.resumed, true);
    assert.equal(second.skipped, 4);
    assert.equal(second.images, 1);
    assert.equal(second.total, 5);
    assert.equal(second.warnings.hookError, 0);
    assert.equal(second.hookErrorDetail, '');
    hook.close();
  } finally {
    await srv.close();
  }
});

test('HTTP hook: resume finds and continues highest-numbered matching folder (-2) without creating -3', { skip: skipFfmpeg }, async () => {
  const srv = await startHttpTestHook();
  const outParent = mkdtempSync(path.join(root, 'http-resume-n-'));
  try {
    const hook = httpHook(srv.origin);
    const info = await hook.info();

    // Run A (threshold 0.25) -> frames_prelabels
    const runA = await runPrelabel({
      hook,
      info,
      sourceDir: imagesDir,
      outputParent: outParent,
      threshold: 0.25,
      resume: true,
    });
    assert.equal(runA.outDir, path.join(outParent, 'frames_prelabels'));

    // Run B (threshold 0.5) -> frames_prelabels-2, stopped after 2 images
    srv.resetCounters();
    const ac = new AbortController();
    await assert.rejects(
      () =>
        runPrelabel({
          hook,
          info,
          sourceDir: imagesDir,
          outputParent: outParent,
          threshold: 0.5,
          resume: true,
          signal: ac.signal,
          onProgress: (done) => {
            if (done === 2) ac.abort();
          },
        }),
      /CANCELLED/,
    );
    assert.equal(srv.predictCalls, 2);

    // Run C (threshold 0.5, resume true) -> resumes frames_prelabels-2, asks only 3 remaining, no -3 folder
    srv.resetCounters();
    const runC = await runPrelabel({
      hook,
      info,
      sourceDir: imagesDir,
      outputParent: outParent,
      threshold: 0.5,
      resume: true,
    });
    assert.equal(runC.outDir, path.join(outParent, 'frames_prelabels-2'));
    assert.equal(runC.resumed, true);
    assert.equal(runC.skipped, 2);
    assert.equal(runC.images, 3);
    assert.equal(runC.total, 5);
    assert.equal(srv.predictCalls, 3);
    assert.deepEqual(srv.predictedIds, ['c.bmp', 'sub/d.png', 'sub/e_exif.jpg']);
    assert.deepEqual(readdirSync(outParent).sort(), ['frames_prelabels', 'frames_prelabels-2']);
    hook.close();
  } finally {
    await srv.close();
  }
});
