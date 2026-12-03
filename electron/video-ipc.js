// IPC for the video editor (module `video`).
// The chosen folder, video paths, ffprobe/pts caches, proxy files, hook handle, and last export directory stay in the
// main process: the page sends only folderId, index, and validated edits, never file paths.
import { BrowserWindow, app, dialog, ipcMain, shell } from 'electron';
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { MEDIA_SCHEME, registerMediaHost, videoMime } from './media-protocol.js';
import { checkHookUrl, httpHook, stdioHook } from './prelabel.js';
import { VIDEO_EXPORT_FORMATS, exportVideoLabels } from './video-export.js';
import {
  checkVideoEdit,
  checkVideoPrediction,
  folderVocabulary,
  readVideoLabels,
  validateVideoInfo,
  writeVideoLabels,
} from './video-labels.js';
import { frameTable, listVideos, makeProxy, playableHint, videoInfo } from './video.js';

const HOOK_TIMEOUT_MS = 30 * 60_000;

const PUBLIC = [
  'VIDEO_BAD_REQUEST',
  'VIDEO_FOLDER_UNREADABLE',
  'VIDEO_NO_FILES',
  'VIDEO_UNREADABLE',
  'VIDEO_PROXY_FAILED',
  'FFMPEG_NOT_FOUND',
  'CANCELLED',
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

/** @type {{ id: number, files: Awaited<ReturnType<typeof listVideos>>['files'] } | null} */
let folder = null;
let nextId = 1;
/** @type {Map<string, Promise<import('./video.js').VideoInfo>>} */
const infoCache = new Map();
/** @type {Map<string, Awaited<ReturnType<typeof frameTable>>>} */
const tableCache = new Map();
/** @type {Map<string, string>} video file path -> generated proxy MP4 path */
const proxies = new Map();
/** @type {Record<'open' | 'proxy' | 'export', AbortController | null>} */
const jobs = { open: null, proxy: null, export: null };

/** @type {import('./prelabel.js').PrelabelHook | null} */
let hook = null;
/** @type {ReturnType<typeof validateVideoInfo> | null} */
let hookInfo = null;
let scriptPath = '';
let pythonPath = '';
let busy = false;
let lastOutput = '';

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
    throw new Error('VIDEO_BAD_REQUEST');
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
      throw new Error(PUBLIC.some((code) => name === code || name.startsWith(`${code}:`)) ? name : 'VIDEO_FAILED');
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

/** @param {Electron.WebContents} sender @param {'open' | 'proxy' | 'export'} kind @param {number} done @param {number} total */
function sendProgress(sender, kind, done, total) {
  if (!sender.isDestroyed()) sender.send('video:progress', { kind, done, total });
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

/** @param {{ file: string }} entry */
function getInfo(entry) {
  let p = infoCache.get(entry.file);
  if (!p) infoCache.set(entry.file, (p = videoInfo(entry.file)));
  p.catch(() => infoCache.delete(entry.file));
  return p;
}

/**
 * Deterministic proxy path inside userData/video-proxy keyed by sha1(path|size|mtimeMs).
 * @param {string} file
 */
async function proxyPathFor(file) {
  const st = await stat(file);
  const hash = createHash('sha1').update(`${file}|${st.size}|${st.mtimeMs}`).digest('hex');
  return path.join(app.getPath('userData'), 'video-proxy', `${hash}.mp4`);
}

/** @param {string} file */
async function existingProxy(file) {
  try {
    const p = await proxyPathFor(file);
    const st = await stat(p);
    return st.isFile() && st.size > 0 ? p : null;
  } catch {
    return null;
  }
}

/** @param {string} file @param {import('./video.js').VideoInfo} info @param {Awaited<ReturnType<typeof frameTable>>} table */
function toVideoMeta(file, info, table) {
  return {
    name: path.basename(file),
    frames: table.pts.length,
    fps: table.fps > 0 ? table.fps : info.fps,
    width: info.width,
    height: info.height,
    durationSec: info.durationSec,
    vfr: table.vfr,
  };
}

export function registerVideoHandlers() {
  app.on('will-quit', () => {
    closeHook();
    jobs.open?.abort();
    jobs.proxy?.abort();
    jobs.export?.abort();
  });

  // veri-media://video/<folderId>/<index>[?proxy=1]: streams original video or cached H.264 proxy with byte ranges.
  registerMediaHost('video', async (url) => {
    const m = /^\/(\d+)\/(\d+)$/.exec(url.pathname);
    if (!m) return null;
    const entry = fileAt({ folderId: Number(m[1]), index: Number(m[2]) });
    if (url.searchParams.get('proxy') === '1') {
      const proxyFile = proxies.get(entry.file) ?? (await existingProxy(entry.file));
      if (!proxyFile) return null;
      proxies.set(entry.file, proxyFile);
      return { file: proxyFile, mime: 'video/mp4' };
    }
    return { file: entry.file, mime: videoMime(entry.file) };
  });

  handle('video:pick-folder', async (event) => {
    const dir = await pick(event, { properties: ['openDirectory'] });
    if (!dir) return null;
    const { files, truncated } = await listVideos(dir);
    if (files.length === 0) throw new Error('VIDEO_NO_FILES');
    jobs.open?.abort();
    jobs.proxy?.abort();
    folder = { id: nextId++, files };
    infoCache.clear();
    tableCache.clear();
    proxies.clear();
    return {
      folderId: folder.id,
      name: path.basename(dir) || dir,
      files: files.map(({ rel, labeled }) => ({ rel, labeled })),
      truncated,
      vocab: await folderVocabulary(files),
    };
  });

  handle('video:open', async (event, request) => {
    const entry = fileAt(request);
    const id = /** @type {NonNullable<typeof folder>} */ (folder).id;
    const index = Number(request.index);

    jobs.open?.abort();
    const controller = new AbortController();
    jobs.open = controller;

    try {
      const info = await getInfo(entry);
      if (controller.signal.aborted) throw new DOMException('aborted', 'AbortError');

      let table = tableCache.get(entry.file);
      if (!table) {
        table = await frameTable(entry.file, {
          signal: controller.signal,
          onProgress: (done) => sendProgress(event.sender, 'open', done, info.frameCount),
        });
        tableCache.set(entry.file, table);
      }
      if (!folder || folder.id !== id) throw new Error('CANCELLED');

      const proxyFile = await existingProxy(entry.file);
      if (proxyFile) proxies.set(entry.file, proxyFile);
      else proxies.delete(entry.file);

      const labels = await readVideoLabels(entry.file, table.pts.length).catch((/** @type {Error} */ err) => ({
        error: err.message,
      }));

      const meta = toVideoMeta(entry.file, info, table);
      return {
        info: {
          ...meta,
          codec: info.codec,
          pixFmt: info.pixFmt,
          container: info.container,
          startTime: info.startTime,
          skippedPackets: table.skipped,
          playable: playableHint(info),
        },
        pts: table.pts,
        labels,
        mediaUrl: `${MEDIA_SCHEME}://video/${id}/${index}`,
        proxyUrl: proxyFile ? `${MEDIA_SCHEME}://video/${id}/${index}?proxy=1` : null,
      };
    } finally {
      if (jobs.open === controller) jobs.open = null;
    }
  });

  handle('video:save', async (_event, request) => {
    const entry = fileAt(request);
    const infoPromise = infoCache.get(entry.file);
    const table = tableCache.get(entry.file);
    if (!infoPromise || !table) throw new Error('VIDEO_BAD_REQUEST');
    const info = await infoPromise;
    const meta = toVideoMeta(entry.file, info, table);
    const edit = checkVideoEdit(request?.edit, meta);
    const result = await writeVideoLabels(entry.file, edit);
    entry.labeled = result.stamp !== null;
    return result;
  });

  handle('video:make-proxy', async (event, request) => {
    const entry = fileAt(request);
    const id = /** @type {NonNullable<typeof folder>} */ (folder).id;
    const index = Number(request.index);

    const existing = await existingProxy(entry.file);
    if (existing) {
      proxies.set(entry.file, existing);
      return { proxyUrl: `${MEDIA_SCHEME}://video/${id}/${index}?proxy=1` };
    }

    jobs.proxy?.abort();
    const controller = new AbortController();
    jobs.proxy = controller;

    try {
      const info = await getInfo(entry);
      const outFile = await proxyPathFor(entry.file);
      await makeProxy(entry.file, outFile, {
        signal: controller.signal,
        onProgress: (done) => sendProgress(event.sender, 'proxy', done, info.frameCount),
      });
      if (!folder || folder.id !== id) throw new Error('CANCELLED');
      proxies.set(entry.file, outFile);
      return { proxyUrl: `${MEDIA_SCHEME}://video/${id}/${index}?proxy=1` };
    } finally {
      if (jobs.proxy === controller) jobs.proxy = null;
    }
  });

  handle('video:cancel', () => {
    jobs.open?.abort();
    jobs.proxy?.abort();
    jobs.export?.abort();
  });

  handle('video:export', async (event, request) => {
    const { folderId, formats } = /** @type {{ folderId?: unknown, formats?: unknown }} */ (request ?? {});
    if (!folder || folderId !== folder.id) throw new Error('VIDEO_BAD_REQUEST');

    /** @type {import('./video-export.js').VideoExportFormat[] | undefined} */
    let checkedFormats;
    if (formats !== undefined) {
      if (
        !Array.isArray(formats) ||
        formats.length === 0 ||
        !formats.every((f) => typeof f === 'string' && /** @type {readonly string[]} */ (VIDEO_EXPORT_FORMATS).includes(f))
      ) {
        throw new Error('VIDEO_BAD_REQUEST');
      }
      checkedFormats = /** @type {import('./video-export.js').VideoExportFormat[]} */ ([...new Set(formats)]);
    }

    const { files } = folder;
    const parent = await pick(event, { properties: ['openDirectory', 'createDirectory'] });
    if (!parent) return null;

    jobs.export?.abort();
    const controller = new AbortController();
    jobs.export = controller;

    try {
      /** @type {import('./video-export.js').VideoExportItem[]} */
      const items = [];
      let skipped = 0;
      const labeledFiles = files.filter((f) => f.labeled);
      for (let i = 0; i < labeledFiles.length; i++) {
        if (controller.signal.aborted) throw new DOMException('aborted', 'AbortError');
        const entry = labeledFiles[i];
        try {
          const read = await readVideoLabels(entry.file);
          if (read.stamp === null) continue;
          const info = await getInfo(entry);
          let table = tableCache.get(entry.file);
          if (!table) {
            table = await frameTable(entry.file, { signal: controller.signal });
            tableCache.set(entry.file, table);
          }
          items.push({
            rel: entry.rel,
            video: toVideoMeta(entry.file, info, table),
            pts: table.pts,
            videoLabels: read.videoLabels,
            segments: read.segments,
            events: read.events,
            tracks: read.tracks,
          });
        } catch (err) {
          if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
            throw new DOMException('aborted', 'AbortError');
          }
          skipped++;
        }
        sendProgress(event.sender, 'export', i + 1, Math.max(1, labeledFiles.length));
      }

      if (controller.signal.aborted) throw new DOMException('aborted', 'AbortError');
      const result = await exportVideoLabels(items, parent, {
        formats: checkedFormats,
        signal: controller.signal,
        onProgress: (done, total) => sendProgress(event.sender, 'export', done, total),
      });
      lastOutput = result.dir;
      return { ...result, dir: path.basename(result.dir), skipped };
    } finally {
      if (jobs.export === controller) jobs.export = null;
    }
  });

  handle('video:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));

  // ---------- Model hook (reuses prelabel.js HTTP/stdio transports; path stays in main) ----------

  handle('video:hook-pick-script', async (event, filterName) => {
    const file = await pick(event, {
      properties: ['openFile'],
      filters: [{ name: String(filterName ?? 'Python'), extensions: ['py'] }],
    });
    if (file) scriptPath = file;
    return file ? path.basename(file) : null;
  });

  handle('video:hook-pick-python', async (event, filterName) => {
    const file = await pick(event, {
      properties: ['openFile'],
      filters: [{ name: String(filterName ?? 'Python'), extensions: ['exe'] }],
    });
    if (file) pythonPath = file;
    return file ? path.basename(file) : null;
  });

  handle('video:hook-connect', async (_event, options) => {
    const { transport, url } = options ?? {};
    if (busy || (transport !== 'http' && transport !== 'stdio')) throw new Error('VIDEO_BAD_REQUEST');
    if (transport === 'stdio' && !scriptPath) throw new Error('HOOK_START_FAILED');
    busy = true;
    closeHook();
    try {
      const [command, ...args] = pythonPath
        ? [pythonPath, '-u', scriptPath, '--stdio']
        : ['py', '-3.12', '-u', scriptPath, '--stdio'];
      hook =
        transport === 'http'
          ? httpHook(checkHookUrl(url), { timeoutMs: HOOK_TIMEOUT_MS, validate: validateVideoInfo })
          : stdioHook({ command, args, cwd: path.dirname(scriptPath), timeoutMs: HOOK_TIMEOUT_MS, validate: validateVideoInfo });
      hookInfo = /** @type {ReturnType<typeof validateVideoInfo>} */ (/** @type {unknown} */ (await hook.info()));
      return hookInfo;
    } catch (err) {
      closeHook();
      throw err;
    } finally {
      busy = false;
    }
  });

  handle('video:hook-disconnect', () => closeHook());

  handle('video:hook-predict', async (_event, request) => {
    const entry = fileAt(request);
    const [current, info] = [hook, hookInfo];
    if (!current || !info) throw new Error('HOOK_UNREACHABLE');
    const vInfo = await getInfo(entry);
    let table = tableCache.get(entry.file);
    if (!table) {
      table = await frameTable(entry.file);
      tableCache.set(entry.file, table);
    }
    const meta = toVideoMeta(entry.file, vInfo, table);
    try {
      const reply = await current.predict(
        /** @type {any} */ ({
          schemaVersion: 1,
          kind: 'video',
          videoId: entry.rel,
          videoPath: entry.file,
          frames: meta.frames,
          fps: meta.fps,
          width: meta.width,
          height: meta.height,
          durationSec: meta.durationSec,
          tasks: info.tasks,
        }),
      );
      return checkVideoPrediction(reply, info, {
        frameCount: meta.frames,
        width: meta.width,
        height: meta.height,
      });
    } catch (err) {
      if (isFatalHookError(err)) closeHook();
      throw err;
    }
  });
}
