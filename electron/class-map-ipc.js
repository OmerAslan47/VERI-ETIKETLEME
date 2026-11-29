// IPC for the data-prep class-map tool (stage 1: one detection dataset, COCO JSON or YOLO folder).
// Runs its own convert-worker.js instance so this tool and format-convert never share a dataset.
// Files and folders are picked in native dialogs and kept here; the page never sends file paths.
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { findCollisions, parseClassMap, previewClassMap, serializeClassMap, validateSpec } from './class-map.js';
import { convertClient } from './convert-client.js';
import { createUniqueDir } from './frames.js';

const MAX_MAP_BYTES = 1024 * 1024;

/** @type {{ from: 'coco' | 'yolo', path: string, name: string, classes: { name: string, objects: number }[] } | null} */
let source = null; // the dataset itself lives in the worker
let outputParent = '';
let lastOutput = '';
let busy = false;
/** @type {AbortController | null} */
let job = null; // the read or write that "stop" cancels
const worker = convertClient({ onLost: () => (source = null) });

/**
 * The error to report after a job failed: CANCELLED when "stop" was pressed, except SOURCE_LOST, which must still reach
 * the page so it drops the source the dead worker took with it.
 * @param {AbortSignal} signal @param {unknown} err
 */
const stopped = (signal, err) => (signal.aborted && !String(err).includes('SOURCE_LOST') ? new Error('CANCELLED') : err);

/** Progress for the page: done of total images; total 0 means started, count not known yet. @param {import('electron').WebContents} sender */
const progressTo = (sender) => (/** @type {number} */ done, /** @type {number} */ total) => {
  if (!sender.isDestroyed()) sender.send('classmap:progress', { done, total });
};

export function registerClassMapHandlers() {
  ipcMain.handle('classmap:pick', async (event, options) => {
    const { from, filterName } = options ?? {};
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || busy) return null;
    if (from !== 'coco' && from !== 'yolo') throw new Error('CONVERT_FAILED');
    busy = true;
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
      onProgress(0, 0);
      const summary = await worker.ask({ type: 'read', from, file }, onProgress);
      if (signal.aborted) {
        worker.tell({ type: 'drop' });
        throw new Error('CANCELLED');
      }
      worker.tell({ type: 'keep' });
      const name = path.basename(file);
      source = { from, path: file, name, classes: summary.classes };
      outputParent = path.dirname(file);
      const collisions = findCollisions(summary.classes.map((/** @type {{ name: string }} */ c) => c.name));
      return { name, from, ...summary, collisions, outputParent };
    } catch (err) {
      throw stopped(signal, err);
    } finally {
      busy = false;
      job = null;
    }
  });

  ipcMain.handle('classmap:pick-output', async (event) => {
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

  ipcMain.handle('classmap:preview', (_event, options) => {
    if (!source) throw new Error('SOURCE_LOST');
    const { spec } = options ?? {};
    return previewClassMap(source.classes, validateSpec(spec));
  });

  ipcMain.handle('classmap:load-map', async (event, options) => {
    const { filterName } = options ?? {};
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || busy) return null;
    busy = true;
    try {
      const picked = await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: [{ name: typeof filterName === 'string' ? filterName : 'JSON', extensions: ['json'] }],
      });
      if (picked.canceled) return null;
      const file = picked.filePaths[0];
      const info = await stat(file).catch(() => null);
      if (!info || info.size > MAX_MAP_BYTES) throw new Error('MAP_INVALID');
      const buf = await readFile(file).catch(() => null);
      if (!buf || buf.byteLength > MAX_MAP_BYTES) throw new Error('MAP_INVALID');
      return parseClassMap(buf.toString('utf8'));
    } finally {
      busy = false;
    }
  });

  ipcMain.handle('classmap:save-map', async (event, options) => {
    const { spec, filterName } = options ?? {};
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || busy) return null;
    const text = serializeClassMap(spec);
    busy = true;
    try {
      const saved = await dialog.showSaveDialog(win, {
        defaultPath: outputParent ? path.join(outputParent, 'class-map.json') : 'class-map.json',
        filters: [{ name: typeof filterName === 'string' ? filterName : 'JSON', extensions: ['json'] }],
      });
      if (saved.canceled || !saved.filePath) return null;
      await writeFile(saved.filePath, text, 'utf8').catch(() => {
        throw new Error('CONVERT_FAILED');
      });
      return path.basename(saved.filePath);
    } finally {
      busy = false;
    }
  });

  ipcMain.handle('classmap:run', async (event, options) => {
    const { target, polygons, spec } = options ?? {};
    if (busy || (target !== 'yolo' && target !== 'coco') || typeof polygons !== 'boolean') throw new Error('CONVERT_FAILED');
    if (!source) throw new Error('SOURCE_LOST');
    const validSpec = validateSpec(spec);
    const mapJson = serializeClassMap(validSpec);
    busy = true;
    job = new AbortController();
    const { signal } = job;
    let outDir = '';
    try {
      const baseName = source.from === 'yolo' ? path.basename(source.path) : path.parse(source.path).name;
      outDir = await createUniqueDir(path.join(outputParent, `${baseName}_mapped_${target}`));
      if (signal.aborted) throw new Error('CANCELLED');
      const onProgress = progressTo(event.sender);
      onProgress(0, 0);
      const result = await worker.ask({ type: 'write', target, outDir, polygons, classMap: validSpec }, onProgress);
      if (signal.aborted) throw new Error('CANCELLED');
      await writeFile(path.join(outDir, 'class-map.json'), mapJson, 'utf8');
      if (signal.aborted) throw new Error('CANCELLED');
      lastOutput = outDir;
      return { ...result, outDir };
    } catch (err) {
      if (outDir) await rm(outDir, { recursive: true, force: true }).catch(() => {});
      throw stopped(signal, err);
    } finally {
      busy = false;
      job = null;
    }
  });

  ipcMain.handle('classmap:cancel', () => {
    if (!job) return;
    job.abort();
    worker.tell({ type: 'cancel' });
  });
  ipcMain.handle('classmap:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));
}
