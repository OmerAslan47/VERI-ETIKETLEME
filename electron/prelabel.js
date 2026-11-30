// Automatic pre-labeling hooks (stage 1: data-prep / prelabel-hooks).
// Sends each image of a picked folder to a user-run local model hook (HTTP on loopback or Python over stdio),
// validates its detections, appends reviewable pre-labels to a resumable prelabels.jsonl and writes a scored
// prelabels_coco.json. No Electron imports, so Node tests can run it directly.
import { spawn } from 'node:child_process';
import { appendFile, readdir, readFile, rename, rm, stat, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { imageSize, listImages } from './convert.js';
import { createUniqueDir } from './frames.js';

const HOOK_TIMEOUT_MS = 120_000;
const STDERR_BUFFER_MAX = 2000;
const DETAIL_MAX = 300;
const MAX_MODEL_FIELD_LEN = 200;
const MAX_CLASSES = 10_000;
const MAX_CLASS_LEN = 256;

/** @type {Record<string, 'image/jpeg' | 'image/png' | 'image/bmp' | 'image/webp' | 'image/tiff'>} */
const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
};

/** @typedef {'bbox' | 'polygon'} HookTask */
/** @typedef {{ schemaVersion: 1, modelId: string, modelVersion: string, runtime?: string, tasks: HookTask[], classes: string[] }} HookInfo */
/** @typedef {{ schemaVersion: 1, imageId: string, width: number, height: number, mime: 'image/jpeg' | 'image/png' | 'image/bmp' | 'image/webp' | 'image/tiff', imageBase64: string, threshold: number }} PredictRequest */
/** @typedef {{ className: string, score: number, bbox: number[], polygon?: number[], source: 'auto', reviewStatus: 'pending' }} KeptDetection */
/** @typedef {{ imageId: string, width: number, height: number, modelId: string, modelVersion: string, threshold: number, detections: KeptDetection[] }} JsonlRecord */
/** @typedef {{ unknownClass: number, badScore: number, badBox: number, badPolygon: number }} DetectionWarnings */
/** @typedef {{ noSize: number, unknownClass: number, badScore: number, badBox: number, badPolygon: number, hookError: number }} PrelabelWarnings */
/** @typedef {{ info: () => Promise<HookInfo>, predict: (request: PredictRequest) => Promise<unknown>, close: () => void }} PrelabelHook */

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Single-line detail truncated from the start to DETAIL_MAX characters. @param {string} text */
const cutStart = (text) => text.replace(/[\r\n]+/g, ' ').trim().slice(0, DETAIL_MAX);

/** Single-line stderr tail truncated to the last DETAIL_MAX characters. @param {string} text */
const cutTail = (text) => {
  const clean = text.replace(/[\r\n]+/g, ' ').trim();
  return clean.length > DETAIL_MAX ? clean.slice(-DETAIL_MAX) : clean;
};

/** Throws HOOK_ERROR:<detail> when value matches the contract error reply shape. @param {unknown} value */
function throwIfHookError(value) {
  if (isRecord(value) && value.schemaVersion === 1 && typeof value.error === 'string') {
    throw new Error(`HOOK_ERROR:${cutStart(value.error)}`);
  }
}

/** @param {number[]} p flat [x1, y1, x2, y2, ...] */
function polygonArea(p) {
  let a = 0;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return Math.abs(a) / 2;
}

/**
 * Validates and normalizes a loopback HTTP hook origin.
 * Only http:, hostname 127.0.0.1 / localhost / [::1], explicit port 1-65535, no credentials, empty or '/' path,
 * no query or hash. Throws HOOK_URL_INVALID on anything else.
 * @param {unknown} text
 * @returns {string}
 */
export function checkHookUrl(text) {
  if (typeof text !== 'string') throw new Error('HOOK_URL_INVALID');
  const trimmed = text.trim();
  const match = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})\/?$/i.exec(trimmed);
  if (!match) throw new Error('HOOK_URL_INVALID');
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('HOOK_URL_INVALID');
  return `http://${match[1].toLowerCase()}:${port}`;
}

/**
 * Validates and normalizes a hook info reply.
 * Error reply -> HOOK_ERROR:<message>; malformed info -> HOOK_INVALID_RESPONSE.
 * @param {unknown} value
 * @returns {HookInfo}
 */
export function validateInfo(value) {
  throwIfHookError(value);
  if (!isRecord(value) || value.schemaVersion !== 1) throw new Error('HOOK_INVALID_RESPONSE');
  if (typeof value.modelId !== 'string' || typeof value.modelVersion !== 'string') throw new Error('HOOK_INVALID_RESPONSE');
  const modelId = value.modelId.trim();
  const modelVersion = value.modelVersion.trim();
  if (modelId.length < 1 || modelId.length > MAX_MODEL_FIELD_LEN) throw new Error('HOOK_INVALID_RESPONSE');
  if (modelVersion.length < 1 || modelVersion.length > MAX_MODEL_FIELD_LEN) throw new Error('HOOK_INVALID_RESPONSE');

  /** @type {string | undefined} */
  let runtime;
  if (value.runtime !== undefined && value.runtime !== null) {
    if (typeof value.runtime !== 'string' || value.runtime.trim().length > MAX_MODEL_FIELD_LEN) {
      throw new Error('HOOK_INVALID_RESPONSE');
    }
    const cleanRuntime = value.runtime.trim();
    if (cleanRuntime) runtime = cleanRuntime;
  }

  if (!Array.isArray(value.tasks) || value.tasks.length < 1 || value.tasks.length > 2) {
    throw new Error('HOOK_INVALID_RESPONSE');
  }
  const taskSet = new Set();
  for (const task of value.tasks) {
    if ((task !== 'bbox' && task !== 'polygon') || taskSet.has(task)) throw new Error('HOOK_INVALID_RESPONSE');
    taskSet.add(task);
  }
  if (!taskSet.has('bbox')) throw new Error('HOOK_INVALID_RESPONSE');
  /** @type {HookTask[]} */
  const tasks = taskSet.has('polygon') ? ['bbox', 'polygon'] : ['bbox'];

  if (!Array.isArray(value.classes) || value.classes.length < 1 || value.classes.length > MAX_CLASSES) {
    throw new Error('HOOK_INVALID_RESPONSE');
  }
  /** @type {string[]} */
  const classes = [];
  const seen = new Set();
  for (const item of value.classes) {
    if (typeof item !== 'string' || item.trim().length === 0 || item.length > MAX_CLASS_LEN || seen.has(item)) {
      throw new Error('HOOK_INVALID_RESPONSE');
    }
    seen.add(item);
    classes.push(item);
  }

  return {
    schemaVersion: 1,
    modelId,
    modelVersion,
    ...(runtime ? { runtime } : {}),
    tasks,
    classes,
  };
}

/**
 * Creates a loopback HTTP hook client using global fetch.
 * @param {string} origin
 * @param {{ timeoutMs?: number, validate?: (value: unknown) => any }} [options] `validate`: checks the info reply
 *   (default validateInfo, the image contract; the audio editor passes its own)
 * @returns {PrelabelHook}
 */
export function httpHook(origin, { timeoutMs = HOOK_TIMEOUT_MS, validate = validateInfo } = {}) {
  const base = checkHookUrl(origin);
  let inFlight = false;

  /**
   * @param {string} route
   * @param {RequestInit} init
   */
  async function requestJson(route, init) {
    if (inFlight) throw new Error('HOOK_UNREACHABLE');
    inFlight = true;
    try {
      /** @type {Response} */
      let res;
      let text = '';
      try {
        res = await fetch(`${base}${route}`, {
          ...init,
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        });
        text = await res.text();
      } catch {
        throw new Error('HOOK_UNREACHABLE');
      }
      /** @type {unknown} */
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error('HOOK_INVALID_RESPONSE');
      }
      throwIfHookError(data);
      if (!res.ok) throw new Error('HOOK_INVALID_RESPONSE');
      return data;
    } finally {
      inFlight = false;
    }
  }

  return {
    async info() {
      const data = await requestJson('/info', { method: 'GET' });
      return validate(data);
    },
    async predict(request) {
      return requestJson('/predict', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      });
    },
    close() {},
  };
}

/**
 * Creates a line-delimited JSON stdio hook client over a spawned child process.
 * Strictly one request in flight at a time; stderr tail (last 2000 chars) is preserved for diagnostics.
 * @param {{ command: string, args: string[], cwd: string, timeoutMs?: number, validate?: (value: unknown) => any }} options
 *   `validate`: checks the info reply (default validateInfo)
 * @returns {PrelabelHook}
 */
export function stdioHook({ command, args, cwd, timeoutMs = HOOK_TIMEOUT_MS, validate = validateInfo }) {
  /** @type {import('node:child_process').ChildProcessWithoutNullStreams} */
  let child;
  try {
    child = spawn(command, args, {
      cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`HOOK_START_FAILED:${cutStart(msg)}`);
  }

  let stderrTail = '';
  let stdoutBuf = '';
  /** @type {string | null} */
  let unexpectedLine = null;
  /** @type {Error | null} */
  let spawnError = null;
  let stdoutEnded = false;
  let stderrEnded = false;
  let closed = false;
  let dead = false;
  let inFlight = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let eofGraceTimer = null;

  /** @type {{ resolve: (line: string) => void, reject: (err: Error) => void } | null} */
  let pending = null;

  function unreachableError() {
    const detail = cutTail(stderrTail);
    return new Error(detail ? `HOOK_UNREACHABLE:${detail}` : 'HOOK_UNREACHABLE');
  }

  /** @param {string} line */
  function invalidResponseError(line) {
    const detail = cutStart(line);
    return new Error(detail ? `HOOK_INVALID_RESPONSE:${detail}` : 'HOOK_INVALID_RESPONSE');
  }

  function clearEofGrace() {
    if (eofGraceTimer !== null) {
      clearTimeout(eofGraceTimer);
      eofGraceTimer = null;
    }
  }

  /** @param {Error} err */
  function failPending(err) {
    clearEofGrace();
    if (!pending) return;
    const p = pending;
    pending = null;
    p.reject(err);
  }

  function maybeFailOnEof() {
    if (!pending) return;
    if (spawnError) {
      failPending(new Error(`HOOK_START_FAILED:${cutStart(spawnError.message)}`));
      return;
    }
    if (closed || (stdoutEnded && stderrEnded)) {
      failPending(unreachableError());
      return;
    }
    if (stdoutEnded && eofGraceTimer === null) {
      // Wait briefly for stderr to finish draining when stdout closes before stderr.
      eofGraceTimer = setTimeout(() => {
        eofGraceTimer = null;
        if (pending && stdoutEnded) failPending(unreachableError());
      }, 100);
    }
  }

  child.stdin.on('error', () => {});

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrTail += chunk;
    if (stderrTail.length > STDERR_BUFFER_MAX) stderrTail = stderrTail.slice(-STDERR_BUFFER_MAX);
  });
  child.stderr.on('end', () => {
    stderrEnded = true;
    maybeFailOnEof();
  });

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk;
    let nl = stdoutBuf.indexOf('\n');
    while (nl !== -1) {
      let line = stdoutBuf.slice(0, nl);
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (pending) {
        clearEofGrace();
        const p = pending;
        pending = null;
        p.resolve(line);
      } else if (unexpectedLine === null) {
        unexpectedLine = line;
      }
      nl = stdoutBuf.indexOf('\n');
    }
  });
  child.stdout.on('end', () => {
    stdoutEnded = true;
    maybeFailOnEof();
  });

  child.on('error', (err) => {
    spawnError = err;
    failPending(new Error(`HOOK_START_FAILED:${cutStart(err.message)}`));
  });

  child.on('close', () => {
    closed = true;
    stdoutEnded = true;
    stderrEnded = true;
    maybeFailOnEof();
  });

  function close() {
    dead = true;
    failPending(unreachableError());
    try {
      child.stdin.end();
    } catch {}
    if (!closed && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill();
      } catch {}
    }
  }

  /** @param {Record<string, unknown>} payload */
  async function ask(payload) {
    if (inFlight) throw new Error('HOOK_UNREACHABLE');
    if (spawnError) throw new Error(`HOOK_START_FAILED:${cutStart(spawnError.message)}`);
    if (dead) throw unreachableError();
    if (unexpectedLine !== null) {
      const line = unexpectedLine;
      close();
      throw invalidResponseError(line);
    }
    if (closed || (stdoutEnded && stderrEnded)) throw unreachableError();
    inFlight = true;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null;
    try {
      const line = await new Promise((resolve, reject) => {
        pending = { resolve, reject };
        timer = setTimeout(() => {
          timer = null;
          if (pending) {
            clearEofGrace();
            const p = pending;
            pending = null;
            close();
            p.reject(new Error('HOOK_UNREACHABLE'));
          }
        }, timeoutMs);

        if (stdoutEnded) {
          maybeFailOnEof();
          return;
        }

        try {
          child.stdin.write(`${JSON.stringify(payload)}\n`);
        } catch {
          maybeFailOnEof();
          if (pending) failPending(unreachableError());
        }
      });

      /** @type {unknown} */
      let data;
      try {
        data = JSON.parse(line);
      } catch {
        close();
        throw invalidResponseError(line);
      }
      throwIfHookError(data);
      return data;
    } finally {
      if (timer !== null) clearTimeout(timer);
      clearEofGrace();
      inFlight = false;
    }
  }

  return {
    async info() {
      const data = await ask({ op: 'info' });
      try {
        return validate(data);
      } catch (err) {
        close(); // like any invalid reply: the process is stopped and the hook is not used again
        throw err;
      }
    },
    async predict(request) {
      return ask({ op: 'predict', ...request });
    },
    close,
  };
}

/**
 * Validates and filters a hook's predict reply against the connected info and image request.
 * @param {unknown} reply
 * @param {HookInfo} info
 * @param {{ width: number, height: number, threshold: number }} request
 * @returns {{ detections: KeptDetection[], belowThreshold: number, warnings: DetectionWarnings }}
 */
export function checkDetections(reply, info, request) {
  throwIfHookError(reply);
  if (
    !isRecord(reply) ||
    reply.schemaVersion !== 1 ||
    reply.modelId !== info.modelId ||
    reply.modelVersion !== info.modelVersion ||
    !Array.isArray(reply.detections)
  ) {
    throw new Error('HOOK_INVALID_RESPONSE');
  }

  const classSet = new Set(info.classes);
  /** @type {DetectionWarnings} */
  const warnings = { unknownClass: 0, badScore: 0, badBox: 0, badPolygon: 0 };
  /** @type {KeptDetection[]} */
  const detections = [];
  let belowThreshold = 0;

  for (const item of reply.detections) {
    if (!isRecord(item)) throw new Error('HOOK_INVALID_RESPONSE');

    if (typeof item.className !== 'string' || !classSet.has(item.className)) {
      warnings.unknownClass++;
      continue;
    }

    if (typeof item.score !== 'number' || !Number.isFinite(item.score) || item.score < 0 || item.score > 1) {
      warnings.badScore++;
      continue;
    }

    if (item.score < request.threshold) {
      belowThreshold++;
      continue;
    }

    if (!Array.isArray(item.bbox) || item.bbox.length !== 4 || !item.bbox.every(Number.isFinite)) {
      warnings.badBox++;
      continue;
    }
    const [x, y, w, h] = /** @type {number[]} */ (item.bbox);
    if (!(w > 0 && h > 0)) {
      warnings.badBox++;
      continue;
    }
    const x1 = Math.max(0, x);
    const y1 = Math.max(0, y);
    const x2 = Math.min(request.width, x + w);
    const y2 = Math.min(request.height, y + h);
    if (!(x2 > x1 && y2 > y1)) {
      warnings.badBox++;
      continue;
    }
    const bbox = [x1, y1, x2 - x1, y2 - y1];

    /** @type {number[] | undefined} */
    let polygon;
    if (item.polygon !== undefined && item.polygon !== null) {
      if (
        Array.isArray(item.polygon) &&
        item.polygon.length >= 6 &&
        item.polygon.length % 2 === 0 &&
        item.polygon.every(Number.isFinite)
      ) {
        polygon = /** @type {number[]} */ (item.polygon).map((v, i) =>
          Math.min(i % 2 ? request.height : request.width, Math.max(0, v)),
        );
      } else {
        warnings.badPolygon++;
      }
    }

    detections.push({
      className: item.className,
      score: item.score,
      bbox,
      ...(polygon ? { polygon } : {}),
      source: 'auto',
      reviewStatus: 'pending',
    });
  }

  return { detections, belowThreshold, warnings };
}

/**
 * Checks whether an existing prelabels.jsonl can be resumed for (modelId, modelVersion, threshold).
 * A truncated trailing line (without '\n') is identified via truncateTo so the caller trims it before appending.
 * @param {string} jsonlPath
 * @param {HookInfo} info
 * @param {number} threshold
 * @returns {Promise<{ ok: true, records: JsonlRecord[], truncateTo: number | null } | { ok: false }>}
 */
async function inspectResumeFile(jsonlPath, info, threshold) {
  const st = await stat(jsonlPath).catch(() => null);
  if (!st || !st.isFile()) return { ok: false };
  const buf = await readFile(jsonlPath).catch(() => null);
  if (!buf || buf.length === 0) return { ok: false };

  const lastNewline = buf.lastIndexOf(0x0a);
  if (lastNewline < 0) return { ok: false };

  const truncateTo = lastNewline + 1 < buf.length ? lastNewline + 1 : null;
  const completeText = buf.subarray(0, lastNewline).toString('utf8');
  const rawLines = completeText.split('\n');
  if (rawLines.length === 0) return { ok: false };

  const classSet = new Set(info.classes);
  const seenIds = new Set();
  /** @type {JsonlRecord[]} */
  const records = [];

  for (const rawLine of rawLines) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!line) return { ok: false };
    /** @type {unknown} */
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { ok: false };
    }
    if (!isRecord(parsed)) return { ok: false };
    if (
      typeof parsed.imageId !== 'string' ||
      parsed.imageId.length === 0 ||
      seenIds.has(parsed.imageId) ||
      typeof parsed.width !== 'number' ||
      !Number.isFinite(parsed.width) ||
      parsed.width <= 0 ||
      typeof parsed.height !== 'number' ||
      !Number.isFinite(parsed.height) ||
      parsed.height <= 0 ||
      parsed.modelId !== info.modelId ||
      parsed.modelVersion !== info.modelVersion ||
      parsed.threshold !== threshold ||
      !Array.isArray(parsed.detections)
    ) {
      return { ok: false };
    }
    for (const d of parsed.detections) {
      if (
        !isRecord(d) ||
        typeof d.className !== 'string' ||
        !classSet.has(d.className) ||
        typeof d.score !== 'number' ||
        !Number.isFinite(d.score) ||
        !Array.isArray(d.bbox) ||
        d.bbox.length !== 4 ||
        !d.bbox.every(Number.isFinite)
      ) {
        return { ok: false };
      }
      if (
        d.polygon !== undefined &&
        (!Array.isArray(d.polygon) || d.polygon.length < 6 || d.polygon.length % 2 !== 0 || !d.polygon.every(Number.isFinite))
      ) {
        return { ok: false };
      }
    }
    seenIds.add(parsed.imageId);
    records.push(/** @type {JsonlRecord} */ (parsed));
  }

  return { ok: true, records, truncateTo };
}

/**
 * Atomically writes prelabels_coco.json from all complete JSONL records (temp file + rename).
 * @param {string} outDir
 * @param {JsonlRecord[]} records
 * @param {HookInfo} info
 * @param {number} threshold
 */
async function writePrelabelsCoco(outDir, records, info, threshold) {
  const sorted = [...records].sort((a, b) => (a.imageId < b.imageId ? -1 : a.imageId > b.imageId ? 1 : 0));
  const categoryIdOf = new Map(info.classes.map((name, i) => [name, i + 1]));
  let annId = 0;

  const coco = {
    info: {
      description: 'VERI-ETIKETLEME prelabels',
      model_id: info.modelId,
      model_version: info.modelVersion,
      threshold,
    },
    images: sorted.map((rec, i) => ({
      id: i + 1,
      file_name: rec.imageId,
      width: rec.width,
      height: rec.height,
    })),
    annotations: sorted.flatMap((rec, i) =>
      rec.detections.map((det) => ({
        id: ++annId,
        image_id: i + 1,
        category_id: /** @type {number} */ (categoryIdOf.get(det.className)),
        bbox: det.bbox,
        area: det.polygon ? polygonArea(det.polygon) : det.bbox[2] * det.bbox[3],
        iscrowd: 0,
        segmentation: det.polygon ? [det.polygon] : [],
        score: det.score,
        model_id: rec.modelId,
        model_version: rec.modelVersion,
        source: 'auto',
        review_status: 'pending',
      })),
    ),
    categories: info.classes.map((name, i) => ({ id: i + 1, name, supercategory: '' })),
  };

  const cocoPath = path.join(outDir, 'prelabels_coco.json');
  const tmpPath = path.join(outDir, `.prelabels_coco.${process.pid}.${Date.now()}.tmp`);
  // ASCII-escaped JSON, like convert.js writeCoco, so pycocotools on Windows code pages never garbles UTF-8 names.
  const ascii = JSON.stringify(coco).replace(/[^\x00-\x7e]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
  try {
    await writeFile(tmpPath, ascii, 'utf8');
    await rename(tmpPath, cocoPath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Runs a pre-labeling pass over every image in sourceDir, appending to prelabels.jsonl and writing prelabels_coco.json.
 * @param {{
 *   hook: PrelabelHook,
 *   info: HookInfo,
 *   sourceDir: string,
 *   outputParent: string,
 *   threshold: number,
 *   resume: boolean,
 *   signal?: AbortSignal,
 *   onProgress?: (done: number, total: number) => void,
 * }} options
 */
export async function runPrelabel({ hook, info, sourceDir, outputParent, threshold, resume, signal, onProgress }) {
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new Error('PRELABEL_FAILED');
  }
  if (signal?.aborted) throw new Error('CANCELLED');

  const rawImages = await listImages(sourceDir, '', [], signal);
  const images = rawImages.map((rel) => rel.split(path.sep).join('/')).sort();
  if (images.length === 0) throw new Error('PRELABEL_NO_IMAGES');
  if (signal?.aborted) throw new Error('CANCELLED');

  const baseName = `${path.basename(sourceDir)}_prelabels`;
  const baseDir = path.join(outputParent, baseName);
  let outDir = '';
  let resumed = false;
  let createdDir = false;
  /** @type {JsonlRecord[]} */
  let records = [];

  if (resume) {
    const entries = await readdir(outputParent, { withFileTypes: true }).catch(() => []);
    /** @type {{ num: number, dir: string }[]} */
    const candidates = [];
    const prefix = `${baseName}-`;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === baseName) {
        candidates.push({ num: 1, dir: path.join(outputParent, entry.name) });
      } else if (entry.name.startsWith(prefix)) {
        const suffix = entry.name.slice(prefix.length);
        if (/^[1-9]\d*$/.test(suffix)) {
          const num = Number(suffix);
          if (num >= 2 && Number.isSafeInteger(num)) {
            candidates.push({ num, dir: path.join(outputParent, entry.name) });
          }
        }
      }
    }
    candidates.sort((a, b) => b.num - a.num);
    for (const cand of candidates) {
      const existing = await inspectResumeFile(path.join(cand.dir, 'prelabels.jsonl'), info, threshold);
      if (existing.ok) {
        outDir = cand.dir;
        resumed = true;
        records = existing.records;
        if (existing.truncateTo !== null) {
          await truncate(path.join(outDir, 'prelabels.jsonl'), existing.truncateTo);
        }
        break;
      }
    }
  }

  if (!resumed) {
    outDir = await createUniqueDir(baseDir);
    createdDir = true;
  }

  const jsonlPath = path.join(outDir, 'prelabels.jsonl');
  const doneIds = new Set(records.map((r) => r.imageId));
  /** @type {PrelabelWarnings} */
  const warnings = { noSize: 0, unknownClass: 0, badScore: 0, badBox: 0, badPolygon: 0, hookError: 0 };
  let hookErrorDetail = '';
  let skipped = 0;
  let written = 0;
  let detections = 0;
  let belowThreshold = 0;
  let done = 0;

  for (const imageId of images) {
    if (doneIds.has(imageId)) skipped++;
  }
  done = skipped;
  onProgress?.(done, images.length);

  try {
    for (const imageId of images) {
      if (doneIds.has(imageId)) continue;
      if (signal?.aborted) throw new Error('CANCELLED');

      const fullPath = path.join(sourceDir, ...imageId.split('/'));
      const size = await imageSize(fullPath).catch(() => null);
      if (!size) {
        warnings.noSize++;
        done++;
        onProgress?.(done, images.length);
        continue;
      }

      const ext = path.extname(imageId).toLowerCase();
      const mime = MIME_BY_EXT[ext];
      if (!mime) {
        warnings.noSize++;
        done++;
        onProgress?.(done, images.length);
        continue;
      }

      const bytes = await readFile(fullPath);
      /** @type {PredictRequest} */
      const request = {
        schemaVersion: 1,
        imageId,
        width: size.width,
        height: size.height,
        mime,
        imageBase64: bytes.toString('base64'),
        threshold,
      };

      /** @type {{ detections: KeptDetection[], belowThreshold: number, warnings: DetectionWarnings }} */
      let checked;
      try {
        const reply = await hook.predict(request);
        checked = checkDetections(reply, info, request);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === 'HOOK_ERROR' || msg.startsWith('HOOK_ERROR:')) {
          warnings.hookError++;
          if (!hookErrorDetail) {
            const detail = msg.startsWith('HOOK_ERROR:') ? msg.slice('HOOK_ERROR:'.length).trim() : '';
            hookErrorDetail = detail ? `${imageId}: ${detail}` : imageId;
          }
          done++;
          onProgress?.(done, images.length);
          continue;
        }
        throw err;
      }

      warnings.unknownClass += checked.warnings.unknownClass;
      warnings.badScore += checked.warnings.badScore;
      warnings.badBox += checked.warnings.badBox;
      warnings.badPolygon += checked.warnings.badPolygon;
      belowThreshold += checked.belowThreshold;
      detections += checked.detections.length;

      /** @type {JsonlRecord} */
      const record = {
        imageId,
        width: size.width,
        height: size.height,
        modelId: info.modelId,
        modelVersion: info.modelVersion,
        threshold,
        detections: checked.detections,
      };
      await appendFile(jsonlPath, `${JSON.stringify(record)}\n`, 'utf8');
      records.push(record);
      doneIds.add(imageId);
      written++;
      done++;
      onProgress?.(done, images.length);
    }

    if (records.length > 0) {
      await writePrelabelsCoco(outDir, records, info, threshold);
    } else if (createdDir) {
      await rm(outDir, { recursive: true, force: true }).catch(() => {});
      outDir = '';
    }

    return {
      outDir,
      resumed,
      skipped,
      images: written,
      detections,
      belowThreshold,
      total: records.length,
      warnings,
      hookErrorDetail,
    };
  } catch (err) {
    if (records.length > 0) {
      await writePrelabelsCoco(outDir, records, info, threshold).catch(() => {});
    } else if (createdDir) {
      await rm(outDir, { recursive: true, force: true }).catch(() => {});
    }
    throw err;
  }
}
