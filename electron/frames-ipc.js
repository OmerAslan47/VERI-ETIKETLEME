// IPC for the data-prep frame tool. The chosen video and output folder live here; the page only sends
// a frame count and an image format, which are validated before ffmpeg runs.
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { createUniqueDir, extractFrames, probeVideo } from './frames.js';

const VIDEO_EXTENSIONS = ['mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v', 'wmv', 'flv', 'mpg', 'mpeg', 'ts'];

/** @type {{ file: string, info: Awaited<ReturnType<typeof probeVideo>> } | null} */
let video = null;
let outputParent = '';
let lastOutput = '';
/** @type {AbortController | null} */
let job = null;

export function registerFrameHandlers() {
  ipcMain.handle('frames:pick-video', async (event, filterName) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || job) return null;
    const picked = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: typeof filterName === 'string' ? filterName : 'Video', extensions: VIDEO_EXTENSIONS }],
    });
    if (picked.canceled) return null;
    const file = picked.filePaths[0];
    const info = await probeVideo(file);
    video = { file, info };
    outputParent = path.dirname(file);
    return { name: path.basename(file), ...info, outputParent };
  });

  ipcMain.handle('frames:pick-output', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || job) return null;
    const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    if (picked.canceled) return null;
    outputParent = picked.filePaths[0];
    return outputParent;
  });

  ipcMain.handle('frames:extract', async (event, options) => {
    const total = video?.info.frameCount ?? 0;
    const { count, format } = options ?? {};
    if (!video || job || !Number.isInteger(count) || count < 1 || count > total || !['jpg', 'png'].includes(format))
      throw new Error('EXTRACTION_FAILED');
    job = new AbortController();
    let outDir = '';
    try {
      outDir = await createUniqueDir(path.join(outputParent, `${path.parse(video.file).name}_frames`));
      const result = await extractFrames({
        input: video.file, outDir, count, total, format, signal: job.signal,
        onProgress: (written) => event.sender.isDestroyed() || event.sender.send('frames:progress', written),
      });
      if (result.written > 0) lastOutput = outDir;
      else await rmdir(outDir).catch(() => {});
      return { ...result, outDir, requested: count };
    } catch (err) {
      // A failed extraction leaves nothing behind: the folder is new (createUniqueDir) and holds only this run's frames.
      // A stop is not a failure (extractFrames returns) and keeps what was written.
      if (outDir) await rm(outDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    } finally {
      job = null;
    }
  });

  ipcMain.handle('frames:cancel', () => job?.abort());
  ipcMain.handle('frames:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));
}
