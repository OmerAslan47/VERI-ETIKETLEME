// IPC and auto-version timer for the versioning module (review status, version history, local save safety).
// Folder paths and scan caches stay in the main process; the page never sends or receives file paths.
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import {
  checkHealth,
  createVersion,
  diffVersion,
  listTracked,
  listVersions,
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

const VALID_STATUSES = new Set(['draft', 'reviewed', 'approved']);
const VALID_MINUTES = new Set([5, 10, 30, 60]);
const VALID_VERSION_KINDS = new Set(['manual', 'auto', 'before-restore']);
const VALID_DIFF_CHANGES = new Set(['modified', 'deleted', 'created']);
const MAX_NOTE_LENGTH = 200;
const AUTO_TICK_MS = 60_000;
const LOG_LIMIT = 50;

/** @type {Map<string, { itemRels: Set<string>, labelRels: Set<string> }>} */
const scanCache = new Map();
/** @type {Map<string, Map<string, Set<string>>>} */
const diffCache = new Map();
/** @type {Map<string, { temps: Set<string>, broken: Set<string> }>} */
const healthCache = new Map();
/** @type {Map<string, AbortController>} */
const openControllers = new Map();
/** @type {Map<string, Promise<unknown>>} */
const folderLocks = new Map();

/** @type {ReturnType<typeof setInterval> | null} */
let autoTimer = null;
let autoTickRunning = false;
/** Last time the auto tick looked at a folder (ms), so an unchanged folder is rescanned once per interval, not every minute. @type {Map<string, number>} */
const lastAutoCheck = new Map();
let pickBusy = false;

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isRecord = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** @returns {string} */
const getStoreRoot = () => path.join(app.getPath('userData'), 'versioning');

/** @param {string} p */
const normalizeFsPath = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

/**
 * Normalizes core/fs errors to public codes so OS paths never leak to the page.
 * @param {unknown} err
 */
function publicError(err) {
  const code = isRecord(err) && typeof err.code === 'string' ? err.code : '';
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (code === 'VERSION_CORRUPT' || msg === 'VERSION_CORRUPT' || msg.startsWith('VERSION_CORRUPT:')) {
    return new Error('VERSION_CORRUPT');
  }
  return new Error('VERSIONING_FAILED');
}

/**
 * Serializes mutating operations on the same tracked folder key.
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function withFolderLock(key, fn) {
  const prev = folderLocks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const cleanup = next.then(
    () => {
      if (folderLocks.get(key) === cleanup) folderLocks.delete(key);
    },
    () => {
      if (folderLocks.get(key) === cleanup) folderLocks.delete(key);
    },
  );
  folderLocks.set(key, cleanup);
  return next;
}

/** @param {string} dir */
async function dirExists(dir) {
  if (!dir) return false;
  try {
    const st = await stat(dir);
    return st.isDirectory();
  } catch {
    return false;
  }
}

/**
 * @param {unknown} raw
 * @returns {{ enabled: boolean, minutes: 5 | 10 | 30 | 60 }}
 */
function normalizeAuto(raw) {
  const enabled = isRecord(raw) && typeof raw.enabled === 'boolean' ? raw.enabled : true;
  const minRaw = isRecord(raw) && typeof raw.minutes === 'number' ? raw.minutes : 10;
  const minutes = /** @type {5 | 10 | 30 | 60} */ (VALID_MINUTES.has(minRaw) ? minRaw : 10);
  return { enabled, minutes };
}

/**
 * @param {unknown} raw
 */
function sanitizeVersion(raw) {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!id) return null;
  const kindRaw = typeof raw.kind === 'string' ? raw.kind : 'manual';
  const kind = /** @type {'manual' | 'auto' | 'before-restore'} */ (
    VALID_VERSION_KINDS.has(kindRaw) ? kindRaw : 'manual'
  );
  return {
    id,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    kind,
    note: typeof raw.note === 'string' ? raw.note : '',
    files: typeof raw.files === 'number' && Number.isFinite(raw.files) ? raw.files : 0,
    bytes: typeof raw.bytes === 'number' && Number.isFinite(raw.bytes) ? raw.bytes : 0,
    added: typeof raw.added === 'number' && Number.isFinite(raw.added) ? raw.added : 0,
    changed: typeof raw.changed === 'number' && Number.isFinite(raw.changed) ? raw.changed : 0,
    removed: typeof raw.removed === 'number' && Number.isFinite(raw.removed) ? raw.removed : 0,
  };
}

/**
 * Returns versions sorted newest-first.
 * @param {unknown} rawList
 */
function sanitizeVersions(rawList) {
  if (!Array.isArray(rawList)) return [];
  const list = rawList.map(sanitizeVersion).filter((v) => v !== null);
  list.sort((a, b) => {
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    const aOk = Number.isFinite(ta);
    const bOk = Number.isFinite(tb);
    if (aOk && bOk && tb !== ta) return tb - ta;
    return b.id.localeCompare(a.id);
  });
  return list;
}

/**
 * @param {string} root
 * @param {unknown} key
 */
async function requireTracked(root, key) {
  if (typeof key !== 'string' || !key) throw new Error('VERSIONING_FAILED');
  const rawList = await listTracked(root);
  if (!Array.isArray(rawList)) throw new Error('VERSIONING_FAILED');
  const found = rawList.find((e) => e && e.key === key);
  if (!found) throw new Error('VERSIONING_FAILED');
  const folder = typeof found.path === 'string' ? found.path : '';
  const name =
    typeof found.name === 'string' && found.name ? found.name : folder ? path.basename(folder) : key;
  const exists = await dirExists(folder);
  return {
    key,
    folder,
    name,
    exists,
    auto: normalizeAuto(found.auto),
    addedAt: typeof found.addedAt === 'string' ? found.addedAt : null,
  };
}

/**
 * Builds the sanitized tracked folder list for the renderer (never exposes file paths).
 * @param {string} root
 */
async function buildTrackedList(root) {
  const rawList = await listTracked(root);
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const raw of rawList) {
    if (!raw || typeof raw.key !== 'string' || !raw.key) continue;
    const key = raw.key;
    const folder = typeof raw.path === 'string' ? raw.path : '';
    const name = typeof raw.name === 'string' && raw.name ? raw.name : folder ? path.basename(folder) : key;
    const exists = await dirExists(folder);
    const auto = normalizeAuto(raw.auto);
    const addedAt = typeof raw.addedAt === 'string' ? raw.addedAt : null;

    let lastVersionAt = typeof raw.lastVersionAt === 'string' ? raw.lastVersionAt : null;
    /** @type {string | null} */
    let lastAutoAt = null;
    let versionCount = 0;
    try {
      const versions = sanitizeVersions(await listVersions(root, key));
      versionCount = versions.length;
      if (versions.length > 0) lastVersionAt = versions[0].createdAt || lastVersionAt;
      const latestAuto = versions.find((v) => v.kind === 'auto');
      if (latestAuto) lastAutoAt = latestAuto.createdAt || null;
    } catch {
      // One corrupt folder history should not prevent listing tracked folders.
    }

    out.push({ key, name, exists, auto, addedAt, lastVersionAt, lastAutoAt, versionCount });
  }
  return out;
}

/**
 * @param {string} root
 * @param {string} key
 * @param {unknown} id
 */
async function requireVersionId(root, key, id) {
  if (typeof id !== 'string' || !id) throw new Error('VERSIONING_FAILED');
  const versions = sanitizeVersions(await listVersions(root, key));
  if (!versions.some((v) => v.id === id)) throw new Error('VERSIONING_FAILED');
  return id;
}

/**
 * Validates and deduplicates a non-empty array of relative paths against an allowed set.
 * @param {unknown} rels
 * @param {Set<string> | undefined} allowed
 * @param {boolean} allowEmpty
 * @returns {string[]}
 */
function validateRelList(rels, allowed, allowEmpty) {
  if (!Array.isArray(rels)) throw new Error('VERSIONING_FAILED');
  if (!allowEmpty && rels.length === 0) throw new Error('VERSIONING_FAILED');
  if (!allowed && rels.length > 0) throw new Error('VERSIONING_FAILED');
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const item of rels) {
    if (typeof item !== 'string' || !item || !allowed?.has(item)) throw new Error('VERSIONING_FAILED');
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

/** @param {unknown} raw */
function sanitizeLogEntry(raw) {
  if (!isRecord(raw)) return null;
  const at = typeof raw.at === 'string' ? raw.at : '';
  const type = typeof raw.type === 'string' ? raw.type : '';
  if (!type) return null;
  /** @type {Record<string, unknown>} */
  const out = { at, type };
  if (typeof raw.status === 'string') out.status = raw.status;
  else if (typeof raw.to === 'string') out.status = raw.to;
  if (typeof raw.returned === 'boolean') out.returned = raw.returned;
  if (typeof raw.count === 'number' && Number.isFinite(raw.count)) out.count = raw.count;
  else if (Array.isArray(raw.rels)) out.count = raw.rels.length;
  if (typeof raw.kind === 'string') out.kind = raw.kind;
  if (typeof raw.id === 'string') out.id = raw.id;
  else if (typeof raw.versionId === 'string') out.id = raw.versionId;
  if (typeof raw.note === 'string') out.note = raw.note;
  if (typeof raw.files === 'number' && Number.isFinite(raw.files)) out.files = raw.files;
  if (Array.isArray(raw.restored)) out.restored = raw.restored.length;
  else if (typeof raw.restored === 'number' && Number.isFinite(raw.restored)) out.restored = raw.restored;
  if (Array.isArray(raw.deleted)) out.deleted = raw.deleted.length;
  else if (typeof raw.deleted === 'number' && Number.isFinite(raw.deleted)) out.deleted = raw.deleted;
  if (Array.isArray(raw.unrecoverable)) out.unrecoverable = raw.unrecoverable.length;
  else if (typeof raw.unrecoverable === 'number' && Number.isFinite(raw.unrecoverable)) {
    out.unrecoverable = raw.unrecoverable;
  }
  if (typeof raw.backupId === 'string') out.backupId = raw.backupId;
  return out;
}

/** @param {string} key */
function notifyChanged(key) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('versioning:changed', { key });
  }
}

async function runAutoTick() {
  if (autoTickRunning) return;
  autoTickRunning = true;
  try {
    const root = getStoreRoot();
    /** @type {unknown} */
    let tracked;
    try {
      tracked = await listTracked(root);
    } catch (err) {
      console.error('[versioning] auto tick failed to list tracked folders:', err);
      return;
    }
    if (!Array.isArray(tracked)) return;

    for (const raw of tracked) {
      if (!isRecord(raw) || typeof raw.key !== 'string' || !raw.key) continue;
      const key = raw.key;
      const auto = normalizeAuto(raw.auto);
      if (!auto.enabled) continue;
      const folder = typeof raw.path === 'string' ? raw.path : '';
      if (!folder) continue;

      try {
        const created = await withFolderLock(key, async () => {
          // Re-verify folder is still tracked and auto-enabled when lock is acquired.
          const currentList = await listTracked(root);
          const current = Array.isArray(currentList)
            ? currentList.find((e) => e && e.key === key)
            : null;
          if (!current) return false;
          const currentAuto = normalizeAuto(current.auto);
          if (!currentAuto.enabled) return false;
          const currentFolder = typeof current.path === 'string' ? current.path : '';
          if (!(await dirExists(currentFolder))) return false;

          const versions = sanitizeVersions(await listVersions(root, key));
          const newestMs = versions.length > 0 ? Date.parse(versions[0].createdAt) : -Infinity;
          const dueMs = currentAuto.minutes * 60_000;
          const since = Math.max(newestMs, lastAutoCheck.get(key) ?? -Infinity);
          if (Number.isFinite(since) && Date.now() - since < dueMs) return false;
          lastAutoCheck.set(key, Date.now());

          const summary = await createVersion(root, key, currentFolder, { kind: 'auto', note: '' });
          if (summary) {
            await pruneAuto(root, key);
            return true;
          }
          return false;
        });

        if (created) notifyChanged(key);
      } catch (err) {
        console.error('[versioning] auto version failed:', key, err);
      }
    }
  } finally {
    autoTickRunning = false;
  }
}

export function registerVersioningHandlers() {
  if (autoTimer) {
    clearInterval(autoTimer);
    autoTimer = null;
  }
  autoTimer = setInterval(() => {
    void runAutoTick();
  }, AUTO_TICK_MS);
  autoTimer.unref();

  app.on('will-quit', () => {
    if (autoTimer) {
      clearInterval(autoTimer);
      autoTimer = null;
    }
    for (const ctrl of openControllers.values()) ctrl.abort();
    openControllers.clear();
  });

  ipcMain.handle('versioning:list', async () => {
    try {
      return await buildTrackedList(getStoreRoot());
    } catch (err) {
      throw publicError(err);
    }
  });

  ipcMain.handle('versioning:add', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || pickBusy) return null;
    pickBusy = true;
    try {
      const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
      if (picked.canceled || !picked.filePaths[0]) return null;
      const dir = picked.filePaths[0];
      const root = getStoreRoot();
      const added = await track(root, dir);

      let addedKey = added && typeof added.key === 'string' ? added.key : '';
      if (!addedKey) {
        const list = await listTracked(root);
        const target = normalizeFsPath(dir);
        const match = Array.isArray(list)
          ? list.find((e) => {
              const f = e && typeof e.path === 'string' ? e.path : '';
              return f && normalizeFsPath(f) === target;
            })
          : null;
        if (match && typeof match.key === 'string') addedKey = match.key;
      }

      if (addedKey) {
        await withFolderLock(addedKey, async () => {
          try {
            const summary = await createVersion(root, addedKey, dir, { kind: 'auto', note: '' });
            if (summary) await pruneAuto(root, addedKey);
          } catch (err) {
            console.error('[versioning] initial auto version failed:', addedKey, err);
          }
        });
      }

      return await buildTrackedList(root);
    } catch (err) {
      throw publicError(err);
    } finally {
      pickBusy = false;
    }
  });

  ipcMain.handle('versioning:remove', async (_event, payload) => {
    try {
      if (!isRecord(payload)) throw new Error('VERSIONING_FAILED');
      const { key, deleteHistory } = payload;
      if (typeof deleteHistory !== 'boolean') throw new Error('VERSIONING_FAILED');
      const root = getStoreRoot();
      const entry = await requireTracked(root, key);
      await withFolderLock(entry.key, async () => {
        await untrack(root, entry.key, { deleteHistory });
      });
      scanCache.delete(entry.key);
      diffCache.delete(entry.key);
      healthCache.delete(entry.key);
      const ctrl = openControllers.get(entry.key);
      if (ctrl) {
        ctrl.abort();
        openControllers.delete(entry.key);
      }
      return await buildTrackedList(root);
    } catch (err) {
      throw publicError(err);
    }
  });

  ipcMain.handle('versioning:set-auto', async (_event, payload) => {
    try {
      if (!isRecord(payload)) throw new Error('VERSIONING_FAILED');
      const { key, enabled, minutes } = payload;
      if (typeof enabled !== 'boolean') throw new Error('VERSIONING_FAILED');
      if (typeof minutes !== 'number' || !VALID_MINUTES.has(minutes)) throw new Error('VERSIONING_FAILED');
      const root = getStoreRoot();
      const entry = await requireTracked(root, key);
      await setAuto(root, entry.key, { enabled, minutes });
      return await buildTrackedList(root);
    } catch (err) {
      throw publicError(err);
    }
  });

  ipcMain.handle('versioning:open', async (_event, key) => {
    try {
      const root = getStoreRoot();
      const entry = await requireTracked(root, key);
      if (!entry.exists) {
        scanCache.set(entry.key, { itemRels: new Set(), labelRels: new Set() });
        let recovered = false;
        try {
          const st = await readStatus(root, entry.key);
          recovered = Boolean(isRecord(st) && st.recovered);
        } catch {
          // Ignore status read errors when folder itself is missing.
        }
        return {
          key: entry.key,
          name: entry.name,
          exists: false,
          items: [],
          labelFiles: 0,
          tooLarge: 0,
          truncated: false,
          recovered,
        };
      }

      const prev = openControllers.get(entry.key);
      if (prev) prev.abort();
      const ctrl = new AbortController();
      openControllers.set(entry.key, ctrl);

      try {
        const [scan, statusDoc] = await Promise.all([
          scanFolder(entry.folder, { signal: ctrl.signal }),
          readStatus(root, entry.key),
        ]);
        const rawItems = Array.isArray(scan?.items) ? scan.items : [];
        const rawLabelFiles = Array.isArray(scan?.labelFiles) ? scan.labelFiles : [];
        const statusItems = isRecord(statusDoc?.items) ? statusDoc.items : {};

        /** @type {Set<string>} */
        const itemRels = new Set();
        /** @type {Set<string>} */
        const labelRels = new Set();
        for (const lf of rawLabelFiles) {
          if (isRecord(lf) && typeof lf.rel === 'string' && lf.rel) labelRels.add(lf.rel);
        }

        const items = [];
        for (const raw of rawItems) {
          if (!isRecord(raw) || typeof raw.rel !== 'string' || !raw.rel) continue;
          const rel = raw.rel;
          itemRels.add(rel);
          const kind = typeof raw.kind === 'string' && raw.kind ? raw.kind : 'other';
          const labeled = Boolean(raw.labeled);
          const stored = statusItems[rel];
          const storedStatus =
            isRecord(stored) && typeof stored.status === 'string' && VALID_STATUSES.has(stored.status)
              ? stored.status
              : null;
          const status = /** @type {'unlabeled' | 'draft' | 'reviewed' | 'approved'} */ (
            storedStatus ?? (labeled ? 'draft' : 'unlabeled')
          );
          const at = isRecord(stored) && typeof stored.at === 'string' ? stored.at : null;
          items.push({ rel, kind, labeled, status, at });
        }

        scanCache.set(entry.key, { itemRels, labelRels });
        const tooLarge = Array.isArray(scan?.tooLarge)
          ? scan.tooLarge.length
          : typeof scan?.tooLarge === 'number' && Number.isFinite(scan.tooLarge)
            ? scan.tooLarge
            : 0;

        return {
          key: entry.key,
          name: entry.name,
          exists: true,
          items,
          labelFiles: rawLabelFiles.length,
          tooLarge,
          truncated: Boolean(scan?.truncated),
          recovered: Boolean(statusDoc?.recovered),
        };
      } finally {
        if (openControllers.get(entry.key) === ctrl) openControllers.delete(entry.key);
      }
    } catch (err) {
      throw publicError(err);
    }
  });

  ipcMain.handle('versioning:set-status', async (_event, payload) => {
    try {
      if (!isRecord(payload)) throw new Error('VERSIONING_FAILED');
      const { key, rels, status, returned } = payload;
      if (typeof status !== 'string' || !VALID_STATUSES.has(status)) throw new Error('VERSIONING_FAILED');
      if (returned !== undefined && typeof returned !== 'boolean') throw new Error('VERSIONING_FAILED');
      const isReturned = Boolean(returned);
      if (isReturned && status !== 'draft') throw new Error('VERSIONING_FAILED');

      const root = getStoreRoot();
      const entry = await requireTracked(root, key);
      const cached = scanCache.get(entry.key);
      const uniqueRels = validateRelList(rels, cached?.itemRels, false);

      const res = await setStatus(root, entry.key, uniqueRels, status, { returned: isReturned });
      const statusItems = isRecord(res?.items) ? res.items : {};
      const nowIso = typeof res?.at === 'string' ? res.at : new Date().toISOString();

      /** @type {Record<string, { status: 'draft' | 'reviewed' | 'approved', at: string | null }>} */
      const updated = {};
      for (const rel of uniqueRels) {
        const rec = statusItems[rel];
        const recStatus =
          isRecord(rec) && typeof rec.status === 'string' && VALID_STATUSES.has(rec.status)
            ? /** @type {'draft' | 'reviewed' | 'approved'} */ (rec.status)
            : /** @type {'draft' | 'reviewed' | 'approved'} */ (status);
        const recAt = isRecord(rec) && typeof rec.at === 'string' ? rec.at : nowIso;
        updated[rel] = { status: recStatus, at: recAt };
      }
      return { updated };
    } catch (err) {
      throw publicError(err);
    }
  });

  ipcMain.handle('versioning:versions', async (_event, key) => {
    try {
      const root = getStoreRoot();
      const entry = await requireTracked(root, key);
      return sanitizeVersions(await listVersions(root, entry.key));
    } catch (err) {
      throw publicError(err);
    }
  });

  ipcMain.handle('versioning:snapshot', async (_event, payload) => {
    try {
      if (!isRecord(payload)) throw new Error('VERSIONING_FAILED');
      const { key, note } = payload;
      if (note !== undefined && (typeof note !== 'string' || note.length > MAX_NOTE_LENGTH)) {
        throw new Error('VERSIONING_FAILED');
      }
      const root = getStoreRoot();
      const entry = await requireTracked(root, key);
      if (!entry.exists) throw new Error('VERSIONING_FAILED');

      const summary = await withFolderLock(entry.key, async () =>
        createVersion(root, entry.key, entry.folder, { kind: 'manual', note: (note ?? '').trim() }),
      );
      return summary ? sanitizeVersion(summary) : null;
    } catch (err) {
      throw publicError(err);
    }
  });

  ipcMain.handle('versioning:diff', async (_event, payload) => {
    try {
      if (!isRecord(payload)) throw new Error('VERSIONING_FAILED');
      const { key, id } = payload;
      const root = getStoreRoot();
      const entry = await requireTracked(root, key);
      if (!entry.exists) throw new Error('VERSIONING_FAILED');
      const validId = await requireVersionId(root, entry.key, id);

      const rawDiff = await diffVersion(root, entry.key, entry.folder, validId);
      const entries = [];
      /** @type {Set<string>} */
      const relSet = new Set();
      if (Array.isArray(rawDiff)) {
        for (const item of rawDiff) {
          if (!isRecord(item) || typeof item.rel !== 'string' || !item.rel) continue;
          const change =
            typeof item.change === 'string' && VALID_DIFF_CHANGES.has(item.change) ? item.change : 'modified';
          relSet.add(item.rel);
          entries.push({ rel: item.rel, change });
        }
      }

      let byId = diffCache.get(entry.key);
      if (!byId) {
        byId = new Map();
        diffCache.set(entry.key, byId);
      }
      byId.set(validId, relSet);
      return entries;
    } catch (err) {
      throw publicError(err);
    }
  });

  ipcMain.handle('versioning:restore', async (_event, payload) => {
    try {
      if (!isRecord(payload)) throw new Error('VERSIONING_FAILED');
      const { key, id, rels } = payload;
      const root = getStoreRoot();
      const entry = await requireTracked(root, key);
      if (!entry.exists) throw new Error('VERSIONING_FAILED');
      const validId = await requireVersionId(root, entry.key, id);

      /** @type {string[] | undefined} */
      let uniqueRels;
      if (rels !== undefined) {
        /** @type {Set<string>} */
        const allowed = new Set();
        const fromDiff = diffCache.get(entry.key)?.get(validId);
        if (fromDiff) for (const r of fromDiff) allowed.add(r);
        const fromScan = scanCache.get(entry.key)?.labelRels;
        if (fromScan) for (const r of fromScan) allowed.add(r);
        uniqueRels = validateRelList(rels, allowed, false);
      }

      const res = await withFolderLock(entry.key, async () =>
        restoreVersion(root, entry.key, entry.folder, validId, uniqueRels ? { rels: uniqueRels } : {}),
      );
      diffCache.delete(entry.key);
      healthCache.delete(entry.key);

      const restored = Array.isArray(res?.restored)
        ? res.restored.length
        : typeof res?.restored === 'number' && Number.isFinite(res.restored)
          ? res.restored
          : 0;
      const deleted = Array.isArray(res?.deleted)
        ? res.deleted.length
        : typeof res?.deleted === 'number' && Number.isFinite(res.deleted)
          ? res.deleted
          : 0;
      const backupId = typeof res?.backupId === 'string' && res.backupId ? res.backupId : null;
      return { restored, deleted, backupId };
    } catch (err) {
      throw publicError(err);
    }
  });

  ipcMain.handle('versioning:health', async (_event, key) => {
    try {
      const root = getStoreRoot();
      const entry = await requireTracked(root, key);
      if (!entry.exists) throw new Error('VERSIONING_FAILED');
      const res = await checkHealth(entry.folder);

      const temps = [];
      /** @type {Set<string>} */
      const tempSet = new Set();
      if (Array.isArray(res?.temps)) {
        for (const item of res.temps) {
          if (!isRecord(item) || typeof item.rel !== 'string' || !item.rel) continue;
          tempSet.add(item.rel);
          temps.push({
            rel: item.rel,
            size: typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : 0,
            mtimeMs: typeof item.mtimeMs === 'number' && Number.isFinite(item.mtimeMs) ? item.mtimeMs : 0,
          });
        }
      }

      const broken = [];
      /** @type {Set<string>} */
      const brokenSet = new Set();
      if (Array.isArray(res?.broken)) {
        for (const item of res.broken) {
          if (!isRecord(item) || typeof item.rel !== 'string' || !item.rel) continue;
          brokenSet.add(item.rel);
          broken.push({
            rel: item.rel,
            reason: typeof item.reason === 'string' ? item.reason : 'unknown',
          });
        }
      }

      healthCache.set(entry.key, { temps: tempSet, broken: brokenSet });
      return { temps, broken };
    } catch (err) {
      throw publicError(err);
    }
  });

  ipcMain.handle('versioning:repair', async (_event, payload) => {
    try {
      if (!isRecord(payload)) throw new Error('VERSIONING_FAILED');
      const { key, temps, broken } = payload;
      const root = getStoreRoot();
      const entry = await requireTracked(root, key);
      if (!entry.exists) throw new Error('VERSIONING_FAILED');

      const cached = healthCache.get(entry.key);
      const uniqueTemps = validateRelList(temps, cached?.temps, true);
      const uniqueBroken = validateRelList(broken, cached?.broken, true);
      if (uniqueTemps.length === 0 && uniqueBroken.length === 0) throw new Error('VERSIONING_FAILED');

      const res = await withFolderLock(entry.key, async () =>
        repair(root, entry.key, entry.folder, { temps: uniqueTemps, broken: uniqueBroken }),
      );
      healthCache.delete(entry.key);
      diffCache.delete(entry.key);

      const deleted = Array.isArray(res?.deleted)
        ? res.deleted.length
        : typeof res?.deleted === 'number' && Number.isFinite(res.deleted)
          ? res.deleted
          : 0;
      const restored = Array.isArray(res?.restored)
        ? res.restored.length
        : typeof res?.restored === 'number' && Number.isFinite(res.restored)
          ? res.restored
          : 0;
      const unrecoverableFiles = Array.isArray(res?.unrecoverable)
        ? res.unrecoverable.filter((/** @type {unknown} */ x) => typeof x === 'string')
        : [];
      const unrecoverable = Array.isArray(res?.unrecoverable)
        ? unrecoverableFiles.length
        : typeof res?.unrecoverable === 'number' && Number.isFinite(res.unrecoverable)
          ? res.unrecoverable
          : 0;
      return { deleted, restored, unrecoverable, unrecoverableFiles };
    } catch (err) {
      throw publicError(err);
    }
  });

  ipcMain.handle('versioning:log', async (_event, key) => {
    try {
      const root = getStoreRoot();
      const entry = await requireTracked(root, key);
      const raw = await readLog(root, entry.key, { limit: LOG_LIMIT });
      if (!Array.isArray(raw)) return [];
      const entries = raw.map(sanitizeLogEntry).filter((x) => x !== null);
      if (entries.length > 1) {
        const first = Date.parse(String(entries[0].at ?? ''));
        const last = Date.parse(String(entries[entries.length - 1].at ?? ''));
        if (Number.isFinite(first) && Number.isFinite(last) && first < last) {
          entries.reverse();
        }
      }
      return entries.slice(0, LOG_LIMIT);
    } catch (err) {
      throw publicError(err);
    }
  });
}
