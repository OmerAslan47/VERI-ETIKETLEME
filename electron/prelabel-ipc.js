// IPC for the data-prep prelabel-hooks tool (stage 1: HTTP loopback or Python stdio model hooks).
// Files, folders and the live hook live here in the main process; the page never sends file paths.
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { listImages } from './convert.js';
import { checkHookUrl, httpHook, runPrelabel, stdioHook, validateInfo } from './prelabel.js';

const DEAD_HOOK_ERRORS = ['HOOK_UNREACHABLE', 'HOOK_START_FAILED', 'HOOK_INVALID_RESPONSE'];

const PUBLIC_ERRORS = [
  'HOOK_URL_INVALID',
  'HOOK_NOT_CONNECTED',
  'HOOK_START_FAILED',
  'HOOK_UNREACHABLE',
  'HOOK_INVALID_RESPONSE',
  'HOOK_ERROR',
  'PRELABEL_NO_IMAGES',
  'PRELABEL_FAILED',
  'CANCELLED',
];

/** @type {import('./prelabel.js').PrelabelHook | null} */
let hook = null;
/** @type {import('./prelabel.js').HookInfo | null} */
let hookInfo = null;
let scriptPath = '';
let pythonPath = '';
/** @type {{ dir: string, name: string, images: number } | null} */
let source = null;
let outputParent = '';
let lastOutput = '';
let busy = false;
/** @type {AbortController | null} */
let job = null;

function closeHook() {
  const prev = hook;
  hook = null;
  hookInfo = null;
  try {
    prev?.close();
  } catch {}
}

/** Keeps only documented error codes (with optional :detail) crossing IPC to the page. @param {unknown} err */
function toPublicError(err) {
  const msg = err instanceof Error ? err.message : String(err);
  if (PUBLIC_ERRORS.some((code) => msg === code || msg.startsWith(`${code}:`))) {
    return err instanceof Error ? err : new Error(msg);
  }
  return new Error('PRELABEL_FAILED');
}

/** Progress for the page: done of total images. @param {import('electron').WebContents} sender */
const progressTo = (sender) => (/** @type {number} */ done, /** @type {number} */ total) => {
  if (!sender.isDestroyed()) sender.send('prelabel:progress', { done, total });
};

export function registerPrelabelHandlers() {
  app.on('will-quit', closeHook);

  ipcMain.handle('prelabel:pick-script', async (event, options) => {
    const { filterName } = options ?? {};
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || busy) return null;
    busy = true;
    try {
      const picked = await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: [{ name: typeof filterName === 'string' ? filterName : 'Python', extensions: ['py'] }],
      });
      if (picked.canceled) return null;
      scriptPath = picked.filePaths[0];
      return path.basename(scriptPath);
    } finally {
      busy = false;
    }
  });

  ipcMain.handle('prelabel:pick-python', async (event, options) => {
    const { filterName } = options ?? {};
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || busy) return null;
    busy = true;
    try {
      const picked = await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: [{ name: typeof filterName === 'string' ? filterName : 'Python', extensions: ['exe'] }],
      });
      if (picked.canceled) return null;
      pythonPath = picked.filePaths[0];
      return pythonPath;
    } finally {
      busy = false;
    }
  });

  ipcMain.handle('prelabel:connect', async (_event, options) => {
    const { transport, url } = options ?? {};
    if (busy || (transport !== 'http' && transport !== 'stdio')) throw new Error('PRELABEL_FAILED');
    busy = true;
    closeHook();
    /** @type {import('./prelabel.js').PrelabelHook | null} */
    let nextHook = null;
    try {
      if (transport === 'http') {
        const origin = checkHookUrl(url);
        nextHook = httpHook(origin);
      } else {
        if (!scriptPath) throw new Error('HOOK_START_FAILED');
        const [command, ...args] = pythonPath
          ? [pythonPath, '-u', scriptPath, '--stdio']
          : ['py', '-3.12', '-u', scriptPath, '--stdio'];
        nextHook = stdioHook({ command, args, cwd: path.dirname(scriptPath) });
      }
      // Kept before it answers `info` (it may still be loading a model), so will-quit closes it too; `run` also needs
      // hookInfo, which is set only once the info is valid.
      hook = nextHook;
      const info = validateInfo(await nextHook.info());
      hookInfo = info;
      return {
        transport,
        modelId: info.modelId,
        modelVersion: info.modelVersion,
        runtime: info.runtime,
        tasks: info.tasks,
        classes: info.classes,
      };
    } catch (err) {
      try {
        nextHook?.close();
      } catch {}
      closeHook();
      throw toPublicError(err);
    } finally {
      busy = false;
    }
  });

  ipcMain.handle('prelabel:disconnect', () => {
    if (busy) return;
    closeHook();
  });

  ipcMain.handle('prelabel:pick-source', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || busy) return null;
    busy = true;
    try {
      const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
      if (picked.canceled) return null;
      const dir = picked.filePaths[0];
      const files = await listImages(dir);
      if (!files.length) throw new Error('PRELABEL_NO_IMAGES');
      const name = path.basename(dir);
      source = { dir, name, images: files.length };
      outputParent = path.dirname(dir);
      return { name, images: files.length, outputParent };
    } catch (err) {
      throw toPublicError(err);
    } finally {
      busy = false;
    }
  });

  ipcMain.handle('prelabel:pick-output', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || busy) return null;
    busy = true;
    try {
      const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
      if (picked.canceled) return null;
      outputParent = picked.filePaths[0];
      return outputParent;
    } finally {
      busy = false;
    }
  });

  ipcMain.handle('prelabel:run', async (event, options) => {
    const { threshold, resume } = options ?? {};
    if (busy) throw new Error('PRELABEL_FAILED');
    if (!hook || !hookInfo) throw new Error('HOOK_NOT_CONNECTED');
    if (!source) throw new Error('PRELABEL_NO_IMAGES');
    if (
      typeof threshold !== 'number' ||
      !Number.isFinite(threshold) ||
      threshold < 0 ||
      threshold > 1 ||
      typeof resume !== 'boolean'
    ) {
      throw new Error('PRELABEL_FAILED');
    }
    busy = true;
    job = new AbortController();
    const { signal } = job;
    try {
      const onProgress = progressTo(event.sender);
      onProgress(0, 0);
      const result = await runPrelabel({
        hook,
        info: hookInfo,
        sourceDir: source.dir,
        outputParent,
        threshold,
        resume,
        signal,
        onProgress,
      });
      if (result.outDir) lastOutput = result.outDir;
      return result;
    } catch (err) {
      const pub = toPublicError(err);
      if (DEAD_HOOK_ERRORS.some((code) => pub.message === code || pub.message.startsWith(`${code}:`))) {
        closeHook();
        throw pub;
      }
      if (signal.aborted) throw new Error('CANCELLED');
      throw pub;
    } finally {
      busy = false;
      job = null;
    }
  });

  ipcMain.handle('prelabel:cancel', () => {
    if (!job) return;
    job.abort();
  });

  ipcMain.handle('prelabel:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));
}
