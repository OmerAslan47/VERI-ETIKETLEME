// Image dataset quality checks and clean-copy export for YOLO, COCO and LabelMe (no Electron imports).
import { constants } from 'node:buffer';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { readCoco, readLabelme, readYolo } from './convert.js';
import { start } from './ffmpeg.js';
import { createUniqueDir } from './frames.js';
import { comparePaths, labelPath } from './labelme.js';

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.bmp', '.webp', '.tif', '.tiff']);
const MAX_COCO_BYTES = 512 * 1024 * 1024;
const MAX_NEAR_REPS = 100_000;
const MAX_PAIR_OBJECTS = 2000;
const MAX_SAMPLES = 500;
const NEAR_IOU_THRESHOLD = 0.95;

/** @typedef {'yolo' | 'coco' | 'labelme'} QualityFormat */
/** @typedef {'train' | 'val' | 'test' | null} SplitValue */
/** @typedef {'train' | 'val' | 'test' | 'none'} SplitName */
/** @typedef {'error' | 'warning' | 'info'} Severity */
/** @typedef {{ items: number[], distance: number, splits: SplitName[] }} QualityGroup */
/** @typedef {{ code: string, item: number | null, object?: number, detail?: string }} QualityIssue */
/** @typedef {{ category: number, bbox: number[] }} QualityObj */
/** @typedef {'read' | 'hash' | 'compare' | 'labels' | 'clean'} QualityPhase */

/** @type {Record<string, Severity>} */
const SEVERITY = {
  unknownClass: 'error',
  badBox: 'error',
  badPolygon: 'error',
  badLabelFile: 'error',
  missingImage: 'error',
  missingImageFile: 'error',
  unreadableImage: 'error',
  tinyBox: 'error',
  tinyImage: 'error',
  outOfBounds: 'warning',
  duplicateLabel: 'warning',
  conflictLabel: 'warning',
  sizeOutlier: 'warning',
  inconsistentDuplicate: 'warning',
  crowd: 'warning',
  rle: 'warning',
  multiPolygon: 'warning',
  otherShape: 'warning',
  points: 'warning',
  noLabels: 'info',
  keypoints: 'info',
  imageFlags: 'info',
};

/** @type {Record<SplitName, number>} */
const SPLIT_PRIORITY = { train: 0, val: 1, test: 2, none: 3 };

// Precomputed 8×32 cosine table for top-left 8×8 2-D DCT-II of a 32×32 image (matches imagededup PHash).
const DCT_COS = Array.from({ length: 8 }, (_, k) => {
  const row = new Float64Array(32);
  for (let n = 0; n < 32; n++) row[n] = Math.cos((Math.PI * (2 * n + 1) * k) / 64);
  return row;
});

/** @param {SplitValue} s @returns {SplitName} */
const splitName = (s) => (s === null ? 'none' : s);

/** @param {string} p */
const normKey = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

/** @param {string} root @param {string} target */
function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** @param {string} p */
const isDir = (p) => stat(p).then((s) => s.isDirectory(), () => false);

/** @param {string} p */
const isRegularFile = (p) => lstat(p).then((s) => s.isFile(), () => false);

/** @param {string} name */
const isImageFileName = (name) => {
  const low = name.toLowerCase();
  return !low.endsWith('.mask.png') && IMAGE_EXTENSIONS.has(path.extname(low));
};

/** @param {string} a @param {string} b */
const compareNatural = (a, b) => comparePaths(a, b) || (a < b ? -1 : a > b ? 1 : 0);

/** @param {string} token @returns {SplitValue} */
function matchSplitToken(token) {
  if (/^(train|training)\d*$/i.test(token)) return 'train';
  if (/^(val|valid|validation)\d*$/i.test(token)) return 'val';
  if (/^(test|testing)\d*$/i.test(token)) return 'test';
  return null;
}

/**
 * Infers dataset split from the first path component (or [_.-]-separated tokens for folder / COCO JSON base names).
 * @param {string} rel
 * @returns {SplitValue}
 */
export function splitOf(rel) {
  if (typeof rel !== 'string' || !rel) return null;
  const parts = rel
    .replaceAll('\\', '/')
    .split('/')
    .filter((p) => p && p !== '.');
  if (!parts.length) return null;
  const first = parts[0];
  // A bare image file in root (e.g. "train.jpg") has no split folder.
  if (parts.length === 1 && isImageFileName(first)) return null;
  const direct = matchSplitToken(first);
  if (direct) return direct;
  for (const token of first.split(/[_.-]+/)) {
    if (!token) continue;
    const matched = matchSplitToken(token);
    if (matched) return matched;
  }
  return null;
}

/**
 * Lists non-sidecar JSON candidate files in dir and its direct subdirectories, skipping files over 512 MB.
 * @param {string} rootDir
 * @param {AbortSignal} [signal]
 */
async function listJsonCandidates(rootDir, signal) {
  if (signal?.aborted) throw new Error('CANCELLED');
  const rootEntries = await readdir(rootDir, { withFileTypes: true });
  /** @type {string[]} */
  const folders = [rootDir];
  const subDirs = rootEntries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort(compareNatural);
  for (const name of subDirs) folders.push(path.join(rootDir, name));

  /** @type {string[]} */
  const candidates = [];
  let sawTooLarge = false;
  for (const folder of folders) {
    if (signal?.aborted) throw new Error('CANCELLED');
    const entries = folder === rootDir ? rootEntries : await readdir(folder, { withFileTypes: true }).catch(() => []);
    /** @type {Set<string>} */
    const imageStems = new Set();
    /** @type {string[]} */
    const jsonNames = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (isImageFileName(entry.name)) imageStems.add(path.parse(entry.name).name.toLowerCase());
      else if (path.extname(entry.name).toLowerCase() === '.json') jsonNames.push(entry.name);
    }
    jsonNames.sort(compareNatural);
    for (const name of jsonNames) {
      if (imageStems.has(path.parse(name).name.toLowerCase())) continue; // LabelMe sidecar
      const fullPath = path.join(folder, name);
      const st = await stat(fullPath).catch(() => null);
      if (!st || !st.isFile()) continue;
      if (st.size > MAX_COCO_BYTES) {
        sawTooLarge = true;
        continue;
      }
      candidates.push(fullPath);
    }
  }
  return { candidates, sawTooLarge };
}

/**
 * Checks if a JSON file is a COCO detection JSON (top-level arrays images, annotations, categories).
 * @param {string} file
 */
async function isCocoJsonFile(file) {
  const st = await stat(file).catch(() => null);
  if (!st || !st.isFile() || st.size > Math.min(MAX_COCO_BYTES, constants.MAX_STRING_LENGTH)) return false;
  try {
    const text = await readFile(file, 'utf8');
    const json = JSON.parse(text.replace(/^\ufeff/, ''));
    return Boolean(
      json &&
        typeof json === 'object' &&
        !Array.isArray(json) &&
        Array.isArray(json.images) &&
        Array.isArray(json.annotations) &&
        Array.isArray(json.categories),
    );
  } catch {
    return false;
  }
}

/**
 * Detects whether a dataset folder is YOLO, COCO or LabelMe.
 * @param {string} dir
 * @returns {Promise<QualityFormat>}
 */
export async function detectFormat(dir) {
  const rootDir = path.resolve(dir);
  const entries = await readdir(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const low = entry.name.toLowerCase();
    if (entry.isFile() && (low === 'data.yaml' || low === 'classes.txt')) return 'yolo';
    if (entry.isDirectory() && low === 'labels') return 'yolo';
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const subEntries = await readdir(path.join(rootDir, entry.name), { withFileTypes: true }).catch(() => []);
    if (subEntries.some((sub) => sub.isDirectory() && sub.name.toLowerCase() === 'labels')) return 'yolo';
  }
  const { candidates } = await listJsonCandidates(rootDir);
  for (const file of candidates) {
    if (await isCocoJsonFile(file)) return 'coco';
  }
  return 'labelme';
}

/**
 * Finds the YOLO label .txt path for a skipped image using readYolo's lookup order.
 * @param {string} rootDir
 * @param {string} imageRoot
 * @param {string} labelsRoot
 * @param {string} relSlash
 */
async function findYoloLabelFile(rootDir, imageRoot, labelsRoot, relSlash) {
  const relNative = relSlash.split('/').join(path.sep);
  const { dir: sub, name } = path.parse(relNative);
  const folders = path.relative(rootDir, path.join(imageRoot, sub)).split(path.sep);
  const at = folders.findLastIndex((f) => f.toLowerCase() === 'images');
  const label = `${name}.txt`;
  const tries = new Set([
    ...(at >= 0 ? [path.join(rootDir, ...folders.slice(0, at), 'labels', ...folders.slice(at + 1), label)] : []),
    path.join(labelsRoot, sub, label),
    path.join(imageRoot, sub, label),
  ]);
  for (const file of tries) {
    if (await isRegularFile(file)) return path.resolve(file);
  }
  return null;
}

/**
 * Resolves a COCO image file_name inside rootDir (first existing regular file, never escaping rootDir).
 * @param {string} rootDir
 * @param {string} realRoot
 * @param {string} jsonDir
 * @param {string} jsonBase
 * @param {string} fileName
 */
async function resolveCocoImage(rootDir, realRoot, jsonDir, jsonBase, fileName) {
  const stripped = jsonBase.replace(/^instances_/i, '');
  const candidates = [
    path.resolve(jsonDir, fileName),
    path.resolve(rootDir, fileName),
    path.resolve(rootDir, 'images', fileName),
    ...(stripped && stripped !== '.' && stripped !== '..' ? [path.resolve(rootDir, stripped, fileName)] : []),
  ];
  const seen = new Set();
  for (const cand of candidates) {
    const key = normKey(cand);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!isInside(rootDir, cand)) continue;
    if (!(await isRegularFile(cand))) continue;
    const realCand = await realpath(cand).catch(() => null);
    if (!realCand || !isInside(realRoot, realCand)) continue;
    return cand;
  }
  return null;
}

/**
 * SHA-256 hex digest of a file using a stream.
 * @param {string} file
 * @param {AbortSignal} [signal]
 * @returns {Promise<string>}
 */
function sha256File(file, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('CANCELLED'));
    const hash = createHash('sha256');
    const stream = createReadStream(file);
    const onAbort = () => stream.destroy(new Error('CANCELLED'));
    signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', (err) => {
      cleanup();
      reject(signal?.aborted ? new Error('CANCELLED') : err);
    });
    stream.on('end', () => {
      cleanup();
      if (signal?.aborted) reject(new Error('CANCELLED'));
      else resolve(hash.digest('hex'));
    });
  });
}

/**
 * Computes 64-bit pHash (two uint32) from 32×32 grayscale raw bytes (1024 bytes).
 * @param {Buffer} buf
 */
function phashFromGray32(buf) {
  if (buf.length !== 1024) return null;
  const tmp = new Float64Array(32 * 8);
  for (let y = 0; y < 32; y++) {
    const rowOff = y * 32;
    const outOff = y * 8;
    for (let v = 0; v < 8; v++) {
      const cosV = DCT_COS[v];
      let sum = 0;
      for (let x = 0; x < 32; x++) sum += buf[rowOff + x] * cosV[x];
      tmp[outOff + v] = sum;
    }
  }
  const coeff = new Float64Array(64);
  for (let u = 0; u < 8; u++) {
    const cosU = DCT_COS[u];
    const outOff = u * 8;
    for (let v = 0; v < 8; v++) {
      let sum = 0;
      for (let y = 0; y < 32; y++) sum += tmp[y * 8 + v] * cosU[y];
      coeff[outOff + v] = sum;
    }
  }
  const ac = Float64Array.from(coeff.subarray(1)).sort();
  const median = ac[31]; // 63 elements → index 31 is the exact median
  let hi = 0;
  let lo = 0;
  for (let i = 0; i < 32; i++) if (coeff[i] >= median) hi |= 1 << i;
  for (let i = 0; i < 32; i++) if (coeff[32 + i] >= median) lo |= 1 << i;
  return { hi: hi >>> 0, lo: lo >>> 0 };
}

/**
 * Decodes an image to 32×32 grayscale via ffmpeg and computes its 64-bit pHash.
 * @param {string} file
 * @param {AbortSignal | undefined} signal
 * @param {Set<import('node:child_process').ChildProcess>} active
 */
async function phashFile(file, signal, active) {
  if (signal?.aborted) throw new Error('CANCELLED');
  const { child, done } = start(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-vf', 'scale=32:32:flags=area,format=gray', '-frames:v', '1', '-f', 'rawvideo', '-'],
    { binary: true },
  );
  active.add(child);
  /** @type {Buffer[]} */
  const chunks = [];
  let totalBytes = 0;
  child.stdout.on('data', (/** @type {Buffer} */ chunk) => {
    if (totalBytes < 2048) {
      chunks.push(chunk);
      totalBytes += chunk.length;
    }
  });
  try {
    const { code } = await done;
    if (signal?.aborted) throw new Error('CANCELLED');
    if (code !== 0 || totalBytes !== 1024) return null;
    return phashFromGray32(Buffer.concat(chunks, 1024));
  } catch (err) {
    if (signal?.aborted) throw new Error('CANCELLED');
    throw err;
  } finally {
    active.delete(child);
  }
}

/** 32-bit population count (SWAR). @param {number} x */
function popcount32(x) {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Box IoU for [x, y, w, h] pixel boxes. @param {number[]} a @param {number[]} b */
function boxIoU(a, b) {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  if (x2 <= x1 || y2 <= y1) return 0;
  const inter = (x2 - x1) * (y2 - y1);
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * @typedef {{
 *   rel: string,
 *   absPath: string,
 *   split: SplitValue,
 *   width: number,
 *   height: number,
 *   objects: QualityObj[],
 *   labelFile: string | null,
 *   sourceId?: number | string,
 *   cocoJsonKey?: string,
 *   cocoFile?: string,
 *   skipped?: string,
 * }} InternalItem
 */

/**
 * @typedef {{
 *   dir: string,
 *   format: QualityFormat,
 *   items: { absPath: string, labelFile: string | null, sourceId?: number | string, cocoJsonKey?: string, cocoFile?: string, skipped?: string }[],
 *   cocoJsonPaths: string[],
 *   cleanPlan: { exact: number[], near: number[], leaks: number[], labelErrors: number[] },
 * }} CleanState
 */

/**
 * Analyzes an image dataset (YOLO, COCO or LabelMe) for duplicates, split leakage, label issues and class balance.
 * @param {string} dir
 * @param {{ format?: QualityFormat, nearThreshold?: number, concurrency?: number }} [options]
 * @param {{ signal?: AbortSignal, onProgress?: (phase: 'read' | 'hash' | 'compare' | 'labels', done: number, total: number) => void }} [hooks]
 */
export async function analyze(dir, { format, nearThreshold = 10, concurrency } = {}, { signal, onProgress } = {}) {
  if (signal?.aborted) throw new Error('CANCELLED');
  const rootDir = path.resolve(dir);
  const fmt = format ?? (await detectFormat(rootDir));
  if (fmt !== 'yolo' && fmt !== 'coco' && fmt !== 'labelme') throw new Error('QUALITY_INVALID');

  const defaultConc = Math.max(2, Math.min(8, availableParallelism() - 2));
  const poolSize = typeof concurrency === 'number' && Number.isFinite(concurrency) && concurrency >= 1 ? Math.floor(concurrency) : defaultConc;

  /** @type {string[]} */
  const categories = [];
  /** @type {InternalItem[]} */
  const internalItems = [];
  /** @type {{ code: string, itemRef: InternalItem | null, detail?: string }[]} */
  const pendingIssues = [];
  /** @type {string[]} */
  const cocoJsonPaths = [];

  // 1. Read dataset
  onProgress?.('read', 0, 0);
  if (fmt === 'yolo') {
    const imageRoot = (await isDir(path.join(rootDir, 'images'))) ? path.join(rootDir, 'images') : rootDir;
    const labelsRoot = (await isDir(path.join(rootDir, 'labels'))) ? path.join(rootDir, 'labels') : imageRoot;
    /** @type {{ code: string, file: string | null }[]} */
    const rawIssues = [];
    let ds;
    try {
      ds = await readYolo(rootDir, {
        signal,
        onProgress: (done, total) => onProgress?.('read', done, total),
        onIssue: (code, file) => rawIssues.push({ code, file }),
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'CONVERT_INVALID') throw new Error('QUALITY_INVALID');
      throw err;
    }
    categories.push(...ds.categories);
    /** @type {Map<string, InternalItem>} */
    const byFile = new Map();
    for (const im of ds.images) {
      const absPath = path.join(imageRoot, ...im.file.split('/'));
      /** @type {InternalItem} */
      const item = {
        rel: im.file,
        absPath,
        split: splitOf(im.file),
        width: im.width,
        height: im.height,
        objects: im.objects.map((o) => ({ category: o.category, bbox: o.bbox })),
        labelFile: im.labelFile ?? null,
      };
      internalItems.push(item);
      byFile.set(im.file, item);
    }
    for (const iss of rawIssues) {
      const mapped = iss.code === 'noSize' ? 'unreadableImage' : iss.code;
      if ((iss.code === 'noSize' || iss.code === 'badLabelFile') && iss.file && !byFile.has(iss.file)) {
        const absPath = path.join(imageRoot, ...iss.file.split('/'));
        const labelFile = await findYoloLabelFile(rootDir, imageRoot, labelsRoot, iss.file);
        /** @type {InternalItem} */
        const skippedItem = {
          rel: iss.file,
          absPath,
          split: splitOf(iss.file),
          width: 0,
          height: 0,
          objects: [],
          labelFile,
          skipped: mapped,
        };
        internalItems.push(skippedItem);
        byFile.set(iss.file, skippedItem);
      }
      const itemRef = iss.file !== null ? (byFile.get(iss.file) ?? null) : null;
      pendingIssues.push({
        code: mapped,
        itemRef,
        ...(itemRef === null && iss.file !== null ? { detail: iss.file } : {}),
      });
    }
    onProgress?.('read', internalItems.length, internalItems.length);
  } else if (fmt === 'labelme') {
    /** @type {{ code: string, file: string | null }[]} */
    const rawIssues = [];
    let ds;
    try {
      ds = await readLabelme(rootDir, {
        signal,
        onProgress: (done, total) => onProgress?.('read', done, total),
        onIssue: (code, file) => rawIssues.push({ code, file }),
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'CONVERT_INVALID') throw new Error('QUALITY_INVALID');
      throw err;
    }
    categories.push(...ds.categories);
    /** @type {Map<string, InternalItem>} */
    const byFile = new Map();
    for (const im of ds.images) {
      const absPath = path.join(rootDir, ...im.file.split('/'));
      /** @type {InternalItem} */
      const item = {
        rel: im.file,
        absPath,
        split: splitOf(im.file),
        width: im.width,
        height: im.height,
        objects: im.objects.map((o) => ({ category: o.category, bbox: o.bbox })),
        labelFile: im.labelFile ?? null,
      };
      internalItems.push(item);
      byFile.set(im.file, item);
    }
    for (const iss of rawIssues) {
      const mapped = iss.code === 'noSize' ? 'unreadableImage' : iss.code;
      if ((iss.code === 'noSize' || iss.code === 'badLabelFile') && iss.file && !byFile.has(iss.file)) {
        const absPath = path.join(rootDir, ...iss.file.split('/'));
        const lbl = path.resolve(labelPath(absPath));
        const labelFile = (await isRegularFile(lbl)) ? lbl : null;
        /** @type {InternalItem} */
        const skippedItem = {
          rel: iss.file,
          absPath,
          split: splitOf(iss.file),
          width: 0,
          height: 0,
          objects: [],
          labelFile,
          skipped: mapped,
        };
        internalItems.push(skippedItem);
        byFile.set(iss.file, skippedItem);
      }
      const itemRef = iss.file !== null ? (byFile.get(iss.file) ?? null) : null;
      pendingIssues.push({
        code: mapped,
        itemRef,
        ...(itemRef === null && iss.file !== null ? { detail: iss.file } : {}),
      });
    }
    onProgress?.('read', internalItems.length, internalItems.length);
  } else {
    // COCO: load every valid COCO detection JSON in dir and direct subdirs
    const realRoot = await realpath(rootDir);
    const { candidates, sawTooLarge } = await listJsonCandidates(rootDir, signal);
    /** @type {Map<string, number>} */
    const catIndex = new Map();
    let validJsonCount = 0;
    for (let ci = 0; ci < candidates.length; ci++) {
      if (signal?.aborted) throw new Error('CANCELLED');
      onProgress?.('read', ci, candidates.length);
      const jsonPath = candidates[ci];
      /** @type {{ code: string, file: string | null }[]} */
      const rawIssues = [];
      let ds;
      try {
        ds = await readCoco(jsonPath, { onIssue: (code, file) => rawIssues.push({ code, file }) });
      } catch (err) {
        if (err instanceof Error && err.message === 'COCO_TOO_LARGE') throw err;
        if (err instanceof Error && err.message === 'CONVERT_INVALID') continue;
        throw err;
      }
      validJsonCount++;
      cocoJsonPaths.push(jsonPath);
      const cocoJsonKey = normKey(jsonPath);
      const jsonDir = path.dirname(jsonPath);
      const folderName = normKey(jsonDir) === normKey(rootDir) ? '' : path.basename(jsonDir);
      const jsonBase = path.parse(jsonPath).name;
      const split = (folderName ? splitOf(folderName) : null) ?? splitOf(jsonBase);

      /** @type {number[]} */
      const localCatMap = ds.categories.map((name) => {
        let idx = catIndex.get(name);
        if (idx === undefined) {
          idx = categories.length;
          catIndex.set(name, idx);
          categories.push(name);
        }
        return idx;
      });

      /** @type {Map<string, InternalItem>} */
      const byCocoFile = new Map();
      for (const im of ds.images) {
        if (signal?.aborted) throw new Error('CANCELLED');
        const resolved = await resolveCocoImage(rootDir, realRoot, jsonDir, jsonBase, im.file);
        if (!resolved) {
          pendingIssues.push({ code: 'missingImageFile', itemRef: null, detail: im.file });
          continue;
        }
        const rel = path.relative(rootDir, resolved).split(path.sep).join('/');
        /** @type {InternalItem} */
        const item = {
          rel,
          absPath: resolved,
          split,
          width: im.width,
          height: im.height,
          objects: im.objects.map((o) => ({ category: localCatMap[o.category], bbox: o.bbox })),
          labelFile: null,
          sourceId: im.sourceId,
          cocoJsonKey,
          cocoFile: im.file,
        };
        internalItems.push(item);
        if (!byCocoFile.has(im.file)) byCocoFile.set(im.file, item);
      }
      for (const iss of rawIssues) {
        const mapped = iss.code === 'noSize' ? 'unreadableImage' : iss.code;
        if (iss.code === 'noSize' && iss.file && !byCocoFile.has(iss.file)) {
          const resolved = await resolveCocoImage(rootDir, realRoot, jsonDir, jsonBase, iss.file);
          if (resolved) {
            const rel = path.relative(rootDir, resolved).split(path.sep).join('/');
            /** @type {InternalItem} */
            const skippedItem = {
              rel,
              absPath: resolved,
              split,
              width: 0,
              height: 0,
              objects: [],
              labelFile: null,
              cocoJsonKey,
              cocoFile: iss.file,
              skipped: mapped,
            };
            internalItems.push(skippedItem);
            byCocoFile.set(iss.file, skippedItem);
          } else {
            pendingIssues.push({ code: 'missingImageFile', itemRef: null, detail: iss.file });
          }
        }
        const itemRef = iss.file !== null ? (byCocoFile.get(iss.file) ?? null) : null;
        pendingIssues.push({
          code: mapped,
          itemRef,
          ...(itemRef === null && iss.file !== null ? { detail: iss.file } : {}),
        });
      }
    }
    if (validJsonCount === 0) throw new Error(sawTooLarge ? 'COCO_TOO_LARGE' : 'QUALITY_INVALID');
    onProgress?.('read', candidates.length, candidates.length);
  }

  if (signal?.aborted) throw new Error('CANCELLED');
  if (internalItems.length === 0) throw new Error('QUALITY_INVALID');

  // Deterministic sort by rel
  internalItems.sort((a, b) => {
    const c = compareNatural(a.rel, b.rel);
    if (c !== 0) return c;
    const sa = SPLIT_PRIORITY[splitName(a.split)] - SPLIT_PRIORITY[splitName(b.split)];
    if (sa !== 0) return sa;
    return String(a.sourceId ?? '').localeCompare(String(b.sourceId ?? ''));
  });

  const itemIndexMap = new Map(internalItems.map((it, idx) => [it, idx]));
  const totalItems = internalItems.length;

  /** @type {Record<string, { severity: Severity, count: number, samples: QualityIssue[] }>} */
  const issues = {};
  /** @type {Set<number>} */
  const errorItemSet = new Set();
  /** @type {Set<number>} */
  const warningItemSet = new Set();
  /** @type {Set<number>} */
  const unreadableItemSet = new Set();

  /**
   * @param {string} code
   * @param {number | null} item
   * @param {number} [object]
   * @param {string} [detail]
   */
  function addIssue(code, item, object, detail) {
    const severity = SEVERITY[code] ?? 'warning';
    let entry = issues[code];
    if (!entry) {
      entry = { severity, count: 0, samples: [] };
      issues[code] = entry;
    }
    entry.count++;
    if (entry.samples.length < MAX_SAMPLES) {
      /** @type {QualityIssue} */
      const sample = { code, item };
      if (object !== undefined) sample.object = object;
      if (detail !== undefined) sample.detail = detail;
      entry.samples.push(sample);
    }
    if (item !== null) {
      if (severity === 'error') errorItemSet.add(item);
      if (severity === 'warning') warningItemSet.add(item);
      if (code === 'unreadableImage') unreadableItemSet.add(item);
    }
  }

  for (const p of pendingIssues) {
    const idx = p.itemRef ? (itemIndexMap.get(p.itemRef) ?? null) : null;
    addIssue(p.code, idx, undefined, p.detail);
  }

  // 2. Hash: SHA-256 for all items, then pHash for unique SHA-256 representatives via ffmpeg
  onProgress?.('hash', 0, totalItems);
  /** @type {(string | null)[]} */
  const exactHashes = new Array(totalItems).fill(null);
  {
    let nextIdx = 0;
    const workers = Array.from({ length: Math.min(poolSize, totalItems) }, async () => {
      while (true) {
        if (signal?.aborted) throw new Error('CANCELLED');
        const idx = nextIdx++;
        if (idx >= totalItems) return;
        try {
          exactHashes[idx] = await sha256File(internalItems[idx].absPath, signal);
        } catch (err) {
          if (signal?.aborted || (err instanceof Error && err.message === 'CANCELLED')) throw new Error('CANCELLED');
          if (!unreadableItemSet.has(idx)) addIssue('unreadableImage', idx);
        }
      }
    });
    await Promise.all(workers);
  }
  if (signal?.aborted) throw new Error('CANCELLED');

  // Build exact-hash buckets
  /** @type {Map<string, number[]>} */
  const exactMap = new Map();
  for (let i = 0; i < totalItems; i++) {
    const h = exactHashes[i];
    if (!h) continue;
    let list = exactMap.get(h);
    if (!list) {
      list = [];
      exactMap.set(h, list);
    }
    list.push(i);
  }

  /** @type {{ hash: string, members: number[], phash: { hi: number, lo: number } | null }[]} */
  const buckets = [...exactMap.entries()].map(([hash, members]) => ({ hash, members, phash: null }));

  let nearChecked = false;
  /** @type {'FFMPEG_NOT_FOUND' | 'TOO_MANY' | undefined} */
  let nearSkipReason;

  if (buckets.length > MAX_NEAR_REPS) {
    nearChecked = false;
    nearSkipReason = 'TOO_MANY';
    onProgress?.('hash', totalItems, totalItems);
  } else {
    let ffmpegMissing = false;
    /** @type {Set<import('node:child_process').ChildProcess>} */
    const activeChildren = new Set();
    const killAll = () => {
      for (const ch of activeChildren) {
        try {
          ch.kill();
        } catch {}
      }
    };
    signal?.addEventListener('abort', killAll, { once: true });
    let nextBucket = 0;
    let hashedItems = totalItems - buckets.reduce((s, b) => s + b.members.length, 0);
    try {
      const workers = Array.from({ length: Math.min(poolSize, buckets.length) }, async () => {
        while (true) {
          if (signal?.aborted) throw new Error('CANCELLED');
          if (ffmpegMissing) return;
          const bi = nextBucket++;
          if (bi >= buckets.length) return;
          const bucket = buckets[bi];
          try {
            const ph = await phashFile(internalItems[bucket.members[0]].absPath, signal, activeChildren);
            if (signal?.aborted) throw new Error('CANCELLED');
            bucket.phash = ph;
            if (!ph) {
              for (const idx of bucket.members) {
                if (!unreadableItemSet.has(idx)) addIssue('unreadableImage', idx);
              }
            }
          } catch (err) {
            if (signal?.aborted || (err instanceof Error && err.message === 'CANCELLED')) throw new Error('CANCELLED');
            if (err instanceof Error && err.message === 'FFMPEG_NOT_FOUND') {
              ffmpegMissing = true;
              killAll();
              return;
            }
            for (const idx of bucket.members) {
              if (!unreadableItemSet.has(idx)) addIssue('unreadableImage', idx);
            }
          }
          hashedItems += bucket.members.length;
          onProgress?.('hash', Math.min(hashedItems, totalItems), totalItems);
        }
      });
      await Promise.all(workers);
    } finally {
      signal?.removeEventListener('abort', killAll);
      killAll();
    }
    if (signal?.aborted) throw new Error('CANCELLED');
    if (ffmpegMissing) {
      nearChecked = false;
      nearSkipReason = 'FFMPEG_NOT_FOUND';
    } else {
      nearChecked = true;
    }
    onProgress?.('hash', totalItems, totalItems);
  }

  /** @param {number[]} indices @returns {SplitName[]} */
  const splitsOf = (indices) =>
    /** @type {SplitName[]} */ ([...new Set(indices.map((i) => splitName(internalItems[i].split)))].sort());

  // Exact duplicate groups
  /** @type {QualityGroup[]} */
  const exactGroups = [];
  /** @type {number[]} bucket index for each exact group */
  const exactGroupBuckets = [];
  for (let bi = 0; bi < buckets.length; bi++) {
    const b = buckets[bi];
    if (b.members.length >= 2) {
      exactGroups.push({ items: [...b.members], distance: 0, splits: splitsOf(b.members) });
      exactGroupBuckets.push(bi);
    }
  }

  // 3. Compare: O(n^2) union-find over representatives with valid pHash
  /** @type {QualityGroup[]} */
  const nearGroups = [];
  /** @type {number[][][]} for each near group, list of member-index arrays (one per representative bucket) */
  const nearGroupRepBuckets = [];
  /** @type {Set<number>} exact-hash bucket indices belonging to a near group */
  const bucketInNearGroup = new Set();

  if (nearChecked) {
    /** @type {number[]} */
    const repBucketIndices = [];
    for (let bi = 0; bi < buckets.length; bi++) {
      if (buckets[bi].phash) repBucketIndices.push(bi);
    }
    const n = repBucketIndices.length;
    const his = new Uint32Array(n);
    const los = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      const ph = /** @type {{ hi: number, lo: number }} */ (buckets[repBucketIndices[i]].phash);
      his[i] = ph.hi;
      los[i] = ph.lo;
    }
    const parent = new Int32Array(n);
    const rank = new Uint8Array(n);
    const maxDist = new Uint8Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;

    /** @param {number} x */
    const find = (x) => {
      let r = x;
      while (parent[r] !== r) r = parent[r];
      while (parent[x] !== r) {
        const next = parent[x];
        parent[x] = r;
        x = next;
      }
      return r;
    };

    for (let i = 0; i < n; i++) {
      if (i % 1000 === 0) {
        if (i > 0) await new Promise((resolve) => setImmediate(resolve));
        if (signal?.aborted) throw new Error('CANCELLED');
        onProgress?.('compare', i, n);
      }
      const hi = his[i];
      const lo = los[i];
      for (let j = i + 1; j < n; j++) {
        const d = popcount32(hi ^ his[j]) + popcount32(lo ^ los[j]);
        if (d <= nearThreshold) {
          let ra = find(i);
          let rb = find(j);
          if (ra !== rb) {
            if (rank[ra] < rank[rb]) {
              const t = ra;
              ra = rb;
              rb = t;
            }
            parent[rb] = ra;
            if (rank[ra] === rank[rb]) rank[ra]++;
            maxDist[ra] = Math.max(maxDist[ra], maxDist[rb], d);
          } else if (d > maxDist[ra]) {
            maxDist[ra] = d;
          }
        }
      }
    }
    if (signal?.aborted) throw new Error('CANCELLED');
    onProgress?.('compare', n, n);

    /** @type {Map<number, number[]>} root -> list of rep indices (0..n-1) */
    const compMap = new Map();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      let list = compMap.get(r);
      if (!list) {
        list = [];
        compMap.set(r, list);
      }
      list.push(i);
    }

    /** @type {{ group: QualityGroup, repBuckets: number[][] }[]} */
    const builtNear = [];
    for (const [root, repIds] of compMap.entries()) {
      if (repIds.length < 2) continue;
      /** @type {number[][]} */
      const repBuckets = [];
      /** @type {number[]} */
      const allItems = [];
      for (const ri of repIds) {
        const bi = repBucketIndices[ri];
        bucketInNearGroup.add(bi);
        repBuckets.push(buckets[bi].members);
        for (const idx of buckets[bi].members) allItems.push(idx);
      }
      allItems.sort((a, b) => a - b);
      builtNear.push({
        group: { items: allItems, distance: maxDist[root], splits: splitsOf(allItems) },
        repBuckets,
      });
    }
    builtNear.sort((a, b) => a.group.items[0] - b.group.items[0]);
    for (const entry of builtNear) {
      nearGroups.push(entry.group);
      nearGroupRepBuckets.push(entry.repBuckets);
    }
  } else {
    onProgress?.('compare', 0, 0);
  }

  // Leak groups: exact (not subsumed by a near group) or near groups spanning >= 2 distinct non-null splits
  /** @param {QualityGroup} g */
  const isLeak = (g) => g.splits.filter((s) => s !== 'none').length >= 2;
  /** @type {QualityGroup[]} */
  const leaks = [];
  for (let ei = 0; ei < exactGroups.length; ei++) {
    if (bucketInNearGroup.has(exactGroupBuckets[ei])) continue;
    if (isLeak(exactGroups[ei])) leaks.push(exactGroups[ei]);
  }
  for (const ng of nearGroups) {
    if (isLeak(ng)) leaks.push(ng);
  }
  leaks.sort((a, b) => a.items[0] - b.items[0]);

  /** Helper: pick best item index by split priority (train > val > test > none), then rel order (index). @param {number[]} indices */
  const pickBestItem = (indices) => {
    let best = indices[0];
    let bestPri = SPLIT_PRIORITY[splitName(internalItems[best].split)];
    for (let k = 1; k < indices.length; k++) {
      const idx = indices[k];
      const pri = SPLIT_PRIORITY[splitName(internalItems[idx].split)];
      if (pri < bestPri || (pri === bestPri && idx < best)) {
        best = idx;
        bestPri = pri;
      }
    }
    return best;
  };

  // 4. Label checks
  onProgress?.('labels', 0, totalItems);
  /** @type {{ itemIdx: number, objIdx: number, w: number, h: number }[][]} */
  const boxesByClass = Array.from({ length: categories.length }, () => []);

  for (let i = 0; i < totalItems; i++) {
    if (i % 1000 === 0) {
      if (signal?.aborted) throw new Error('CANCELLED');
      onProgress?.('labels', i, totalItems);
    }
    const item = internalItems[i];
    if (item.skipped) continue;
    if (item.width < 10 || item.height < 10) {
      addIssue('tinyImage', i, undefined, `${item.width}x${item.height}`);
    }
    const objs = item.objects;
    for (let oi = 0; oi < objs.length; oi++) {
      const o = objs[oi];
      const [, , w, h] = o.bbox;
      if (w < 1 || h < 1) {
        addIssue('tinyBox', i, oi, categories[o.category]);
      }
      if (w > 0 && h > 0 && o.category >= 0 && o.category < boxesByClass.length) {
        boxesByClass[o.category].push({ itemIdx: i, objIdx: oi, w, h });
      }
    }
    if (objs.length > 1 && objs.length <= MAX_PAIR_OBJECTS) {
      for (let a = 0; a < objs.length; a++) {
        const ba = objs[a].bbox;
        const ax2 = ba[0] + ba[2];
        const ay2 = ba[1] + ba[3];
        for (let b = a + 1; b < objs.length; b++) {
          const bb = objs[b].bbox;
          if (ax2 <= bb[0] || bb[0] + bb[2] <= ba[0] || ay2 <= bb[1] || bb[1] + bb[3] <= ba[1]) continue;
          if (boxIoU(ba, bb) >= NEAR_IOU_THRESHOLD) {
            if (objs[a].category === objs[b].category) {
              addIssue('duplicateLabel', i, b, categories[objs[b].category]);
            } else {
              addIssue('conflictLabel', i, b, `${categories[objs[a].category]} / ${categories[objs[b].category]}`);
            }
          }
        }
      }
    }
  }

  // Size outliers per class (classes with >= 20 boxes, |z| > 5 on ln(area) or ln(w/h) with population std)
  for (let c = 0; c < boxesByClass.length; c++) {
    const list = boxesByClass[c];
    const m = list.length;
    if (m < 20) continue;
    const logArea = new Float64Array(m);
    const logAspect = new Float64Array(m);
    let sumA = 0;
    let sumR = 0;
    for (let k = 0; k < m; k++) {
      const la = Math.log(list[k].w * list[k].h);
      const lr = Math.log(list[k].w / list[k].h);
      logArea[k] = la;
      logAspect[k] = lr;
      sumA += la;
      sumR += lr;
    }
    const meanA = sumA / m;
    const meanR = sumR / m;
    let varA = 0;
    let varR = 0;
    for (let k = 0; k < m; k++) {
      const da = logArea[k] - meanA;
      const dr = logAspect[k] - meanR;
      varA += da * da;
      varR += dr * dr;
    }
    const stdA = Math.sqrt(varA / m);
    const stdR = Math.sqrt(varR / m);
    const thrA = 5 * stdA;
    const thrR = 5 * stdR;
    for (let k = 0; k < m; k++) {
      if ((stdA > 0 && Math.abs(logArea[k] - meanA) > thrA) || (stdR > 0 && Math.abs(logAspect[k] - meanR) > thrR)) {
        addIssue('sizeOutlier', list[k].itemIdx, list[k].objIdx, categories[c]);
      }
    }
  }

  // Inconsistent duplicates (exact groups whose non-skipped members have differing sorted class lists)
  for (const g of exactGroups) {
    const valid = g.items.filter((idx) => !internalItems[idx].skipped);
    if (valid.length < 2) continue;
    const refIdx = pickBestItem(valid);
    /** @param {number} idx */
    const sigOf = (idx) =>
      internalItems[idx].objects
        .map((o) => o.category)
        .sort((a, b) => a - b)
        .join(',');
    const refSig = sigOf(refIdx);
    for (const idx of valid) {
      if (idx === refIdx) continue;
      if (sigOf(idx) !== refSig) {
        addIssue('inconsistentDuplicate', idx, undefined, internalItems[refIdx].rel);
      }
    }
  }

  if (signal?.aborted) throw new Error('CANCELLED');
  onProgress?.('labels', totalItems, totalItems);

  // 5. Counts & class balance
  const bySplit = { train: 0, val: 0, test: 0, none: 0 };
  let labeled = 0;
  let background = 0;
  let totalObjects = 0;
  const classStats = categories.map((name) => ({
    name,
    instances: 0,
    images: 0,
    bySplit: { train: 0, val: 0, test: 0, none: 0 },
  }));

  for (let i = 0; i < totalItems; i++) {
    const item = internalItems[i];
    const sp = splitName(item.split);
    bySplit[sp]++;
    if (item.skipped) continue;
    if (item.objects.length > 0) labeled++;
    else background++;
    totalObjects += item.objects.length;
    /** @type {Set<number>} */
    const seenClasses = new Set();
    for (const o of item.objects) {
      const cs = classStats[o.category];
      if (!cs) continue;
      cs.instances++;
      cs.bySplit[sp]++;
      seenClasses.add(o.category);
    }
    for (const c of seenClasses) classStats[c].images++;
  }

  const usedClasses = classStats.filter((c) => c.instances > 0);
  let imbalanceRatio = null;
  let entropy = null;
  if (usedClasses.length >= 2) {
    let maxInst = -Infinity;
    let minInst = Infinity;
    let sumInst = 0;
    for (const c of usedClasses) {
      if (c.instances > maxInst) maxInst = c.instances;
      if (c.instances < minInst) minInst = c.instances;
      sumInst += c.instances;
    }
    imbalanceRatio = maxInst / minInst;
    let h = 0;
    for (const c of usedClasses) {
      const p = c.instances / sumInst;
      h -= p * Math.log(p);
    }
    entropy = h / Math.log(usedClasses.length);
  }
  const unused = [];
  /** @type {{ class: number, split: 'val' | 'test' }[]} */
  const missingInSplit = [];
  for (let c = 0; c < classStats.length; c++) {
    if (classStats[c].instances === 0) unused.push(c);
    if (classStats[c].bySplit.train > 0) {
      if (bySplit.val > 0 && classStats[c].bySplit.val === 0) missingInSplit.push({ class: c, split: 'val' });
      if (bySplit.test > 0 && classStats[c].bySplit.test === 0) missingInSplit.push({ class: c, split: 'test' });
    }
  }

  // 6. Clean plan
  /** @type {number[]} */
  const planExact = [];
  for (const g of exactGroups) {
    const keep = pickBestItem(g.items);
    for (const idx of g.items) if (idx !== keep) planExact.push(idx);
  }
  planExact.sort((a, b) => a - b);

  /** @type {number[]} */
  const planNear = [];
  for (const repBuckets of nearGroupRepBuckets) {
    let keepBucketIdx = 0;
    let keepItem = pickBestItem(repBuckets[0]);
    let keepPri = SPLIT_PRIORITY[splitName(internalItems[keepItem].split)];
    for (let r = 1; r < repBuckets.length; r++) {
      const candItem = pickBestItem(repBuckets[r]);
      const candPri = SPLIT_PRIORITY[splitName(internalItems[candItem].split)];
      if (candPri < keepPri || (candPri === keepPri && candItem < keepItem)) {
        keepBucketIdx = r;
        keepItem = candItem;
        keepPri = candPri;
      }
    }
    for (let r = 0; r < repBuckets.length; r++) {
      if (r === keepBucketIdx) continue;
      for (const idx of repBuckets[r]) planNear.push(idx);
    }
  }
  planNear.sort((a, b) => a - b);

  /** @type {Set<number>} */
  const planLeakSet = new Set();
  for (const g of leaks) {
    let bestPri = Infinity;
    for (const idx of g.items) {
      const pri = SPLIT_PRIORITY[splitName(internalItems[idx].split)];
      if (pri < bestPri) bestPri = pri;
    }
    for (const idx of g.items) {
      if (SPLIT_PRIORITY[splitName(internalItems[idx].split)] !== bestPri) planLeakSet.add(idx);
    }
  }
  const planLeaks = [...planLeakSet].sort((a, b) => a - b);
  const planLabelErrors = [...errorItemSet].sort((a, b) => a - b);

  const cleanPlan = {
    exact: planExact,
    near: planNear,
    leaks: planLeaks,
    labelErrors: planLabelErrors,
  };

  // 7. Metrics & report
  const exactDupImages = exactGroups.reduce((s, g) => s + (g.items.length - 1), 0);
  const nearDupImages = nearGroupRepBuckets.reduce((s, reps) => s + (reps.length - 1), 0);
  const minInstances = usedClasses.length > 0 ? Math.min(...usedClasses.map((c) => c.instances)) : null;
  const missingInVal = missingInSplit.filter((m) => m.split === 'val').length;

  const report = {
    format: fmt,
    categories,
    items: internalItems.map((it) => ({
      rel: it.rel,
      split: it.split,
      width: it.width,
      height: it.height,
      objects: it.objects.length,
      ...(it.skipped ? { skipped: it.skipped } : {}),
    })),
    counts: {
      images: totalItems,
      labeled,
      background,
      objects: totalObjects,
      unreadable: unreadableItemSet.size,
      bySplit,
    },
    nearThreshold,
    nearChecked,
    ...(nearSkipReason ? { nearSkipReason } : {}),
    duplicates: {
      exact: exactGroups,
      near: nearGroups,
    },
    leaks,
    issues,
    balance: {
      classes: classStats,
      imbalanceRatio,
      entropy,
      unused,
      missingInSplit,
    },
    metrics: {
      exactDupImages,
      nearDupImages,
      leakedImages: cleanPlan.leaks.length,
      errorImages: errorItemSet.size,
      warningImages: warningItemSet.size,
      imbalanceRatio,
      minInstances,
      missingInVal,
    },
    cleanPlan,
  };

  const paths = internalItems.map((it) => it.absPath);
  /** @type {CleanState} */
  const state = {
    dir: rootDir,
    format: fmt,
    items: internalItems.map((it) => ({
      absPath: it.absPath,
      labelFile: it.labelFile,
      ...(it.sourceId !== undefined ? { sourceId: it.sourceId } : {}),
      ...(it.cocoJsonKey !== undefined ? { cocoJsonKey: it.cocoJsonKey } : {}),
      ...(it.cocoFile !== undefined ? { cocoFile: it.cocoFile } : {}),
      ...(it.skipped !== undefined ? { skipped: it.skipped } : {}),
    })),
    cocoJsonPaths,
    cleanPlan,
  };

  return { report, paths, state };
}

/**
 * Recursively collects non-symlink subdirectories and regular files under rootDir.
 * @param {string} rootDir
 * @param {string} rel
 * @param {string[]} dirs
 * @param {string[]} files
 * @param {AbortSignal} [signal]
 */
async function walkTree(rootDir, rel, dirs, files, signal) {
  if (signal?.aborted) throw new Error('CANCELLED');
  const cur = rel ? path.join(rootDir, rel) : rootDir;
  const entries = await readdir(cur, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue; // never follow symlinks
    const childRel = rel ? path.join(rel, entry.name) : entry.name;
    if (entry.isDirectory()) {
      dirs.push(childRel);
      await walkTree(rootDir, childRel, dirs, files, signal);
    } else if (entry.isFile()) {
      files.push(childRel);
    }
  }
}

/**
 * Writes a cleaned copy of the dataset to `<dir>_clean` (`-2`, `-3` …), leaving the source folder untouched.
 * @param {CleanState | { state: CleanState }} stateOrResult
 * @param {{ exact?: boolean, near?: boolean, leaks?: boolean, labelErrors?: boolean }} choices
 * @param {{ signal?: AbortSignal, onProgress?: (phase: 'clean', done: number, total: number) => void }} [hooks]
 */
export async function writeCleanCopy(stateOrResult, choices, { signal, onProgress } = {}) {
  if (signal?.aborted) throw new Error('CANCELLED');
  /** @type {CleanState | null} */
  const state =
    stateOrResult && typeof stateOrResult === 'object' && 'state' in stateOrResult && stateOrResult.state
      ? stateOrResult.state
      : /** @type {CleanState | null} */ (stateOrResult ?? null);
  if (!state || typeof state.dir !== 'string' || !Array.isArray(state.items) || !state.cleanPlan) {
    throw new Error('QUALITY_INVALID');
  }

  /** @type {Set<number>} */
  const dropSet = new Set();
  if (choices?.exact) for (const idx of state.cleanPlan.exact) dropSet.add(idx);
  if (choices?.near) for (const idx of state.cleanPlan.near) dropSet.add(idx);
  if (choices?.leaks) for (const idx of state.cleanPlan.leaks) dropSet.add(idx);
  if (choices?.labelErrors) for (const idx of state.cleanPlan.labelErrors) dropSet.add(idx);

  // Protect files still referenced by kept items (e.g., two COCO entries pointing to one image file).
  /** @type {Set<string>} */
  const keptFileKeys = new Set();
  for (let i = 0; i < state.items.length; i++) {
    if (dropSet.has(i)) continue;
    const it = state.items[i];
    keptFileKeys.add(normKey(it.absPath));
    keptFileKeys.add(normKey(`${it.absPath}.mask.png`));
    if (it.labelFile) keptFileKeys.add(normKey(it.labelFile));
  }

  /** @type {Set<string>} */
  const skipFileKeys = new Set();
  /** @type {Map<string, { droppedIds: Set<number | string>, keptIds: Set<number | string>, droppedSkippedFiles: Set<string> }>} */
  const cocoFilterMap = new Map();
  for (const jp of state.cocoJsonPaths) {
    cocoFilterMap.set(normKey(jp), { droppedIds: new Set(), keptIds: new Set(), droppedSkippedFiles: new Set() });
  }

  for (let i = 0; i < state.items.length; i++) {
    const it = state.items[i];
    const dropped = dropSet.has(i);
    if (dropped) {
      const imgKey = normKey(it.absPath);
      if (!keptFileKeys.has(imgKey)) skipFileKeys.add(imgKey);
      const maskKey = normKey(`${it.absPath}.mask.png`);
      if (!keptFileKeys.has(maskKey)) skipFileKeys.add(maskKey);
      if (it.labelFile) {
        const lblKey = normKey(it.labelFile);
        if (!keptFileKeys.has(lblKey)) skipFileKeys.add(lblKey);
      }
      if (it.cocoJsonKey) {
        const entry = cocoFilterMap.get(it.cocoJsonKey);
        if (entry) {
          if (it.sourceId !== undefined) entry.droppedIds.add(it.sourceId);
          else if (it.cocoFile) entry.droppedSkippedFiles.add(it.cocoFile);
        }
      }
    } else if (it.cocoJsonKey && it.sourceId !== undefined) {
      cocoFilterMap.get(it.cocoJsonKey)?.keptIds.add(it.sourceId);
    }
  }

  /** @type {string[]} */
  const relDirs = [];
  /** @type {string[]} */
  const allRelFiles = [];
  await walkTree(state.dir, '', relDirs, allRelFiles, signal);

  /** @type {string[]} */
  const filesToWrite = [];
  for (const relFile of allRelFiles) {
    if (path.basename(relFile).toLowerCase().endsWith('.cache')) continue;
    const srcPath = path.join(state.dir, relFile);
    if (skipFileKeys.has(normKey(srcPath))) continue;
    filesToWrite.push(relFile);
  }

  if (signal?.aborted) throw new Error('CANCELLED');
  const outDir = await createUniqueDir(`${state.dir}_clean`);
  let copied = 0;
  try {
    for (const relDir of relDirs) {
      if (signal?.aborted) throw new Error('CANCELLED');
      const destDir = path.resolve(outDir, relDir);
      if (!isInside(outDir, destDir)) throw new Error('QUALITY_INVALID');
      await mkdir(destDir, { recursive: true });
    }
    const total = filesToWrite.length;
    const step = total > 500 ? Math.floor(total / 200) : 1;
    onProgress?.('clean', 0, total);
    for (let i = 0; i < total; i++) {
      if (signal?.aborted) throw new Error('CANCELLED');
      const relFile = filesToWrite[i];
      const srcPath = path.join(state.dir, relFile);
      const destPath = path.resolve(outDir, relFile);
      if (!isInside(outDir, destPath)) throw new Error('QUALITY_INVALID');
      await mkdir(path.dirname(destPath), { recursive: true });

      const cocoEntry = cocoFilterMap.get(normKey(srcPath));
      if (cocoEntry && (cocoEntry.droppedIds.size > 0 || cocoEntry.droppedSkippedFiles.size > 0)) {
        const rawText = await readFile(srcPath, 'utf8');
        const doc = JSON.parse(rawText.replace(/^\ufeff/, ''));
        const droppedIds = new Set(cocoEntry.droppedIds);
        /** @type {any[]} */
        const nextImages = [];
        for (const im of doc.images) {
          if (droppedIds.has(im.id)) continue;
          if (cocoEntry.droppedSkippedFiles.size > 0 && !cocoEntry.keptIds.has(im.id)) {
            const normFile = typeof im.file_name === 'string' ? im.file_name.replaceAll('\\', '/') : '';
            const w = typeof im.width === 'number' || (typeof im.width === 'string' && im.width.trim() !== '') ? Number(im.width) : NaN;
            const h = typeof im.height === 'number' || (typeof im.height === 'string' && im.height.trim() !== '') ? Number(im.height) : NaN;
            if (cocoEntry.droppedSkippedFiles.has(normFile) && !(Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0)) {
              droppedIds.add(im.id);
              continue;
            }
          }
          nextImages.push(im);
        }
        doc.images = nextImages;
        doc.annotations = doc.annotations.filter((/** @type {any} */ a) => !droppedIds.has(a.image_id));
        await writeFile(destPath, JSON.stringify(doc));
      } else {
        await copyFile(srcPath, destPath);
      }
      copied++;
      if ((i + 1) % step === 0 || i + 1 === total) onProgress?.('clean', i + 1, total);
    }
    if (signal?.aborted) throw new Error('CANCELLED');
    return { folder: path.basename(outDir), copied, removed: dropSet.size };
  } catch (err) {
    await rm(outDir, { recursive: true, force: true }).catch(() => {});
    throw signal?.aborted ? new Error('CANCELLED') : err;
  }
}
