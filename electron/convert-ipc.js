// IPC for the data-prep format tool. The source (a COCO JSON file or a YOLO folder) and the output folder are picked
// in native dialogs and kept here; the page only chooses the direction and whether polygons are converted, and can
// stop a long read or write (progress goes back on 'convert:progress').
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { readCoco, readYolo, writeCoco, writeYolo } from './convert.js';
import { createUniqueDir } from './frames.js';

/** @type {{ from: 'coco' | 'yolo', path: string, dataset: Awaited<ReturnType<typeof readCoco>> } | null} */
let source = null;
let outputParent = '';
let lastOutput = '';
let busy = false;
/** @type {AbortController | null} */
let job = null; // the read or write that "stop" cancels

/** Progress for the page: done of total images; total 0 means started, count not known yet. @param {import('electron').WebContents} sender */
const progressTo = (sender) => (/** @type {number} */ done, /** @type {number} */ total) => {
  if (!sender.isDestroyed()) sender.send('convert:progress', { done, total });
};

/** @param {Awaited<ReturnType<typeof readCoco>>} dataset */
const summary = (dataset) => ({
  images: dataset.images.length,
  objects: dataset.images.reduce((n, im) => n + im.objects.length, 0),
  polygons: dataset.images.reduce((n, im) => n + im.objects.filter((o) => o.polygon).length, 0),
  categories: dataset.categories.length,
  warnings: dataset.warnings,
});

export function registerConvertHandlers() {
  ipcMain.handle('convert:pick', async (event, options) => {
    const { from, filterName } = options ?? {};
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || busy) return null;
    if (from !== 'coco' && from !== 'yolo') throw new Error('CONVERT_FAILED');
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
      const dataset = from === 'coco' ? await readCoco(file) : await readYolo(file, { onProgress, signal });
      if (signal.aborted) throw new Error('CANCELLED');
      source = { from, path: file, dataset };
      outputParent = path.dirname(file);
      return { name: path.basename(file), ...summary(dataset), outputParent };
    } catch (err) {
      throw signal.aborted ? new Error('CANCELLED') : err; // after "stop", whatever failed is reported as the stop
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
    const { polygons } = options ?? {};
    if (!source || busy || typeof polygons !== 'boolean') throw new Error('CONVERT_FAILED');
    busy = true;
    job = new AbortController();
    const { signal } = job;
    const target = source.from === 'coco' ? 'yolo' : 'coco';
    let outDir = '';
    try {
      outDir = await createUniqueDir(path.join(outputParent, `${path.parse(source.path).name}_${target}`));
      if (signal.aborted) throw new Error('CANCELLED');
      const onProgress = progressTo(event.sender);
      onProgress(0, 0);
      const result =
        target === 'yolo' ? await writeYolo(source.dataset, outDir, { polygons, onProgress, signal }) : await writeCoco(source.dataset, outDir, { polygons });
      if (signal.aborted) throw new Error('CANCELLED'); // stopped at the very end: nothing is kept either
      lastOutput = outDir;
      return { ...result, outDir };
    } catch (err) {
      // The folder was created by this call, so a failed run removes it with whatever it holds.
      if (outDir) await rm(outDir, { recursive: true, force: true }).catch(() => {}); // the original error is the one to report
      throw err;
    } finally {
      busy = false;
      job = null;
    }
  });

  ipcMain.handle('convert:cancel', () => job?.abort());
  ipcMain.handle('convert:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));
}
