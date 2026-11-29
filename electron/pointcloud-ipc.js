// IPC for the data-prep point cloud tool (format-3d). The source (one file or a folder of frames) and the output
// folder are picked in native dialogs and kept here; the page only chooses the target format and the column count of
// .bin files, and can stop a run (progress in bytes read goes back on 'pointcloud:progress'). The frames are
// converted one by one in a worker thread (pointcloud-worker.js, driven through convert-client.js), so a large cloud
// never holds this process or the window. The worker keeps nothing between runs: if it dies, only that run fails.
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { convertClient } from './convert-client.js';
import { createUniqueDir } from './frames.js';
import { POINT_EXTENSIONS, TARGETS, listPointClouds, outputBase } from './pointcloud.js';

/** @type {{ name: string, files: string[] } | null} */
let source = null;
let outputParent = '';
let lastOutput = '';
let busy = false;
/** @type {AbortController | null} */
let job = null; // the run that "stop" cancels
const worker = convertClient({ url: new URL('./pointcloud-worker.js', import.meta.url) });

/** @param {string} file */
const extension = (file) => path.extname(file).toLowerCase();

/** Progress for the page: done of total bytes read; total 0 means started. @param {import('electron').WebContents} sender */
const progressTo = (sender) => (/** @type {number} */ done, /** @type {number} */ total) => {
  if (!sender.isDestroyed()) sender.send('pointcloud:progress', { done, total });
};

export function registerPointCloudHandlers() {
  ipcMain.handle('pointcloud:pick', async (event, options) => {
    const { folder, filterName } = options ?? {};
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || busy) return null;
    if (typeof folder !== 'boolean') throw new Error('PC_FAILED');
    busy = true; // already while the dialog is open, so an output change or a run cannot start
    try {
      const picked = await dialog.showOpenDialog(
        win,
        folder
          ? { properties: ['openDirectory'] }
          : {
              properties: ['openFile'],
              filters: [{ name: typeof filterName === 'string' ? filterName : 'Point clouds', extensions: POINT_EXTENSIONS.map((e) => e.slice(1)) }],
            },
      );
      if (picked.canceled) return null;
      const chosen = picked.filePaths[0];
      const files = folder ? await listPointClouds(chosen) : POINT_EXTENSIONS.includes(extension(chosen)) ? [chosen] : [];
      if (!files.length) throw new Error('PC_NO_FILES'); // the source picked before stays
      source = { name: folder ? path.basename(chosen) : outputBase(chosen), files };
      outputParent = path.dirname(chosen);
      const formats = Object.fromEntries(POINT_EXTENSIONS.map((e) => [e.slice(1), files.filter((f) => extension(f) === e).length]));
      // nuScenes names its 5-column frames *.pcd.bin; other .bin files are taken as 4 columns (KITTI, MMDetection3D).
      // The page shows this choice and can change it.
      const bins = files.filter((f) => extension(f) === '.bin');
      const binColumns = bins.length > 0 && bins.every((f) => /\.pcd\.bin$/i.test(f)) ? 5 : 4;
      return { name: path.basename(chosen), frames: files.length, formats, binColumns, outputParent };
    } finally {
      busy = false;
    }
  });

  ipcMain.handle('pointcloud:pick-output', async (event) => {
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

  ipcMain.handle('pointcloud:run', async (event, options) => {
    const { target, binColumns } = options ?? {};
    if (busy || !source || !TARGETS.includes(target) || (binColumns !== 4 && binColumns !== 5)) throw new Error('PC_FAILED');
    busy = true;
    job = new AbortController();
    const { signal } = job;
    let outDir = '';
    try {
      outDir = await createUniqueDir(path.join(outputParent, `${source.name}_${target}`));
      if (signal.aborted) throw new Error('CANCELLED');
      const onProgress = progressTo(event.sender);
      onProgress(0, 0);
      const result = await worker.ask({ type: 'run', files: source.files, outDir, target, binColumns }, onProgress);
      if (signal.aborted) throw new Error('CANCELLED'); // stopped at the very end: nothing is kept either
      lastOutput = outDir;
      return { ...result, outDir };
    } catch (err) {
      // The folder was created by this call, so a failed or stopped run removes it with whatever it holds.
      if (outDir) await rm(outDir, { recursive: true, force: true }).catch(() => {}); // the original error is the one to report
      throw signal.aborted ? new Error('CANCELLED') : err;
    } finally {
      busy = false;
      job = null;
    }
  });

  ipcMain.handle('pointcloud:cancel', () => {
    if (!job) return;
    job.abort();
    worker.tell({ type: 'cancel' });
  });
  ipcMain.handle('pointcloud:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));
}
