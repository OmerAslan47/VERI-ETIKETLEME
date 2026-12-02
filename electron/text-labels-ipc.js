// IPC for the text NER & relation editor (module `text-multimodal`, slot `nlp`).
// The chosen folder, file paths, hook handle and last export directory stay in the main process:
// the page sends only folderId, file index and validated edits/options.
import { BrowserWindow, app, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { createUniqueDir } from './frames.js';
import { checkHookUrl, httpHook, stdioHook } from './prelabel.js';
import {
  EXPORT_FORMATS,
  checkTextEdit,
  checkTextPrediction,
  exportTextLabels,
  folderVocabulary,
  listTextDocs,
  readTextDocument,
  readTextLabels,
  validateTextInfo,
  writeTextLabels,
} from './text-labels.js';

const HOOK_TIMEOUT_MS = 120_000;
const MAX_LABEL_LIST = 10_000;
const MAX_LABEL_LEN = 256;

const PUBLIC = [
  'TEXT_BAD_REQUEST',
  'TEXT_FOLDER_UNREADABLE',
  'TEXT_NO_FILES',
  'TEXT_UNREADABLE',
  'TEXT_TOO_LARGE',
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

/** @type {{ id: number, files: Awaited<ReturnType<typeof listTextDocs>>['files'] } | null} */
let folder = null;
let nextId = 1;
/** @type {import('./prelabel.js').PrelabelHook | null} */
let hook = null;
/** @type {ReturnType<typeof validateTextInfo> | null} */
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
    throw new Error('TEXT_BAD_REQUEST');
  }
  return folder.files[Number(index)];
}

/** @param {unknown} value */
function checkLabelList(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_LABEL_LIST) throw new Error('TEXT_BAD_REQUEST');
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string') throw new Error('TEXT_BAD_REQUEST');
    const clean = item.trim();
    if (!clean || clean.length > MAX_LABEL_LEN) throw new Error('TEXT_BAD_REQUEST');
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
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
      const name = err instanceof Error ? err.message : '';
      throw new Error(PUBLIC.some((code) => name === code || name.startsWith(`${code}:`)) ? name : 'TEXT_FAILED');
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

export function registerTextLabelHandlers() {
  app.on('will-quit', closeHook);

  handle('textlab:pick-folder', async (event) => {
    const dir = await pick(event, { properties: ['openDirectory'] });
    if (!dir) return null;
    const { files, truncated } = await listTextDocs(dir);
    if (files.length === 0) throw new Error('TEXT_NO_FILES');
    folder = { id: nextId++, files };
    return {
      folderId: folder.id,
      name: path.basename(dir) || dir,
      files: files.map(({ rel, labeled }) => ({ rel, labeled })),
      truncated,
      vocab: await folderVocabulary(files),
    };
  });

  handle('textlab:open', async (_event, request) => {
    const entry = fileAt(request);
    const doc = await readTextDocument(entry.file);
    const labels = await readTextLabels(entry.file, doc).catch((/** @type {Error} */ err) => ({ error: err.message }));
    return { text: doc.text, charLength: doc.charLength, labels };
  });

  handle('textlab:save', async (_event, request) => {
    const entry = fileAt(request);
    const doc = await readTextDocument(entry.file);
    const edit = checkTextEdit(request?.edit, doc);
    const result = await writeTextLabels(entry.file, edit, doc);
    entry.labeled = result.stamp !== null;
    return result;
  });

  handle('textlab:pick-script', async (event, filterName) => {
    const file = await pick(event, {
      properties: ['openFile'],
      filters: [{ name: String(filterName ?? 'Python'), extensions: ['py'] }],
    });
    if (file) scriptPath = file;
    return file ? path.basename(file) : null;
  });

  handle('textlab:pick-python', async (event, filterName) => {
    const file = await pick(event, {
      properties: ['openFile'],
      filters: [{ name: String(filterName ?? 'Python'), extensions: ['exe'] }],
    });
    if (file) pythonPath = file;
    return file ? path.basename(file) : null;
  });

  handle('textlab:connect', async (_event, options) => {
    const { transport, url } = options ?? {};
    if (busy || (transport !== 'http' && transport !== 'stdio')) throw new Error('TEXT_BAD_REQUEST');
    if (transport === 'stdio' && !scriptPath) throw new Error('HOOK_START_FAILED');
    busy = true;
    closeHook();
    try {
      const [command, ...args] = pythonPath
        ? [pythonPath, '-u', scriptPath, '--stdio']
        : ['py', '-3.12', '-u', scriptPath, '--stdio'];
      hook =
        transport === 'http'
          ? httpHook(checkHookUrl(url), { timeoutMs: HOOK_TIMEOUT_MS, validate: validateTextInfo })
          : stdioHook({ command, args, cwd: path.dirname(scriptPath), timeoutMs: HOOK_TIMEOUT_MS, validate: validateTextInfo });
      hookInfo = /** @type {ReturnType<typeof validateTextInfo>} */ (/** @type {unknown} */ (await hook.info()));
      return hookInfo;
    } catch (err) {
      closeHook();
      throw err;
    } finally {
      busy = false;
    }
  });

  handle('textlab:disconnect', () => closeHook());

  handle('textlab:predict', async (_event, request) => {
    const entry = fileAt(request);
    const [current, info] = [hook, hookInfo];
    if (!current || !info) throw new Error('HOOK_UNREACHABLE');
    const labels = checkLabelList(request?.labels) ?? [];
    const relationLabels = checkLabelList(request?.relationLabels) ?? [];
    const doc = await readTextDocument(entry.file);
    try {
      const reply = await current.predict(
        /** @type {any} */ ({
          schemaVersion: 1,
          kind: 'text',
          docId: entry.rel,
          text: doc.text,
          tasks: info.tasks,
          labels,
          relationLabels,
        }),
      );
      return checkTextPrediction(reply, info, doc);
    } catch (err) {
      // Tear down the transport on protocol/connection failures so the backend never keeps a dead/desynced handle.
      if (isFatalHookError(err)) closeHook();
      throw err;
    }
  });

  handle('textlab:export', async (event, request) => {
    const { folderId, formats } = /** @type {{ folderId?: unknown, formats?: unknown }} */ (request ?? {});
    if (!folder || folderId !== folder.id) throw new Error('TEXT_BAD_REQUEST');
    const chosen =
      formats === undefined
        ? EXPORT_FORMATS
        : Array.isArray(formats) && formats.length > 0 && formats.every((f) => typeof f === 'string' && EXPORT_FORMATS.includes(f))
          ? [...new Set(formats)]
          : null;
    if (!chosen) throw new Error('TEXT_BAD_REQUEST');

    const { files } = folder;
    const parent = await pick(event, { properties: ['openDirectory', 'createDirectory'] });
    if (!parent) return null;

    /** @type {import('./text-labels.js').ExportDoc[]} */
    const items = [];
    let skipped = 0;
    for (const entry of files.filter((f) => f.labeled)) {
      try {
        const doc = await readTextDocument(entry.file);
        const read = await readTextLabels(entry.file, doc);
        if (read.stamp === null) continue;
        items.push({ rel: entry.rel, text: doc.text, spans: read.spans, relations: read.relations });
      } catch {
        skipped++;
      }
    }

    const dir = await createUniqueDir(path.join(parent, 'text-labels'));
    const result = await exportTextLabels(items, dir, chosen);
    lastOutput = dir;
    return { dir: path.basename(dir), ...result, skipped };
  });

  handle('textlab:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));
}
