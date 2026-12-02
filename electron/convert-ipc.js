// IPC for the data-prep format tool. The source (a COCO JSON file, YOLO folder or LabelMe folder) and the output folder
// are picked in native dialogs and kept here; the page only chooses source/target format and whether polygons are
// converted, and can stop a long read or write (progress goes back on 'convert:progress'). Reading and writing run in a
// worker thread (convert-worker.js, driven through convert-client.js) that also keeps the dataset, so even a large COCO
// file never holds this process or the window.
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { convertClient } from './convert-client.js';
import { createUniqueDir } from './frames.js';

/** @type {{ from: 'coco' | 'yolo' | 'labelme', path: string } | null} */
let source = null; // the dataset itself lives in the worker
let outputParent = '';
let lastOutput = '';
let busy = false;
/** @type {AbortController | null} */
let job = null; // the read or write that "stop" cancels
// If the worker fails, its dataset is gone: the source goes too, and the job in progress fails with SOURCE_LOST,
// which makes the page drop the source it shows.
const worker = convertClient({ onLost: () => (source = null) });

/**
 * The error to report after a job failed: CANCELLED when "stop" was pressed, except SOURCE_LOST, which must still reach
 * the page so it drops the source the dead worker took with it.
 * @param {AbortSignal} signal @param {unknown} err
 */
const stopped = (signal, err) => (signal.aborted && !String(err).includes('SOURCE_LOST') ? new Error('CANCELLED') : err);

/** Progress for the page: done of total images; total 0 means started, count not known yet. @param {import('electron').WebContents} sender */
const progressTo = (sender) => (/** @type {number} */ done, /** @type {number} */ total) => {
  if (!sender.isDestroyed()) sender.send('convert:progress', { done, total });
};

export function registerConvertHandlers() {
  ipcMain.handle('convert:pick', async (event, options) => {
    const { from, filterName } = options ?? {};
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || busy) return null;
    if (from !== 'coco' && from !== 'yolo' && from !== 'labelme') throw new Error('CONVERT_FAILED');
    busy = true; // already while the dialog is open, so a second pick, an output change or a run cannot start
    job = new AbortController();
    const { signal } = job;
    try {
      const picked = await dialog.showOpenDialog(
        win,
        from === 'coco'
          ? { properties: ['openFile'], filters: [{ name: typeof filterName === 'string' ? filterName : 'COCO JSON', extensions: ['json'] }] }
          : { properties: ['openDirectory'] },
      );
      if (picked.canceled) return null;
      if (signal.aborted) throw new Error('CANCELLED');
      const file = picked.filePaths[0];
      const onProgress = progressTo(event.sender);
      onProgress(0, 0); // a COCO file gives no count: it is parsed in one go
      const summary = await worker.ask({ type: 'read', from, file }, onProgress);
      // The worker holds the finished read until told what to do; a stop seen here (also one pressed during
      // JSON.parse, which the worker cannot notice) drops it and the earlier source stays.
      if (signal.aborted) {
        worker.tell({ type: 'drop' });
        throw new Error('CANCELLED');
      }
      worker.tell({ type: 'keep' });
      source = { from, path: file };
      outputParent = path.dirname(file);
      return { name: path.basename(file), ...summary, outputParent };
    } catch (err) {
      throw stopped(signal, err); // after "stop", whatever failed is reported as the stop, unless the worker died
    } finally {
      busy = false;
      job = null;
    }
  });

  ipcMain.handle('convert:pick-output', async (event) => {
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

  ipcMain.handle('convert:run', async (event, options) => {
    const { polygons, target } = options ?? {};
    if (busy || typeof polygons !== 'boolean') throw new Error('CONVERT_FAILED');
    if (!source) throw new Error('SOURCE_LOST'); // never picked, or the worker died and took the dataset
    const allowed =
      source.from === 'coco'
        ? target === 'yolo'
        : source.from === 'yolo'
          ? target === 'coco'
          : target === 'yolo' || target === 'yolo-obb' || target === 'coco';
    if (!allowed) throw new Error('CONVERT_FAILED');
    busy = true;
    job = new AbortController();
    const { signal } = job;
    let outDir = '';
    try {
      const baseName = source.from === 'coco' ? path.parse(source.path).name : path.basename(source.path);
      outDir = await createUniqueDir(path.join(outputParent, `${baseName}_${target}`));
      if (signal.aborted) throw new Error('CANCELLED');
      const onProgress = progressTo(event.sender);
      onProgress(0, 0);
      const result = await worker.ask({ type: 'write', target, outDir, polygons }, onProgress);
      if (signal.aborted) throw new Error('CANCELLED'); // stopped at the very end: nothing is kept either
      lastOutput = outDir;
      return { ...result, outDir };
    } catch (err) {
      // The folder was created by this call, so a failed or stopped run removes it with whatever it holds.
      if (outDir) await rm(outDir, { recursive: true, force: true }).catch(() => {}); // the original error is the one to report
      throw stopped(signal, err);
    } finally {
      busy = false;
      job = null;
    }
  });

  ipcMain.handle('convert:cancel', () => {
    if (!job) return;
    job.abort();
    worker.tell({ type: 'cancel' });
  });
  ipcMain.handle('convert:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));
}
