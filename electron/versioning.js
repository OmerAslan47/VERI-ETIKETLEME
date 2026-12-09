// Versioning & review status core (module `versioning`; Electron-free, tests: versioning.test.js).
// Manages tracked dataset folders, multi-modality scanning, per-file review status, content-addressed label snapshots
// (DVC-like SHA-256 object store), diffs, backup-protected restores, auto-version pruning, crash-leftover/broken-file
// health checks and repairs, and append-only audit logs. All writes go through durable.js.
import { createHash } from 'node:crypto';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
} from 'node:fs/promises';
import path from 'node:path';
import { AUDIO_EXTENSIONS } from './audio-labels.js';
import { appendDurable, writeFileDurable } from './durable.js';
import { comparePaths, IMAGE_EXTENSIONS, isMaskFile } from './labelme.js';
import { CLOUD_EXTENSIONS, MESH_EXTENSIONS } from './pc3d.js';
import { TEXT_EXTENSIONS } from './text-labels.js';
import { TS_EXTENSIONS } from './timeseries.js';
import { VIDEO_EXTENSIONS } from './video.js';

export const INDEX_FORMAT = 'veri-etiketleme-versioning-index';
export const STATUS_FORMAT = 'veri-etiketleme-versioning-status';
export const STORE_VERSION = 1;
export const MAX_LABEL_BYTES = 64 * 1024 * 1024; // 64 MB
export const MAX_STORE_BYTES = 20 * 1024 * 1024; // 20 MB (index.json / status.json)
export const DEFAULT_SCAN_LIMIT = 200_000;
export const DEFAULT_PRUNE_KEEP = 100;
export const DEFAULT_LOG_LIMIT = 200;
export const TEMP_MIN_AGE_MS = 60_000;
export const AUTO_MINUTES = /** @type {const} */ ([5, 10, 30, 60]);
export const REVIEW_STATUSES = /** @type {const} */ (['draft', 'reviewed', 'approved']);
export const VERSION_KINDS = /** @type {const} */ (['manual', 'auto', 'before-restore']);
export const TEMP_SUFFIX_RE = /\.\d+(\.\d+)?(\.[a-z0-9]+)?\.tmp$/i;

const KEY_RE = /^[0-9a-f]{16}$/;
const VERSION_ID_RE = /^\d{6,}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_NOTE_LEN = 500;
const MAX_LOG_RELS = 50;
const VERIFY_CACHE_MAX_BYTES = 32 * 1024 * 1024;

const IMAGE_EXT_SET = new Set(IMAGE_EXTENSIONS);
const AUDIO_EXT_SET = new Set(AUDIO_EXTENSIONS);
const VIDEO_EXT_SET = new Set(VIDEO_EXTENSIONS);
const TEXT_EXT_SET = new Set(TEXT_EXTENSIONS);
const CLOUD_EXT_SET = new Set(/** @type {readonly string[]} */ (CLOUD_EXTENSIONS));
const MESH_EXT_SET = new Set(/** @type {readonly string[]} */ (MESH_EXTENSIONS));
const SERIES_EXT_SET = /** @type {Set<string>} */ (new Set(TS_EXTENSIONS.filter((e) => e === '.csv' || e === '.tsv')));

/** @typedef {'image' | 'audio' | 'video' | 'text' | 'cloud' | 'mesh' | 'series'} ItemKind */
/** @typedef {'draft' | 'reviewed' | 'approved'} ReviewStatus */
/** @typedef {'manual' | 'auto' | 'before-restore'} VersionKind */
/** @typedef {5 | 10 | 30 | 60} AutoMinutes */
/** @typedef {{ enabled: boolean, minutes: AutoMinutes }} AutoConfig */
/** @typedef {{ key: string, path: string, name: string, addedAt: string, auto: AutoConfig, lastVersionAt: string | null }} StoredTrack */
/** @typedef {StoredTrack & { exists: boolean }} TrackedFolder */
/** @typedef {{ rel: string, kind: ItemKind, labeled: boolean, labelFiles: string[] }} ScannedItem */
/** @typedef {{ rel: string, size: number, mtimeMs: number }} ScannedLabelFile */
/** @typedef {{ items: ScannedItem[], labelFiles: ScannedLabelFile[], tooLarge: string[], truncated: boolean }} ScanResult */
/** @typedef {{ status: ReviewStatus, at: string }} StatusEntry */
/** @typedef {{ items: Record<string, StatusEntry>, recovered?: boolean }} StatusData */
/** @typedef {[string, number, number]} FileTuple */
/** @typedef {{ id: string, createdAt: string, kind: VersionKind, note: string, files: Record<string, FileTuple>, counts: { files: number, bytes: number } }} VersionManifest */
/** @typedef {{ id: string, createdAt: string, kind: VersionKind, note: string, files: number, bytes: number, added: number, changed: number, removed: number }} VersionSummary */
/** @typedef {{ rel: string, change: 'modified' | 'deleted' | 'created' }} VersionDiffEntry */
/** @typedef {{ rel: string, size: number, mtimeMs: number }} StaleTempEntry */
/** @typedef {{ rel: string, reason: 'empty' | 'invalidJson' }} BrokenFileEntry */

/** @type {Map<string, Promise<void>>} */
const locks = new Map();
/** @type {Set<string>} */
const pendingRecovered = new Set();

/**
 * Serializes async operations per arbitrary lock key without leaking settled promises.
 * @template T
 * @param {string} lockKey
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function withLock(lockKey, fn) {
  const prev = locks.get(lockKey) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const settled = run.then(
    () => {
      if (locks.get(lockKey) === settled) locks.delete(lockKey);
    },
    () => {
      if (locks.get(lockKey) === settled) locks.delete(lockKey);
    },
  );
  locks.set(lockKey, settled);
  return run;
}

/** @param {string} p */
function normPathKey(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Serializes index.json operations for a storeRoot.
 * @template T
 * @param {string} storeRoot
 * @param {() => Promise<T>} fn
 */
function withIndexLock(storeRoot, fn) {
  return withLock(`${normPathKey(storeRoot)}::index`, fn);
}

/**
 * Serializes all state/version/restore/repair operations for one folder key.
 * @template T
 * @param {string} storeRoot
 * @param {string} key
 * @param {() => Promise<T>} fn
 */
function withKeyLock(storeRoot, key, fn) {
  assertKey(key);
  return withLock(`${normPathKey(storeRoot)}::key::${key}`, fn);
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** @param {string} key */
function assertKey(key) {
  if (typeof key !== 'string' || !KEY_RE.test(key)) throw new Error('INVALID_FOLDER_KEY');
}

/** @param {string} id */
function assertVersionId(id) {
  if (typeof id !== 'string' || !VERSION_ID_RE.test(id)) throw new Error('VERSION_NOT_FOUND');
}

/** @param {AbortSignal | undefined} signal */
function checkAborted(signal) {
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
}

/** @param {Uint8Array | string} data */
function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Computes the deterministic 16-hex-character key for a folder path (case-insensitive on Windows).
 * @param {string} folder
 * @returns {string}
 */
export function folderKey(folder) {
  if (typeof folder !== 'string' || !folder.trim()) throw new Error('FOLDER_UNREADABLE');
  const resolved = path.resolve(folder);
  const norm = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  return createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Validates a relative `/` path (no backslashes, NUL, drive prefix, empty segments, `.` or `..`).
 * @param {unknown} rel
 * @returns {string}
 */
function validateRel(rel) {
  if (typeof rel !== 'string' || rel.length === 0 || rel.includes('\0') || rel.includes('\\')) {
    throw new Error('INVALID_REL');
  }
  if (rel.startsWith('/') || rel.endsWith('/') || /^[a-zA-Z]:/.test(rel)) {
    throw new Error('INVALID_REL');
  }
  const parts = rel.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || FORBIDDEN_KEYS.has(part)) {
      throw new Error('INVALID_REL');
    }
  }
  return rel;
}

/**
 * Returns true when `rel` (using `/` separators) names a label file:
 * `*.json`, `*.mask.png`, `*.label`, `*.facelabel`, or `*.txt` inside a folder named `labels`.
 * @param {string} rel
 * @returns {boolean}
 */
export function isLabelFileRel(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\\') || rel.includes('\0')) return false;
  const parts = rel.split('/');
  const name = parts[parts.length - 1];
  if (!name) return false;
  const lower = name.toLowerCase();
  if (
    lower.endsWith('.json') ||
    lower.endsWith('.mask.png') ||
    lower.endsWith('.label') ||
    lower.endsWith('.facelabel')
  ) {
    return true;
  }
  if (lower.endsWith('.txt')) {
    for (let i = 0; i < parts.length - 1; i++) {
      if (parts[i].toLowerCase() === 'labels') return true;
    }
  }
  return false;
}

/**
 * Determines the dataset item kind for a file name, or null if not a recognized item.
 * @param {string} name
 * @param {boolean} inLabelsDir
 * @returns {ItemKind | null}
 */
function itemKindOf(name, inLabelsDir) {
  if (isMaskFile(name)) return null;
  const ext = path.extname(name).toLowerCase();
  if (IMAGE_EXT_SET.has(ext)) return 'image';
  if (AUDIO_EXT_SET.has(ext)) return 'audio';
  if (VIDEO_EXT_SET.has(ext)) return 'video';
  if (TEXT_EXT_SET.has(ext)) return inLabelsDir ? null : 'text';
  if (CLOUD_EXT_SET.has(ext)) return 'cloud';
  if (MESH_EXT_SET.has(ext)) return 'mesh';
  if (SERIES_EXT_SET.has(ext)) return 'series';
  return null;
}

/**
 * Checks if a temp filename matches the stale-temp pattern and targets a label file.
 * Returns the target label rel when matched, or null.
 * @param {string} rel
 * @returns {string | null}
 */
function tempTargetLabelRel(rel) {
  const slash = rel.lastIndexOf('/');
  const dirPrefix = slash >= 0 ? rel.slice(0, slash + 1) : '';
  const name = slash >= 0 ? rel.slice(slash + 1) : rel;
  if (!TEMP_SUFFIX_RE.test(name)) return null;
  const baseName = name.replace(TEMP_SUFFIX_RE, '');
  if (!baseName) return null;
  const baseRel = dirPrefix + baseName;
  return isLabelFileRel(baseRel) ? baseRel : null;
}

/**
 * Resolves a relative path strictly inside `folder` without allowing traversal or symlinks.
 * @param {string} folder
 * @param {string} rel
 * @param {{ requireLabel?: boolean }} [opts]
 * @returns {Promise<string>}
 */
async function resolveSafePath(folder, rel, { requireLabel = false } = {}) {
  let clean;
  try {
    clean = validateRel(rel);
  } catch {
    throw new Error('VERSION_PATH_OUTSIDE');
  }
  if (requireLabel && !isLabelFileRel(clean)) {
    throw new Error('RESTORE_NOT_LABEL_FILE');
  }
  const rootResolved = path.resolve(folder);
  const candidate = path.resolve(rootResolved, clean);
  const relCheck = path.relative(rootResolved, candidate);
  if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    throw new Error('VERSION_PATH_OUTSIDE');
  }
  let realRoot;
  try {
    realRoot = await realpath(rootResolved);
  } catch {
    throw new Error('FOLDER_UNREADABLE');
  }
  const segments = clean.split('/');
  let cur = realRoot;
  for (let i = 0; i < segments.length; i++) {
    cur = path.join(cur, segments[i]);
    const isLast = i === segments.length - 1;
    try {
      const st = await lstat(cur);
      if (st.isSymbolicLink()) throw new Error('VERSION_PATH_OUTSIDE');
      if (isLast && !st.isFile()) throw new Error('VERSION_PATH_OUTSIDE');
      if (!isLast && !st.isDirectory()) throw new Error('VERSION_PATH_OUTSIDE');
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
        // Remaining segments do not exist yet; construct remaining path directly under verified real parent.
        for (let j = i + 1; j < segments.length; j++) cur = path.join(cur, segments[j]);
        break;
      }
      throw err;
    }
  }
  return cur;
}

/** @param {string} storeRoot */
const indexPath = (storeRoot) => path.join(storeRoot, 'index.json');
/** @param {string} storeRoot @param {string} key */
const keyRoot = (storeRoot, key) => path.join(storeRoot, key);
/** @param {string} storeRoot @param {string} key */
const statusPath = (storeRoot, key) => path.join(storeRoot, key, 'status.json');
/** @param {string} storeRoot @param {string} key */
const logPath = (storeRoot, key) => path.join(storeRoot, key, 'log.jsonl');
/** @param {string} storeRoot @param {string} key */
const versionsDir = (storeRoot, key) => path.join(storeRoot, key, 'versions');
/** @param {string} storeRoot @param {string} key */
const objectsDir = (storeRoot, key) => path.join(storeRoot, key, 'objects');
/** @param {string} storeRoot @param {string} key @param {string} sha */
const objectPath = (storeRoot, key, sha) => path.join(storeRoot, key, 'objects', sha.slice(0, 2), sha.slice(2));
/** @param {string} storeRoot @param {string} key @param {string} id */
const manifestPath = (storeRoot, key, id) => path.join(storeRoot, key, 'versions', `${id}.json`);

/**
 * Moves a corrupt JSON store file aside as `<name>.corrupt-<ts>`, throwing VERSIONING_STORE_LOCKED if locked.
 * @param {string} file
 */
async function moveCorruptAside(file) {
  const dir = path.dirname(file);
  const name = path.basename(file);
  const backup = path.join(dir, `${name}.corrupt-${Date.now()}`);
  try {
    await rename(file, backup);
  } catch (err) {
    if (!(err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT')) {
      throw new Error('VERSIONING_STORE_LOCKED');
    }
  }
}

/** @param {string} dirPath */
async function dirExists(dirPath) {
  try {
    const st = await stat(dirPath);
    return st.isDirectory();
  } catch {
    return false;
  }
}

// ---------- Tracked folders (index.json) ----------

/**
 * Validates parsed `index.json` payload.
 * @param {unknown} raw
 * @returns {StoredTrack[] | null}
 */
function parseIndexData(raw) {
  if (!isRecord(raw) || raw.format !== INDEX_FORMAT || raw.version !== STORE_VERSION || !Array.isArray(raw.folders)) {
    return null;
  }
  /** @type {StoredTrack[]} */
  const out = [];
  const seen = new Set();
  for (const item of raw.folders) {
    if (!isRecord(item)) return null;
    if (typeof item.key !== 'string' || !KEY_RE.test(item.key) || seen.has(item.key)) return null;
    if (typeof item.path !== 'string' || !item.path.trim()) return null;
    if (typeof item.name !== 'string' || !item.name.trim()) return null;
    if (typeof item.addedAt !== 'string' || !item.addedAt) return null;
    if (!isRecord(item.auto)) return null;
    if (typeof item.auto.enabled !== 'boolean') return null;
    if (!AUTO_MINUTES.includes(/** @type {AutoMinutes} */ (item.auto.minutes))) return null;
    if (item.lastVersionAt !== null && typeof item.lastVersionAt !== 'string') return null;
    seen.add(item.key);
    out.push({
      key: item.key,
      path: item.path,
      name: item.name,
      addedAt: item.addedAt,
      auto: { enabled: item.auto.enabled, minutes: /** @type {AutoMinutes} */ (item.auto.minutes) },
      lastVersionAt: item.lastVersionAt,
    });
  }
  return out;
}

/**
 * Reads `index.json`, recovering corrupt files by renaming them aside.
 * @param {string} storeRoot
 * @param {{ consumeRecovered: boolean }} opts
 * @returns {Promise<{ folders: StoredTrack[], recovered: boolean }>}
 */
async function readIndexUnlocked(storeRoot, { consumeRecovered }) {
  const file = indexPath(storeRoot);
  const fileKey = normPathKey(file);
  let st;
  try {
    st = await stat(file);
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      const wasPending = consumeRecovered && pendingRecovered.delete(fileKey);
      return { folders: [], recovered: wasPending };
    }
    await moveCorruptAside(file);
    if (!consumeRecovered) pendingRecovered.add(fileKey);
    else pendingRecovered.delete(fileKey);
    return { folders: [], recovered: true };
  }
  if (!st.isFile() || st.size > MAX_STORE_BYTES) {
    await moveCorruptAside(file);
    if (!consumeRecovered) pendingRecovered.add(fileKey);
    else pendingRecovered.delete(fileKey);
    return { folders: [], recovered: true };
  }
  try {
    const rawText = await readFile(file, 'utf8');
    if (Buffer.byteLength(rawText, 'utf8') > MAX_STORE_BYTES) {
      await moveCorruptAside(file);
      if (!consumeRecovered) pendingRecovered.add(fileKey);
      else pendingRecovered.delete(fileKey);
      return { folders: [], recovered: true };
    }
    const parsed = parseIndexData(JSON.parse(rawText.replace(/^\uFEFF/, '')));
    if (!parsed) {
      await moveCorruptAside(file);
      if (!consumeRecovered) pendingRecovered.add(fileKey);
      else pendingRecovered.delete(fileKey);
      return { folders: [], recovered: true };
    }
    const wasPending = consumeRecovered && pendingRecovered.delete(fileKey);
    return { folders: parsed, recovered: wasPending };
  } catch {
    await moveCorruptAside(file);
    if (!consumeRecovered) pendingRecovered.add(fileKey);
    else pendingRecovered.delete(fileKey);
    return { folders: [], recovered: true };
  }
}

/**
 * Writes `index.json` durably.
 * @param {string} storeRoot
 * @param {StoredTrack[]} folders
 */
async function writeIndexUnlocked(storeRoot, folders) {
  await mkdir(storeRoot, { recursive: true });
  const payload = `${JSON.stringify({ format: INDEX_FORMAT, version: STORE_VERSION, folders }, null, 2)}\n`;
  await writeFileDurable(indexPath(storeRoot), payload);
}

/**
 * Lists tracked folders from `<storeRoot>/index.json` with live `exists` checks.
 * When `index.json` was corrupt, renames it aside and attaches non-enumerable `recovered: true` once on the returned array.
 * @param {string} storeRoot
 * @returns {Promise<TrackedFolder[] & { recovered?: boolean }>}
 */
export async function listTracked(storeRoot) {
  return withIndexLock(storeRoot, async () => {
    const { folders, recovered } = await readIndexUnlocked(storeRoot, { consumeRecovered: true });
    /** @type {TrackedFolder[] & { recovered?: boolean }} */
    const list = await Promise.all(
      folders.map(async (f) => ({
        ...f,
        auto: { ...f.auto },
        exists: await dirExists(f.path),
      })),
    );
    if (recovered) {
      Object.defineProperty(list, 'recovered', { value: true, enumerable: false, configurable: true });
    }
    return list;
  });
}

/**
 * Adds a folder to `<storeRoot>/index.json` (idempotent; default auto `{ enabled: true, minutes: 10 }`).
 * @param {string} storeRoot
 * @param {string} folder
 * @returns {Promise<TrackedFolder>}
 */
export async function track(storeRoot, folder) {
  if (typeof folder !== 'string' || !folder.trim()) throw new Error('FOLDER_UNREADABLE');
  const resolved = path.resolve(folder);
  if (!(await dirExists(resolved))) throw new Error('FOLDER_UNREADABLE');
  const key = folderKey(resolved);

  return withIndexLock(storeRoot, async () => {
    const { folders } = await readIndexUnlocked(storeRoot, { consumeRecovered: false });
    const existing = folders.find((f) => f.key === key);
    if (existing) {
      return { ...existing, auto: { ...existing.auto }, exists: true };
    }
    const latest = await readNewestManifestUnlocked(storeRoot, key).catch(() => null);
    /** @type {StoredTrack} */
    const entry = {
      key,
      path: resolved,
      name: path.basename(resolved) || resolved,
      addedAt: new Date().toISOString(),
      auto: { enabled: true, minutes: 10 },
      lastVersionAt: latest ? latest.createdAt : null,
    };
    folders.push(entry);
    await writeIndexUnlocked(storeRoot, folders);
    return { ...entry, auto: { ...entry.auto }, exists: true };
  });
}

/**
 * Removes a folder from `<storeRoot>/index.json`, optionally deleting `<storeRoot>/<key>`.
 * @param {string} storeRoot
 * @param {string} key
 * @param {{ deleteHistory?: boolean }} [options]
 */
export async function untrack(storeRoot, key, { deleteHistory = false } = {}) {
  assertKey(key);
  const removed = await withIndexLock(storeRoot, async () => {
    const { folders } = await readIndexUnlocked(storeRoot, { consumeRecovered: false });
    const next = folders.filter((f) => f.key !== key);
    if (next.length === folders.length) return false;
    await writeIndexUnlocked(storeRoot, next);
    return true;
  });

  let deletedHistory = false;
  if (deleteHistory) {
    await withKeyLock(storeRoot, key, async () => {
      await rm(keyRoot(storeRoot, key), { recursive: true, force: true });
      pendingRecovered.delete(normPathKey(statusPath(storeRoot, key)));
      deletedHistory = true;
    });
  }
  return { removed, deletedHistory };
}

/**
 * Updates automatic versioning settings for a tracked folder (`minutes ∈ {5, 10, 30, 60}`).
 * @param {string} storeRoot
 * @param {string} key
 * @param {{ enabled?: boolean, minutes?: number }} config
 * @returns {Promise<TrackedFolder>}
 */
export async function setAuto(storeRoot, key, config) {
  assertKey(key);
  if (!isRecord(config)) throw new Error('INVALID_AUTO_CONFIG');
  const hasEnabled = config.enabled !== undefined;
  const hasMinutes = config.minutes !== undefined;
  if (!hasEnabled && !hasMinutes) throw new Error('INVALID_AUTO_CONFIG');
  if (hasEnabled && typeof config.enabled !== 'boolean') throw new Error('INVALID_AUTO_CONFIG');
  if (hasMinutes && !AUTO_MINUTES.includes(/** @type {AutoMinutes} */ (config.minutes))) {
    throw new Error('INVALID_AUTO_CONFIG');
  }

  return withIndexLock(storeRoot, async () => {
    const { folders } = await readIndexUnlocked(storeRoot, { consumeRecovered: false });
    const entry = folders.find((f) => f.key === key);
    if (!entry) throw new Error('FOLDER_NOT_TRACKED');
    if (hasEnabled) entry.auto.enabled = /** @type {boolean} */ (config.enabled);
    if (hasMinutes) entry.auto.minutes = /** @type {AutoMinutes} */ (config.minutes);
    await writeIndexUnlocked(storeRoot, folders);
    return { ...entry, auto: { ...entry.auto }, exists: await dirExists(entry.path) };
  });
}

/**
 * Best-effort update of `lastVersionAt` for a tracked key in `index.json`.
 * Must be called outside any per-key lock to preserve strict lock ordering.
 * @param {string} storeRoot
 * @param {string} key
 * @param {string} createdAt
 */
async function updateLastVersionAt(storeRoot, key, createdAt) {
  await withIndexLock(storeRoot, async () => {
    const { folders } = await readIndexUnlocked(storeRoot, { consumeRecovered: false });
    const entry = folders.find((f) => f.key === key);
    if (!entry) return;
    entry.lastVersionAt = createdAt;
    await writeIndexUnlocked(storeRoot, folders);
  });
}

// ---------- Folder scanning ----------

/**
 * Recursively scans a dataset folder for media/data items and label files across all editor modalities.
 * Skips dot-folders (`.git`, etc.), `node_modules`, and symlinks. Label files over 64 MB are listed in `tooLarge`
 * and excluded from `labelFiles` (not versioned). All relative paths use `/` separators and natural sort order.
 * @param {string} folder
 * @param {{ signal?: AbortSignal, limit?: number }} [options]
 * @returns {Promise<ScanResult>}
 */
export async function scanFolder(folder, { signal, limit = DEFAULT_SCAN_LIMIT } = {}) {
  checkAborted(signal);
  if (typeof folder !== 'string' || !folder.trim()) throw new Error('FOLDER_UNREADABLE');
  const maxEntries = Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_SCAN_LIMIT;

  /** @type {ScannedItem[]} */
  const items = [];
  /** @type {ScannedLabelFile[]} */
  const labelFiles = [];
  /** @type {string[]} */
  const tooLarge = [];
  let truncated = false;

  /**
   * @param {string} dir
   * @param {string} relPrefix
   * @param {boolean} inLabelsDir
   */
  async function walk(dir, relPrefix, inLabelsDir) {
    checkAborted(signal);
    const entries = await readdir(dir, { withFileTypes: true });

    /** @type {{ name: string, lower: string, rel: string, full: string }[]} */
    const dirLabelEntries = [];
    /** @type {{ name: string, lower: string, rel: string, kind: ItemKind }[]} */
    const dirItemEntries = [];
    /** @type {string[]} */
    const subdirs = [];

    for (const e of entries) {
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        subdirs.push(e.name);
        continue;
      }
      if (!e.isFile()) continue;
      const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
      if (isLabelFileRel(rel)) {
        dirLabelEntries.push({
          name: e.name,
          lower: e.name.toLowerCase(),
          rel,
          full: path.join(dir, e.name),
        });
      } else {
        const kind = itemKindOf(e.name, inLabelsDir);
        if (kind) {
          dirItemEntries.push({
            name: e.name,
            lower: e.name.toLowerCase(),
            rel,
            kind,
          });
        }
      }
    }

    // Index label files in this directory for fast item association.
    /** @type {Map<string, string>} */
    const labelsByLowerName = new Map();
    for (const lf of dirLabelEntries) {
      checkAborted(signal);
      if (labelFiles.length + tooLarge.length >= maxEntries) {
        truncated = true;
        return;
      }
      let st;
      try {
        st = await stat(lf.full);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      labelsByLowerName.set(lf.lower, lf.rel);
      if (st.size > MAX_LABEL_BYTES) {
        tooLarge.push(lf.rel);
      } else {
        labelFiles.push({ rel: lf.rel, size: st.size, mtimeMs: st.mtimeMs });
      }
    }

    for (const item of dirItemEntries) {
      if (items.length >= maxEntries) {
        truncated = true;
        return;
      }
      /** @type {string[]} */
      const matched = [];
      if (item.kind === 'image') {
        const stemJson = `${path.parse(item.name).name.toLowerCase()}.json`;
        const hit = labelsByLowerName.get(stemJson);
        if (hit) matched.push(hit);
      }
      const prefix = `${item.lower}.`;
      for (const [lowerName, rel] of labelsByLowerName) {
        if (lowerName.startsWith(prefix) && !matched.includes(rel)) {
          matched.push(rel);
        }
      }
      matched.sort(comparePaths);
      items.push({
        rel: item.rel,
        kind: item.kind,
        labeled: matched.length > 0,
        labelFiles: matched,
      });
    }

    for (const sub of subdirs) {
      if (truncated) return;
      checkAborted(signal);
      const nextRel = relPrefix ? `${relPrefix}/${sub}` : sub;
      const nextInLabels = inLabelsDir || sub.toLowerCase() === 'labels';
      try {
        await walk(path.join(dir, sub), nextRel, nextInLabels);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        // Skip unreadable subfolder (same convention as labelme.js / audio-labels.js / video.js).
      }
    }
  }

  try {
    await walk(folder, '', false);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new Error('FOLDER_UNREADABLE');
  }

  items.sort((a, b) => comparePaths(a.rel, b.rel));
  labelFiles.sort((a, b) => comparePaths(a.rel, b.rel));
  tooLarge.sort(comparePaths);
  return { items, labelFiles, tooLarge, truncated };
}

// ---------- Review status (status.json) ----------

/**
 * Validates parsed `status.json` payload.
 * @param {unknown} raw
 * @returns {Record<string, StatusEntry> | null}
 */
function parseStatusData(raw) {
  if (!isRecord(raw) || raw.format !== STATUS_FORMAT || raw.version !== STORE_VERSION || !isRecord(raw.items)) {
    return null;
  }
  /** @type {Record<string, StatusEntry>} */
  const items = {};
  for (const [rel, val] of Object.entries(raw.items)) {
    if (FORBIDDEN_KEYS.has(rel)) return null;
    try {
      validateRel(rel);
    } catch {
      return null;
    }
    if (!isRecord(val)) return null;
    if (!REVIEW_STATUSES.includes(/** @type {ReviewStatus} */ (val.status))) return null;
    if (typeof val.at !== 'string' || !val.at) return null;
    items[rel] = { status: /** @type {ReviewStatus} */ (val.status), at: val.at };
  }
  return items;
}

/**
 * Reads `status.json`, recovering corrupt files by renaming them aside.
 * @param {string} storeRoot
 * @param {string} key
 * @param {{ consumeRecovered: boolean }} opts
 * @returns {Promise<StatusData>}
 */
async function readStatusUnlocked(storeRoot, key, { consumeRecovered }) {
  const file = statusPath(storeRoot, key);
  const fileKey = normPathKey(file);
  let st;
  try {
    st = await stat(file);
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      const wasPending = consumeRecovered && pendingRecovered.delete(fileKey);
      return wasPending ? { items: {}, recovered: true } : { items: {} };
    }
    await moveCorruptAside(file);
    if (!consumeRecovered) pendingRecovered.add(fileKey);
    else pendingRecovered.delete(fileKey);
    return { items: {}, recovered: true };
  }
  if (!st.isFile() || st.size > MAX_STORE_BYTES) {
    await moveCorruptAside(file);
    if (!consumeRecovered) pendingRecovered.add(fileKey);
    else pendingRecovered.delete(fileKey);
    return { items: {}, recovered: true };
  }
  try {
    const rawText = await readFile(file, 'utf8');
    if (Buffer.byteLength(rawText, 'utf8') > MAX_STORE_BYTES) {
      await moveCorruptAside(file);
      if (!consumeRecovered) pendingRecovered.add(fileKey);
      else pendingRecovered.delete(fileKey);
      return { items: {}, recovered: true };
    }
    const parsed = parseStatusData(JSON.parse(rawText.replace(/^\uFEFF/, '')));
    if (!parsed) {
      await moveCorruptAside(file);
      if (!consumeRecovered) pendingRecovered.add(fileKey);
      else pendingRecovered.delete(fileKey);
      return { items: {}, recovered: true };
    }
    const wasPending = consumeRecovered && pendingRecovered.delete(fileKey);
    return wasPending ? { items: parsed, recovered: true } : { items: parsed };
  } catch {
    await moveCorruptAside(file);
    if (!consumeRecovered) pendingRecovered.add(fileKey);
    else pendingRecovered.delete(fileKey);
    return { items: {}, recovered: true };
  }
}

/**
 * Reads review statuses for a tracked folder key.
 * @param {string} storeRoot
 * @param {string} key
 * @returns {Promise<StatusData>}
 */
export async function readStatus(storeRoot, key) {
  return withKeyLock(storeRoot, key, () => readStatusUnlocked(storeRoot, key, { consumeRecovered: true }));
}

/**
 * Appends one JSONL event to `<storeRoot>/<key>/log.jsonl` durably.
 * @param {string} storeRoot
 * @param {string} key
 * @param {Record<string, unknown>} entry
 */
async function appendLogUnlocked(storeRoot, key, entry) {
  await mkdir(keyRoot(storeRoot, key), { recursive: true });
  await appendDurable(logPath(storeRoot, key), `${JSON.stringify(entry)}\n`);
}

/**
 * Sets review status (`'draft' | 'reviewed' | 'approved'`) on one or more relative paths and logs one JSONL entry.
 * `'unlabeled'` is derived and rejected here.
 * @param {string} storeRoot
 * @param {string} key
 * @param {string[]} rels
 * @param {string} status
 * @param {{ returned?: boolean }} [options]
 */
export async function setStatus(storeRoot, key, rels, status, { returned = false } = {}) {
  assertKey(key);
  if (!REVIEW_STATUSES.includes(/** @type {ReviewStatus} */ (status))) throw new Error('INVALID_STATUS');
  const validStatus = /** @type {ReviewStatus} */ (status);
  if (!Array.isArray(rels)) throw new Error('INVALID_REL');
  /** @type {string[]} */
  const uniqueRels = [];
  const seen = new Set();
  for (const r of rels) {
    const clean = validateRel(r);
    if (!seen.has(clean)) {
      seen.add(clean);
      uniqueRels.push(clean);
    }
  }

  return withKeyLock(storeRoot, key, async () => {
    const current = await readStatusUnlocked(storeRoot, key, { consumeRecovered: false });
    const at = new Date().toISOString();
    if (uniqueRels.length === 0) {
      return { items: current.items, at, count: 0 };
    }
    for (const rel of uniqueRels) {
      current.items[rel] = { status: validStatus, at };
    }
    await mkdir(keyRoot(storeRoot, key), { recursive: true });
    const payload = `${JSON.stringify(
      { format: STATUS_FORMAT, version: STORE_VERSION, items: current.items },
      null,
      2,
    )}\n`;
    await writeFileDurable(statusPath(storeRoot, key), payload);
    await appendLogUnlocked(storeRoot, key, {
      at,
      type: returned ? 'returned' : 'status',
      status: validStatus,
      count: uniqueRels.length,
      rels: uniqueRels.slice(0, MAX_LOG_RELS),
    });
    return { items: current.items, at, count: uniqueRels.length };
  });
}

// ---------- Versions (content-addressed object store + manifests) ----------

/**
 * Validates and parses a version manifest object.
 * @param {unknown} raw
 * @returns {VersionManifest | null}
 */
function parseManifest(raw) {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !VERSION_ID_RE.test(raw.id)) return null;
  if (typeof raw.createdAt !== 'string' || !raw.createdAt) return null;
  if (!VERSION_KINDS.includes(/** @type {VersionKind} */ (raw.kind))) return null;
  if (typeof raw.note !== 'string') return null;
  if (!isRecord(raw.files)) return null;
  if (!isRecord(raw.counts) || typeof raw.counts.files !== 'number' || typeof raw.counts.bytes !== 'number') {
    return null;
  }
  /** @type {Record<string, FileTuple>} */
  const files = {};
  for (const [rel, tup] of Object.entries(raw.files)) {
    if (FORBIDDEN_KEYS.has(rel)) return null;
    try {
      validateRel(rel);
    } catch {
      return null;
    }
    if (!Array.isArray(tup) || tup.length !== 3) return null;
    const [sha, size, mtimeMs] = tup;
    if (typeof sha !== 'string' || !SHA256_RE.test(sha)) return null;
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null;
    if (typeof mtimeMs !== 'number' || !Number.isFinite(mtimeMs)) return null;
    files[rel] = [sha, size, mtimeMs];
  }
  return {
    id: raw.id,
    createdAt: raw.createdAt,
    kind: /** @type {VersionKind} */ (raw.kind),
    note: raw.note,
    files,
    counts: { files: raw.counts.files, bytes: raw.counts.bytes },
  };
}

/**
 * Reads a single manifest by ID, throwing VERSION_NOT_FOUND or VERSION_CORRUPT.
 * @param {string} storeRoot
 * @param {string} key
 * @param {string} id
 * @returns {Promise<VersionManifest>}
 */
async function readManifestByIdUnlocked(storeRoot, key, id) {
  assertVersionId(id);
  let rawText;
  try {
    rawText = await readFile(manifestPath(storeRoot, key, id), 'utf8');
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      throw new Error('VERSION_NOT_FOUND');
    }
    throw new Error('VERSION_CORRUPT');
  }
  let parsed;
  try {
    parsed = parseManifest(JSON.parse(rawText.replace(/^\uFEFF/, '')));
  } catch {
    throw new Error('VERSION_CORRUPT');
  }
  if (!parsed || parsed.id !== id) throw new Error('VERSION_CORRUPT');
  return parsed;
}

/**
 * Lists manifest IDs in `<storeRoot>/<key>/versions/` sorted oldest to newest (numeric ID ascending).
 * @param {string} storeRoot
 * @param {string} key
 * @returns {Promise<string[]>}
 */
async function listManifestIdsUnlocked(storeRoot, key) {
  let entries;
  try {
    entries = await readdir(versionsDir(storeRoot, key), { withFileTypes: true });
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') return [];
    throw err;
  }
  /** @type {string[]} */
  const ids = [];
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.json')) continue;
    const id = e.name.slice(0, -5);
    if (VERSION_ID_RE.test(id)) ids.push(id);
  }
  ids.sort((a, b) => Number(a) - Number(b));
  return ids;
}

/**
 * Loads the newest valid manifest for a key, or null if none exist.
 * @param {string} storeRoot
 * @param {string} key
 * @returns {Promise<VersionManifest | null>}
 */
async function readNewestManifestUnlocked(storeRoot, key) {
  const ids = await listManifestIdsUnlocked(storeRoot, key);
  for (let i = ids.length - 1; i >= 0; i--) {
    try {
      return await readManifestByIdUnlocked(storeRoot, key, ids[i]);
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Computes added/changed/removed counts between two manifest file tables.
 * @param {Record<string, FileTuple>} prevFiles
 * @param {Record<string, FileTuple>} nextFiles
 */
function diffFileTables(prevFiles, nextFiles) {
  let added = 0;
  let changed = 0;
  let removed = 0;
  for (const [rel, tup] of Object.entries(nextFiles)) {
    const prev = Object.hasOwn(prevFiles, rel) ? prevFiles[rel] : undefined;
    if (!prev) added++;
    else if (prev[0] !== tup[0]) changed++;
  }
  for (const rel of Object.keys(prevFiles)) {
    if (!Object.hasOwn(nextFiles, rel)) removed++;
  }
  return { added, changed, removed };
}

/**
 * Checks whether an object file already exists on disk with the expected size.
 * @param {string} storeRoot
 * @param {string} key
 * @param {string} sha
 * @param {number} expectedSize
 */
async function hasObject(storeRoot, key, sha, expectedSize) {
  try {
    const st = await stat(objectPath(storeRoot, key, sha));
    return st.isFile() && st.size === expectedSize;
  } catch {
    return false;
  }
}

/**
 * Unlocked implementation of `createVersion` (also used internally by `restoreVersion`).
 * @param {string} storeRoot
 * @param {string} key
 * @param {string} folder
 * @param {{ kind?: VersionKind, note?: string, signal?: AbortSignal }} [options]
 * @returns {Promise<VersionSummary | null>}
 */
async function createVersionUnlocked(storeRoot, key, folder, { kind = 'manual', note = '', signal } = {}) {
  checkAborted(signal);
  if (!VERSION_KINDS.includes(kind)) throw new Error('INVALID_VERSION_KIND');
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, MAX_NOTE_LEN) : '';

  const scan = await scanFolder(folder, { signal });
  const ids = await listManifestIdsUnlocked(storeRoot, key);
  const newest = await readNewestManifestUnlocked(storeRoot, key);
  const prevFiles = newest ? newest.files : {};

  /** @type {Record<string, FileTuple>} */
  const nextFiles = {};
  /** @type {Map<string, Buffer>} */
  const pendingObjects = new Map();
  let totalBytes = 0;

  for (const lf of scan.labelFiles) {
    checkAborted(signal);
    const prev = Object.hasOwn(prevFiles, lf.rel) ? prevFiles[lf.rel] : undefined;
    if (prev && prev[1] === lf.size && prev[2] === lf.mtimeMs && (await hasObject(storeRoot, key, prev[0], lf.size))) {
      nextFiles[lf.rel] = [prev[0], lf.size, lf.mtimeMs];
      totalBytes += lf.size;
      continue;
    }
    const full = path.join(folder, ...lf.rel.split('/'));
    /** @type {Buffer} */
    let bytes;
    try {
      bytes = await readFile(full);
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') continue;
      throw err;
    }
    if (bytes.byteLength > MAX_LABEL_BYTES) continue;
    const sha = sha256Hex(bytes);
    nextFiles[lf.rel] = [sha, bytes.byteLength, lf.mtimeMs];
    totalBytes += bytes.byteLength;
    if (!pendingObjects.has(sha) && !(await hasObject(storeRoot, key, sha, bytes.byteLength))) {
      pendingObjects.set(sha, bytes);
    }
  }

  checkAborted(signal);
  const { added, changed, removed } = diffFileTables(prevFiles, nextFiles);
  if ((kind === 'auto' || kind === 'before-restore') && added === 0 && changed === 0 && removed === 0) {
    return null;
  }

  // Write missing content-addressed objects first so a manifest never points to an unwritten object.
  for (const [sha, bytes] of pendingObjects) {
    checkAborted(signal);
    const dest = objectPath(storeRoot, key, sha);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFileDurable(dest, bytes);
  }

  const maxId = ids.length > 0 ? Number(ids[ids.length - 1]) : 0;
  const id = String(maxId + 1).padStart(6, '0');
  const createdAt = new Date().toISOString();
  const fileCount = Object.keys(nextFiles).length;

  /** @type {VersionManifest} */
  const manifest = {
    id,
    createdAt,
    kind,
    note: cleanNote,
    files: nextFiles,
    counts: { files: fileCount, bytes: totalBytes },
  };
  await mkdir(versionsDir(storeRoot, key), { recursive: true });
  await writeFileDurable(manifestPath(storeRoot, key, id), `${JSON.stringify(manifest, null, 2)}\n`);
  await appendLogUnlocked(storeRoot, key, { at: createdAt, type: 'version', id, kind });

  if (kind === 'auto') {
    await pruneAutoUnlocked(storeRoot, key, DEFAULT_PRUNE_KEEP);
  }

  return {
    id,
    createdAt,
    kind,
    note: cleanNote,
    files: fileCount,
    bytes: totalBytes,
    added,
    changed,
    removed,
  };
}

/**
 * Creates a content-addressed version snapshot of all versionable label files in `folder`.
 * Re-hashes only files whose size or mtimeMs differ from the newest manifest.
 * For `'auto'` and `'before-restore'`, returns `null` and writes nothing when no label file changed.
 * @param {string} storeRoot
 * @param {string} key
 * @param {string} folder
 * @param {{ kind?: VersionKind, note?: string, signal?: AbortSignal }} [options]
 * @returns {Promise<VersionSummary | null>}
 */
export async function createVersion(storeRoot, key, folder, options = {}) {
  const summary = await withKeyLock(storeRoot, key, () => createVersionUnlocked(storeRoot, key, folder, options));
  if (summary) {
    await updateLastVersionAt(storeRoot, key, summary.createdAt);
  }
  return summary;
}

/**
 * Lists all version summaries for a key, newest first.
 * @param {string} storeRoot
 * @param {string} key
 * @returns {Promise<VersionSummary[]>}
 */
export async function listVersions(storeRoot, key) {
  return withKeyLock(storeRoot, key, async () => {
    const ids = await listManifestIdsUnlocked(storeRoot, key);
    /** @type {VersionSummary[]} */
    const summaries = [];
    /** @type {Record<string, FileTuple>} */
    let prevFiles = {};
    for (const id of ids) {
      let m;
      try {
        m = await readManifestByIdUnlocked(storeRoot, key, id);
      } catch {
        continue;
      }
      const { added, changed, removed } = diffFileTables(prevFiles, m.files);
      summaries.push({
        id: m.id,
        createdAt: m.createdAt,
        kind: m.kind,
        note: m.note,
        files: m.counts.files,
        bytes: m.counts.bytes,
        added,
        changed,
        removed,
      });
      prevFiles = m.files;
    }
    summaries.reverse();
    return summaries;
  });
}

/**
 * Computes differences between version `id` and the label files currently in `folder`.
 * @param {string} storeRoot
 * @param {string} key
 * @param {string} folder
 * @param {string} id
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<VersionDiffEntry[]>}
 */
export async function diffVersion(storeRoot, key, folder, id, { signal } = {}) {
  return withKeyLock(storeRoot, key, async () => {
    const manifest = await readManifestByIdUnlocked(storeRoot, key, id);
    const scan = await scanFolder(folder, { signal });
    /** @type {Map<string, ScannedLabelFile>} */
    const currentByRel = new Map();
    for (const lf of scan.labelFiles) currentByRel.set(lf.rel, lf);
    const tooLargeSet = new Set(scan.tooLarge);

    /** @type {VersionDiffEntry[]} */
    const diffs = [];

    for (const [rel, [verSha, verSize]] of Object.entries(manifest.files)) {
      checkAborted(signal);
      if (tooLargeSet.has(rel)) {
        diffs.push({ rel, change: 'modified' });
        continue;
      }
      const cur = currentByRel.get(rel);
      if (!cur) {
        diffs.push({ rel, change: 'deleted' });
        continue;
      }
      if (cur.size !== verSize) {
        diffs.push({ rel, change: 'modified' });
        continue;
      }
      const full = path.join(folder, ...rel.split('/'));
      try {
        const bytes = await readFile(full);
        if (sha256Hex(bytes) !== verSha) {
          diffs.push({ rel, change: 'modified' });
        }
      } catch (err) {
        if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
          diffs.push({ rel, change: 'deleted' });
        } else {
          throw err;
        }
      }
    }

    for (const lf of scan.labelFiles) {
      if (!Object.hasOwn(manifest.files, lf.rel)) {
        diffs.push({ rel: lf.rel, change: 'created' });
      }
    }

    diffs.sort((a, b) => comparePaths(a.rel, b.rel));
    return diffs;
  });
}

/**
 * Reads an object from the store and verifies its SHA-256 matches `expectedSha`.
 * Throws `VERSION_CORRUPT` if missing, unreadable, or hash-mismatched.
 * @param {string} storeRoot
 * @param {string} key
 * @param {string} expectedSha
 * @returns {Promise<Buffer>}
 */
async function readVerifiedObject(storeRoot, key, expectedSha) {
  let bytes;
  try {
    bytes = await readFile(objectPath(storeRoot, key, expectedSha));
  } catch {
    throw new Error('VERSION_CORRUPT');
  }
  if (sha256Hex(bytes) !== expectedSha) {
    throw new Error('VERSION_CORRUPT');
  }
  return bytes;
}

/**
 * Restores all label files from version `id` (plus deleting any newly created label files when `rels` is omitted),
 * or only the listed `rels`. Always takes a `'before-restore'` snapshot first when current files differ from the
 * newest version. Every target is verified to resolve inside `folder` and be a label-file name; every restored object
 * has its SHA-256 verified before writing.
 * @param {string} storeRoot
 * @param {string} key
 * @param {string} folder
 * @param {string} id
 * @param {{ rels?: string[] }} [options]
 * @returns {Promise<{ restored: number, deleted: number, backupId: string | null }>}
 */
export async function restoreVersion(storeRoot, key, folder, id, { rels } = {}) {
  /** @type {{ restored: number, deleted: number, backupId: string | null, backupCreatedAt: string | null }} */
  const result = await withKeyLock(storeRoot, key, async () => {
    const manifest = await readManifestByIdUnlocked(storeRoot, key, id);
    const scan = await scanFolder(folder);
    const currentSet = new Set(scan.labelFiles.map((lf) => lf.rel));
    for (const tl of scan.tooLarge) currentSet.add(tl);

    /** @type {string[]} */
    const toRestoreRels = [];
    /** @type {string[]} */
    const toDeleteRels = [];

    if (rels === undefined || rels === null) {
      for (const rel of Object.keys(manifest.files)) toRestoreRels.push(rel);
      for (const lf of scan.labelFiles) {
        if (!Object.hasOwn(manifest.files, lf.rel)) toDeleteRels.push(lf.rel);
      }
    } else {
      if (!Array.isArray(rels)) throw new Error('INVALID_REL');
      const seen = new Set();
      for (const rawRel of rels) {
        if (typeof rawRel !== 'string') throw new Error('VERSION_PATH_OUTSIDE');
        if (seen.has(rawRel)) continue;
        seen.add(rawRel);
        // Validate path and label-file constraint immediately.
        await resolveSafePath(folder, rawRel, { requireLabel: true });
        if (Object.hasOwn(manifest.files, rawRel)) {
          toRestoreRels.push(rawRel);
        } else if (currentSet.has(rawRel)) {
          toDeleteRels.push(rawRel);
        }
      }
    }

    toRestoreRels.sort(comparePaths);
    toDeleteRels.sort(comparePaths);

    // Resolve and validate every target path before mutating anything on disk.
    /** @type {{ rel: string, target: string, sha: string }[]} */
    const restorePlan = [];
    for (const rel of toRestoreRels) {
      const target = await resolveSafePath(folder, rel, { requireLabel: true });
      restorePlan.push({ rel, target, sha: manifest.files[rel][0] });
    }
    /** @type {{ rel: string, target: string }[]} */
    const deletePlan = [];
    for (const rel of toDeleteRels) {
      const target = await resolveSafePath(folder, rel, { requireLabel: true });
      deletePlan.push({ rel, target });
    }

    // Verify all objects exist and pass SHA-256 check before taking backup or writing.
    /** @type {Map<string, Buffer>} */
    const verifiedCache = new Map();
    let cachedBytes = 0;
    const verifiedShas = new Set();
    for (const item of restorePlan) {
      if (verifiedShas.has(item.sha)) continue;
      const bytes = await readVerifiedObject(storeRoot, key, item.sha);
      verifiedShas.add(item.sha);
      if (cachedBytes + bytes.byteLength <= VERIFY_CACHE_MAX_BYTES) {
        verifiedCache.set(item.sha, bytes);
        cachedBytes += bytes.byteLength;
      }
    }

    // Snapshot current state as 'before-restore' so the restore itself can be undone.
    const backup = await createVersionUnlocked(storeRoot, key, folder, {
      kind: 'before-restore',
      note: `before restore ${id}`,
    });

    // With nothing changed since the newest version, that version already holds the state before the restore.
    const backupId = backup ? backup.id : ((await readNewestManifestUnlocked(storeRoot, key))?.id ?? null);

    let restored = 0;
    for (const item of restorePlan) {
      const bytes = verifiedCache.get(item.sha) ?? (await readVerifiedObject(storeRoot, key, item.sha));
      // Re-verify safe path in case parent dirs were just created or changed.
      const safeTarget = await resolveSafePath(folder, item.rel, { requireLabel: true });
      // A file that already holds these bytes is left alone: rewriting it would only change its time and make an
      // editor that has it open report a conflict.
      const current = await readFile(safeTarget).catch(() => null);
      if (current && current.byteLength === bytes.byteLength && sha256Hex(current) === item.sha) continue;
      await mkdir(path.dirname(safeTarget), { recursive: true });
      await writeFileDurable(safeTarget, bytes);
      restored++;
    }

    let deleted = 0;
    for (const item of deletePlan) {
      const safeTarget = await resolveSafePath(folder, item.rel, { requireLabel: true });
      try {
        const st = await lstat(safeTarget);
        if (st.isFile()) {
          await unlink(safeTarget);
          deleted++;
        }
      } catch (err) {
        if (!(err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT')) throw err;
      }
    }

    await appendLogUnlocked(storeRoot, key, {
      at: new Date().toISOString(),
      type: 'restore',
      id,
      count: restored + deleted,
    });

    return {
      restored,
      deleted,
      backupId,
      backupCreatedAt: backup ? backup.createdAt : null,
    };
  });

  if (result.backupCreatedAt) {
    await updateLastVersionAt(storeRoot, key, result.backupCreatedAt);
  }
  return { restored: result.restored, deleted: result.deleted, backupId: result.backupId };
}

/**
 * Unlocked implementation of `pruneAuto`.
 * Deletes oldest `'auto'` manifests beyond `keep` and removes objects unreferenced by any remaining manifest.
 * @param {string} storeRoot
 * @param {string} key
 * @param {number} keep
 * @returns {Promise<{ prunedVersions: number, prunedObjects: number }>}
 */
async function pruneAutoUnlocked(storeRoot, key, keep) {
  if (!Number.isInteger(keep) || keep < 0) throw new Error('INVALID_PRUNE_KEEP');
  const ids = await listManifestIdsUnlocked(storeRoot, key);
  /** @type {VersionManifest[]} */
  const manifests = [];
  let hasCorruptManifest = false;
  for (const id of ids) {
    try {
      manifests.push(await readManifestByIdUnlocked(storeRoot, key, id));
    } catch {
      hasCorruptManifest = true;
    }
  }

  const autos = manifests.filter((m) => m.kind === 'auto');
  const removeIds = new Set(autos.length > keep ? autos.slice(0, autos.length - keep).map((m) => m.id) : []);

  let prunedVersions = 0;
  for (const id of removeIds) {
    await rm(manifestPath(storeRoot, key, id), { force: true });
    prunedVersions++;
  }

  let prunedObjects = 0;
  // Never garbage-collect objects if an unreadable manifest exists, to avoid deleting objects it may reference.
  if (!hasCorruptManifest) {
    const referenced = new Set();
    for (const m of manifests) {
      if (removeIds.has(m.id)) continue;
      for (const [sha] of Object.values(m.files)) referenced.add(sha);
    }

    const objRoot = objectsDir(storeRoot, key);
    /** @type {import('node:fs').Dirent[]} */
    let buckets = [];
    try {
      buckets = await readdir(objRoot, { withFileTypes: true });
    } catch (err) {
      if (!(err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT')) throw err;
    }
    for (const bucket of buckets) {
      if (!bucket.isDirectory() || bucket.name.length !== 2) continue;
      const bucketDir = path.join(objRoot, bucket.name);
      let entries;
      try {
        entries = await readdir(bucketDir, { withFileTypes: true });
      } catch {
        continue;
      }
      let remaining = 0;
      for (const e of entries) {
        if (!e.isFile()) {
          remaining++;
          continue;
        }
        const sha = `${bucket.name}${e.name}`;
        if (SHA256_RE.test(sha) && !referenced.has(sha)) {
          await rm(path.join(bucketDir, e.name), { force: true });
          prunedObjects++;
        } else {
          remaining++;
        }
      }
      if (remaining === 0) {
        await rmdir(bucketDir).catch(() => {});
      }
    }
  }

  return { prunedVersions, prunedObjects };
}

/**
 * Deletes the oldest `'auto'` manifests beyond `keep` (never deleting `'manual'` or `'before-restore'`),
 * then deletes objects no remaining manifest references.
 * @param {string} storeRoot
 * @param {string} key
 * @param {number} [keep]
 * @returns {Promise<{ prunedVersions: number, prunedObjects: number }>}
 */
export async function pruneAuto(storeRoot, key, keep = DEFAULT_PRUNE_KEEP) {
  return withKeyLock(storeRoot, key, () => pruneAutoUnlocked(storeRoot, key, keep));
}

// ---------- Save health & repair ----------

/**
 * Scans `folder` for stale crash-leftover temp files (older than 60s targeting label files)
 * and broken label files (0-byte or unparseable `.json`, 0-byte `.mask.png`).
 * @param {string} folder
 * @param {{ now?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<{ temps: StaleTempEntry[], broken: BrokenFileEntry[] }>}
 */
export async function checkHealth(folder, { now = Date.now(), signal } = {}) {
  checkAborted(signal);
  if (typeof folder !== 'string' || !folder.trim()) throw new Error('FOLDER_UNREADABLE');

  /** @type {StaleTempEntry[]} */
  const temps = [];
  /** @type {BrokenFileEntry[]} */
  const broken = [];

  /** @param {string} dir @param {string} relPrefix */
  async function walk(dir, relPrefix) {
    checkAborted(signal);
    const entries = await readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        const nextRel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
        try {
          await walk(path.join(dir, e.name), nextRel);
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
        }
        continue;
      }
      if (!e.isFile()) continue;
      checkAborted(signal);
      const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
      const full = path.join(dir, e.name);

      // 1. Check stale temp files targeting label files.
      if (tempTargetLabelRel(rel) !== null) {
        let st;
        try {
          st = await stat(full);
        } catch {
          continue;
        }
        if (st.isFile() && now - st.mtimeMs > TEMP_MIN_AGE_MS) {
          temps.push({ rel, size: st.size, mtimeMs: st.mtimeMs });
        }
        continue;
      }

      const lower = e.name.toLowerCase();
      // 2. Broken label `.json` files: 0 bytes or fails JSON.parse (BOM allowed).
      if (lower.endsWith('.json')) {
        let st;
        try {
          st = await stat(full);
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        if (st.size === 0) {
          broken.push({ rel, reason: 'empty' });
        } else if (st.size <= MAX_LABEL_BYTES) {
          try {
            const text = await readFile(full, 'utf8');
            JSON.parse(text.replace(/^\uFEFF/, ''));
          } catch {
            broken.push({ rel, reason: 'invalidJson' });
          }
        }
        continue;
      }

      // 3. Broken `.mask.png` files: 0 bytes.
      if (lower.endsWith('.mask.png')) {
        let st;
        try {
          st = await stat(full);
        } catch {
          continue;
        }
        if (st.isFile() && st.size === 0) {
          broken.push({ rel, reason: 'empty' });
        }
      }
    }
  }

  try {
    await walk(folder, '');
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new Error('FOLDER_UNREADABLE');
  }

  temps.sort((a, b) => comparePaths(a.rel, b.rel));
  broken.sort((a, b) => comparePaths(a.rel, b.rel));
  return { temps, broken };
}

/**
 * Checks if raw bytes form a valid recovery candidate for `rel`.
 * @param {string} rel
 * @param {Buffer} bytes
 */
function isValidCandidateBytes(rel, bytes) {
  if (bytes.byteLength === 0) return false;
  if (rel.toLowerCase().endsWith('.json')) {
    try {
      JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
      return true;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Deletes listed stale temp files (re-checking pattern, label target, and >60s age) and restores listed broken files
 * from the newest version whose copy is valid (parseable JSON or non-empty bytes).
 * @param {string} storeRoot
 * @param {string} key
 * @param {string} folder
 * @param {{ temps?: string[], broken?: string[], now?: number }} [options]
 * @returns {Promise<{ deleted: number, restored: number, unrecoverable: string[] }>}
 */
export async function repair(storeRoot, key, folder, { temps = [], broken = [], now = Date.now() } = {}) {
  if (!Array.isArray(temps) || !Array.isArray(broken)) throw new Error('INVALID_REL');

  return withKeyLock(storeRoot, key, async () => {
    let deleted = 0;
    const seenTemps = new Set();
    for (const rel of temps) {
      if (typeof rel !== 'string') throw new Error('VERSION_PATH_OUTSIDE');
      if (seenTemps.has(rel)) continue;
      seenTemps.add(rel);
      const target = await resolveSafePath(folder, rel, { requireLabel: false });
      if (tempTargetLabelRel(rel) === null) continue;
      let st;
      try {
        st = await lstat(target);
      } catch {
        continue;
      }
      if (!st.isFile() || now - st.mtimeMs <= TEMP_MIN_AGE_MS) continue;
      await unlink(target);
      deleted++;
    }

    // Load manifests newest-first once if there are broken files to recover.
    /** @type {VersionManifest[]} */
    const manifestsNewest = [];
    if (broken.length > 0) {
      const ids = await listManifestIdsUnlocked(storeRoot, key);
      for (let i = ids.length - 1; i >= 0; i--) {
        try {
          manifestsNewest.push(await readManifestByIdUnlocked(storeRoot, key, ids[i]));
        } catch {
          continue;
        }
      }
    }

    let restored = 0;
    /** @type {string[]} */
    const unrecoverable = [];
    const seenBroken = new Set();
    for (const rel of broken) {
      if (typeof rel !== 'string') throw new Error('VERSION_PATH_OUTSIDE');
      if (seenBroken.has(rel)) continue;
      seenBroken.add(rel);
      const target = await resolveSafePath(folder, rel, { requireLabel: true });
      let recovered = false;
      for (const m of manifestsNewest) {
        if (!Object.hasOwn(m.files, rel)) continue;
        const [sha] = m.files[rel];
        /** @type {Buffer} */
        let bytes;
        try {
          bytes = await readVerifiedObject(storeRoot, key, sha);
        } catch {
          continue;
        }
        if (!isValidCandidateBytes(rel, bytes)) continue;
        await mkdir(path.dirname(target), { recursive: true });
        await writeFileDurable(target, bytes);
        restored++;
        recovered = true;
        break;
      }
      if (!recovered) unrecoverable.push(rel);
    }

    await appendLogUnlocked(storeRoot, key, {
      at: new Date().toISOString(),
      type: 'repair',
      deleted,
      restored,
      unrecoverable: unrecoverable.length,
    });

    return { deleted, restored, unrecoverable };
  });
}

// ---------- Audit log (log.jsonl) ----------

/**
 * Reads `<storeRoot>/<key>/log.jsonl` newest-first, skipping a broken/truncated last line (or malformed lines).
 * @param {string} storeRoot
 * @param {string} key
 * @param {{ limit?: number }} [options]
 * @returns {Promise<Record<string, unknown>[]>}
 */
export async function readLog(storeRoot, key, { limit = DEFAULT_LOG_LIMIT } = {}) {
  const maxEntries = Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_LOG_LIMIT;
  return withKeyLock(storeRoot, key, async () => {
    let raw;
    try {
      raw = await readFile(logPath(storeRoot, key), 'utf8');
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') return [];
      throw err;
    }
    const lines = raw.split(/\r?\n/);
    /** @type {Record<string, unknown>[]} */
    const entries = [];
    for (let i = lines.length - 1; i >= 0 && entries.length < maxEntries; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        if (isRecord(parsed)) entries.push(parsed);
      } catch {
        // Skip a broken/truncated line (such as an interrupted last append).
      }
    }
    return entries;
  });
}
