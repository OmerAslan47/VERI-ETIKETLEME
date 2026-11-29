// IPC for the data-prep audio tool. The chosen file, output folder and segment plan live here; the page only
// sends plan settings and output options, which are validated before ffmpeg runs.
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { detectSilences, exportSegments, fixedSegments, probeAudio, soundSegments } from './audio.js';
import { createUniqueDir } from './frames.js';

const MEDIA_EXTENSIONS = ['wav', 'mp3', 'flac', 'ogg', 'opus', 'm4a', 'aac', 'wma', 'mp4', 'mov', 'mkv', 'webm', 'avi'];
const SAMPLE_RATES = [0, 16000, 22050, 44100, 48000]; // 0 keeps the original rate
/** @param {unknown} v @param {number} min @param {number} max */
const inRange = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

/** @type {{ file: string, info: Awaited<ReturnType<typeof probeAudio>> } | null} */
let audio = null;
/** @type {{ start: number, end: number }[] | null} */
let plan = null;
let outputParent = '';
let lastOutput = '';
/** @type {AbortController | null} */
let job = null;

export function registerAudioHandlers() {
  ipcMain.handle('audio:pick', async (event, filterName) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || job) return null;
    const picked = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: typeof filterName === 'string' ? filterName : 'Audio', extensions: MEDIA_EXTENSIONS }],
    });
    if (picked.canceled) return null;
    const file = picked.filePaths[0];
    const info = await probeAudio(file);
    if (job) return null; // an export started while the dialog was open; it keeps the file and plan it was given
    audio = { file, info };
    plan = null;
    outputParent = path.dirname(file);
    return { name: path.basename(file), ...info, outputParent };
  });

  ipcMain.handle('audio:pick-output', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || job) return null;
    const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    if (picked.canceled) return null;
    outputParent = picked.filePaths[0];
    return outputParent;
  });

  ipcMain.handle('audio:plan', async (_event, options) => {
    const { mode, lengthSec, noiseDb, minSilenceSec } = options ?? {};
    if (!audio || job) throw new Error('EXPORT_FAILED');
    const current = audio;
    const { durationSec } = current.info;
    if (mode === 'fixed' && inRange(lengthSec, 1, 600)) plan = fixedSegments(durationSec, lengthSec);
    else if (mode === 'silence' && inRange(noiseDb, -90, -10) && inRange(minSilenceSec, 0.1, 10)) {
      const silences = await detectSilences(current.file, { noiseDb, minSilenceSec, offsetSec: current.info.offsetSec });
      if (audio !== current || job) throw new Error('EXPORT_FAILED'); // another file was picked, or an export started, meanwhile
      plan = soundSegments(durationSec, silences);
    } else throw new Error('EXPORT_FAILED');
    // A loop, not Math.min(...lengths): very long plans would overflow the call stack.
    const lengths = plan.map((s) => s.end - s.start);
    return {
      count: plan.length,
      totalSec: lengths.reduce((a, b) => a + b, 0),
      shortestSec: lengths.reduce((a, b) => Math.min(a, b), lengths[0] ?? 0),
      longestSec: lengths.reduce((a, b) => Math.max(a, b), 0),
    };
  });

  ipcMain.handle('audio:export', async (event, options) => {
    const { sampleRate, mono } = options ?? {};
    if (!audio || !plan?.length || job || !SAMPLE_RATES.includes(sampleRate) || typeof mono !== 'boolean')
      throw new Error('EXPORT_FAILED');
    job = new AbortController();
    let outDir = '';
    try {
      outDir = await createUniqueDir(path.join(outputParent, `${path.parse(audio.file).name}_audio`));
      const result = await exportSegments({
        input: audio.file, outDir, segments: plan, sampleRate, mono, offsetSec: audio.info.offsetSec, signal: job.signal,
        onProgress: (done) => event.sender.isDestroyed() || event.sender.send('audio:progress', done),
      });
      if (result.written > 0) lastOutput = outDir;
      else await rmdir(outDir).catch(() => {});
      return { ...result, requested: plan.length, outDir };
    } catch (err) {
      // A failed export leaves nothing behind: the folder is new (createUniqueDir) and holds only this run's pieces,
      // which have no manifest. A stop is not a failure and keeps what was written.
      if (outDir) await rm(outDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    } finally {
      job = null;
    }
  });

  ipcMain.handle('audio:cancel', () => job?.abort());
  ipcMain.handle('audio:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));
}
