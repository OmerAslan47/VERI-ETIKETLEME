// IPC for the time-series & sensor editor (module `text-multimodal`, slot `time-series`).
// The chosen folder, file paths, worker thread, hook handle, and last export directory stay in the main process:
// the page sends only folderId, file index, viewport queries, and validated edits.
import { BrowserWindow, app, dialog, ipcMain, shell } from 'electron';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { createUniqueDir } from './frames.js';
import { checkHookUrl, httpHook, stdioHook } from './prelabel.js';
import { timeseriesClient } from './timeseries-client.js';
import {
  checkTsEdit,
  checkTsPrediction,
  exportTsLabels,
  folderVocabulary,
  listTimeSeries,
  readTsLabels,
  validateTsInfo,
  writeTsLabels,
} from './timeseries-labels.js';
import { MAX_VISIBLE_CHANNELS, readTimeSeries } from './timeseries.js';

const HOOK_TIMEOUT_MS = 10 * 60_000;

const PUBLIC = [
  'TS_BAD_REQUEST',
  'TS_FOLDER_UNREADABLE',
  'TS_NO_FILES',
  'TS_UNREADABLE',
  'TS_INVALID',
  'TS_TOO_LARGE',
  'CANCELLED',
  'SOURCE_LOST',
  'AbortError',
  'LABEL_INVALID',
  'LABEL_UNREADABLE',
  'LABEL_CONFLICT',
  'LABEL_SAVE_FAILED',
  'HOOK_UNREACHABLE',
  'HOOK_INVALID_RESPONSE',
  'HOOK_ERROR',
  'HOOK_START_FAILED',
  'HOOK_URL_INVALID',
];

const FATAL_HOOK = ['HOOK_UNREACHABLE', 'HOOK_START_FAILED', 'HOOK_INVALID_RESPONSE'];

/** @type {{ id: number, files: Awaited<ReturnType<typeof listTimeSeries>>['files'] } | null} */
let folder = null;
let nextId = 1;
/** Cached metadata per file path in the open folder (timeAxis + channel names) for saves/predicts/exports.
 * @type {Map<string, { timeAxis: import('./timeseries.js').TsTimeAxis, channels: string[] }>} */
const metaCache = new Map();
/** Which file is currently indexed in the worker. @type {{ folderId: number, index: number, file: string } | null} */
let indexed = null;

/** @type {import('./prelabel.js').PrelabelHook | null} */
let hook = null;
/** @type {ReturnType<typeof validateTsInfo> | null} */
let hookInfo = null;
let scriptPath = '';
let pythonPath = '';
let busy = false;
let lastOutput = '';
/** @type {AbortController | null} */
let exportAbort = null;

const client = timeseriesClient({
  onLost: () => {
    indexed = null;
  },
});

/** @param {unknown} request */
function fileAt(request) {
  const { folderId, index } = /** @type {{ folderId?: unknown, index?: unknown }} */ (request ?? {});
  if (
    !folder ||
    folderId !== folder.id ||
    !Number.isInteger(index) ||
    Number(index) < 0 ||
    Number(index) >= folder.files.length
  ) {
    throw new Error('TS_BAD_REQUEST');
  }
  return folder.files[Number(index)];
}

/**
 * @param {string} channel
 * @param {(event: Electron.IpcMainInvokeEvent, request: any) => Promise<unknown> | unknown} fn
 */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, request) => {
    try {
      return await fn(event, request);
    } catch (err) {
      const name = err instanceof Error ? (err.name === 'AbortError' ? 'AbortError' : err.message) : '';
      throw new Error(PUBLIC.some((code) => name === code || name.startsWith(`${code}:`)) ? name : 'TS_FAILED');
    }
  });
}

/** @param {Electron.IpcMainInvokeEvent} event @param {Electron.OpenDialogOptions} options */
async function pick(event, options) {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || busy) return null;
  busy = true;
  try {
    const picked = await dialog.showOpenDialog(win, options);
    return picked.canceled ? null : picked.filePaths[0];
  } finally {
    busy = false;
  }
}

function closeHook() {
  const prev = hook;
  hook = null;
  hookInfo = null;
  try {
    prev?.close();
  } catch {}
}

/** @param {unknown} err */
function isFatalHookError(err) {
  const msg = err instanceof Error ? err.message : '';
  return FATAL_HOOK.some((code) => msg === code || msg.startsWith(`${code}:`));
}

/** @param {Electron.WebContents} sender @param {'open' | 'export'} kind @param {number} done @param {number} total */
function sendProgress(sender, kind, done, total) {
  if (!sender.isDestroyed()) sender.send('tslab:progress', { kind, done, total });
}

export function registerTimeSeriesHandlers() {
  app.on('will-quit', () => {
    closeHook();
    exportAbort?.abort();
    void client.close();
  });

  handle('tslab:pick-folder', async (event) => {
    const dir = await pick(event, { properties: ['openDirectory'] });
    if (!dir) return null;
    const { files, truncated } = await listTimeSeries(dir);
    if (files.length === 0) throw new Error('TS_NO_FILES');
    folder = { id: nextId++, files };
    metaCache.clear();
    indexed = null;
    return {
      folderId: folder.id,
      name: path.basename(dir) || dir,
      files: files.map(({ rel, labeled }) => ({ rel, labeled })),
      truncated,
      vocab: await folderVocabulary(files),
    };
  });

  handle('tslab:open', async (event, request) => {
    const entry = fileAt(request);
    const id = /** @type {NonNullable<typeof folder>} */ (folder).id;
    const rawOpts = request?.options;
    let timeColumn;
    if (rawOpts !== undefined && rawOpts !== null) {
      if (typeof rawOpts !== 'object' || Array.isArray(rawOpts)) throw new Error('TS_BAD_REQUEST');
      if (rawOpts.timeColumn !== undefined) {
        if (typeof rawOpts.timeColumn !== 'string' || !rawOpts.timeColumn || rawOpts.timeColumn.length > 256) {
          throw new Error('TS_BAD_REQUEST');
        }
        timeColumn = rawOpts.timeColumn;
      }
    }

    indexed = null;
    const meta = await client.index(entry.file, {
      timeColumn,
      onProgress: (done, total) => sendProgress(event.sender, 'open', done, total),
    });

    if (!folder || folder.id !== id) throw new Error('CANCELLED');
    indexed = { folderId: id, index: Number(request.index), file: entry.file };
    metaCache.set(entry.file, {
      timeAxis: meta.timeAxis,
      channels: meta.channels.map((/** @type {{ name: string }} */ c) => c.name),
    });

    const labels = await readTsLabels(entry.file, {
      start: meta.timeAxis.start,
      end: meta.timeAxis.end,
    }).catch((/** @type {Error} */ err) => ({ error: err.message }));

    return { ...meta, labels };
  });

  handle('tslab:window', async (_event, request) => {
    const entry = fileAt(request);
    if (!indexed || indexed.folderId !== request.folderId || indexed.index !== request.index || indexed.file !== entry.file) {
      throw new Error('TS_BAD_REQUEST');
    }
    const { start, end, widthPx, channels } = request;
    if (
      typeof start !== 'number' ||
      !Number.isFinite(start) ||
      typeof end !== 'number' ||
      !Number.isFinite(end) ||
      end < start ||
      !Number.isInteger(widthPx) ||
      widthPx < 1 ||
      widthPx > 8192 ||
      !Array.isArray(channels) ||
      channels.length > MAX_VISIBLE_CHANNELS ||
      !channels.every((c) => typeof c === 'string' && c.length > 0 && c.length <= 256)
    ) {
      throw new Error('TS_BAD_REQUEST');
    }
    return client.window({ start, end, widthPx, channels });
  });

  handle('tslab:save', async (_event, request) => {
    const entry = fileAt(request);
    const cached = metaCache.get(entry.file);
    if (!cached) throw new Error('TS_BAD_REQUEST');
    const edit = checkTsEdit(request?.edit, cached.timeAxis);
    const result = await writeTsLabels(entry.file, edit);
    entry.labeled = result.stamp !== null;
    return result;
  });

  handle('tslab:cancel', () => {
    client.cancel();
    exportAbort?.abort();
  });

  handle('tslab:hook-pick-script', async (event, filterName) => {
    const file = await pick(event, {
      properties: ['openFile'],
      filters: [{ name: String(filterName ?? 'Python'), extensions: ['py'] }],
    });
    if (file) scriptPath = file;
    return file ? path.basename(file) : null;
  });

  handle('tslab:hook-pick-python', async (event, filterName) => {
    const file = await pick(event, {
      properties: ['openFile'],
      filters: [{ name: String(filterName ?? 'Python'), extensions: ['exe'] }],
    });
    if (file) pythonPath = file;
    return file ? path.basename(file) : null;
  });

  handle('tslab:hook-connect', async (_event, options) => {
    const { transport, url } = options ?? {};
    if (busy || (transport !== 'http' && transport !== 'stdio')) throw new Error('TS_BAD_REQUEST');
    if (transport === 'stdio' && !scriptPath) throw new Error('HOOK_START_FAILED');
    busy = true;
    closeHook();
    try {
      const [command, ...args] = pythonPath
        ? [pythonPath, '-u', scriptPath, '--stdio']
        : ['py', '-3.12', '-u', scriptPath, '--stdio'];
      hook =
        transport === 'http'
          ? httpHook(checkHookUrl(url), { timeoutMs: HOOK_TIMEOUT_MS, validate: validateTsInfo })
          : stdioHook({ command, args, cwd: path.dirname(scriptPath), timeoutMs: HOOK_TIMEOUT_MS, validate: validateTsInfo });
      hookInfo = /** @type {ReturnType<typeof validateTsInfo>} */ (/** @type {unknown} */ (await hook.info()));
      return hookInfo;
    } catch (err) {
      closeHook();
      throw err;
    } finally {
      busy = false;
    }
  });

  handle('tslab:hook-disconnect', () => closeHook());

  handle('tslab:hook-predict', async (_event, request) => {
    const entry = fileAt(request);
    const [current, info] = [hook, hookInfo];
    if (!current || !info) throw new Error('HOOK_UNREACHABLE');
    const cached = metaCache.get(entry.file);
    if (!cached) throw new Error('TS_BAD_REQUEST');
    try {
      const reply = await current.predict(
        /** @type {any} */ ({
          schemaVersion: 1,
          kind: 'timeseries',
          seriesId: entry.rel,
          filePath: entry.file,
          timeColumn: cached.timeAxis.column,
          channels: cached.channels,
          tasks: info.tasks,
        }),
      );
      return checkTsPrediction(reply, info, { start: cached.timeAxis.start, end: cached.timeAxis.end });
    } catch (err) {
      if (isFatalHookError(err)) closeHook();
      throw err;
    }
  });

  handle('tslab:export', async (event, request) => {
    const { folderId } = /** @type {{ folderId?: unknown }} */ (request ?? {});
    if (!folder || folderId !== folder.id) throw new Error('TS_BAD_REQUEST');
    const { files } = folder;
    const parent = await pick(event, { properties: ['openDirectory', 'createDirectory'] });
    if (!parent) return null;

    exportAbort?.abort();
    const controller = new AbortController();
    exportAbort = controller;
    let dir = '';

    try {
      /** @type {import('./timeseries-labels.js').TsExportItem[]} */
      const items = [];
      let skipped = 0;
      const labeledEntries = files.filter((f) => f.labeled);
      for (let i = 0; i < labeledEntries.length; i++) {
        if (controller.signal.aborted) throw new Error('CANCELLED');
        const entry = labeledEntries[i];
        try {
          const read = await readTsLabels(entry.file);
          if (read.stamp === null) continue;
          let cached = metaCache.get(entry.file);
          if (!cached) {
            const ds = await readTimeSeries(entry.file, {
              timeColumn: read.timeAxis?.column,
              signal: controller.signal,
            });
            cached = { timeAxis: ds.timeAxis, channels: ds.channelNames };
            metaCache.set(entry.file, cached);
          }
          items.push({
            rel: entry.rel,
            file: entry.file,
            timeAxis: read.timeAxis ?? cached.timeAxis,
            channels: cached.channels,
            seriesLabel: read.seriesLabel,
            regions: read.regions,
          });
        } catch (err) {
          if (controller.signal.aborted || (err instanceof Error && err.message === 'CANCELLED')) {
            throw new Error('CANCELLED');
          }
          skipped++;
        }
        sendProgress(event.sender, 'export', i + 1, Math.max(1, labeledEntries.length));
      }

      if (controller.signal.aborted) throw new Error('CANCELLED');
      dir = await createUniqueDir(path.join(parent, 'timeseries-labels'));
      const result = await exportTsLabels(items, dir, {
        signal: controller.signal,
        onProgress: (done, total) => sendProgress(event.sender, 'export', done, total),
      });
      lastOutput = dir;
      return { dir: path.basename(dir), ...result, skipped };
    } catch (err) {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
      throw err;
    } finally {
      if (exportAbort === controller) exportAbort = null;
    }
  });

  handle('tslab:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));
}
