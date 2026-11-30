// IPC for the audio editor (module `audio`). The chosen folder and its file paths stay here: the page sends a folder id
// and a file index, and its regions, which are checked (audio-labels.js checkAudioEdit) before anything is written.
// Playback streams the file through the veri-media: scheme with byte ranges, so it is never loaded whole into the page.
import { BrowserWindow, app, dialog, ipcMain, protocol, shell } from 'electron';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  AUDIO_MIME, byteRange, checkAudioEdit, checkAudioPrediction, exportAudioLabels, folderVocabulary, listAudio,
  readAudioLabels, validateAudioInfo, writeAudioLabels,
} from './audio-labels.js';
import { audioPeaks, detectSilences, probeAudio, soundSegments, spectrogramPng } from './audio.js';
import { createUniqueDir } from './frames.js';
import { checkHookUrl, httpHook, stdioHook } from './prelabel.js';

const MEDIA_SCHEME = 'veri-media';
const MAX_PEAKS = 4_000_000; // buckets per file (~16 MB): 1 ms each up to about an hour, coarser beyond
const MAX_SPECTRUM_SEC = 600;
const HOOK_TIMEOUT_MS = 30 * 60_000; // a model can need minutes for an hour of audio
// Error codes the page knows (src/modules/audio/store.ts); anything else is reported as AUDIO_FAILED, so a message
// with a file path never reaches the page.
const PUBLIC = [
  'AUDIO_BAD_REQUEST', 'AUDIO_FOLDER_UNREADABLE', 'AUDIO_NO_FILES', 'AUDIO_UNREADABLE', 'FFMPEG_NOT_FOUND', 'LABEL_INVALID',
  'LABEL_UNREADABLE', 'LABEL_CONFLICT', 'LABEL_SAVE_FAILED', 'HOOK_UNREACHABLE', 'HOOK_INVALID_RESPONSE', 'HOOK_ERROR',
  'HOOK_START_FAILED', 'HOOK_URL_INVALID', 'AbortError',
];

/** @type {{ id: number, files: Awaited<ReturnType<typeof listAudio>>['files'] } | null} */
let folder = null;
let nextId = 1;
/** @type {Map<string, ReturnType<typeof probeAudio>>} probe of each file of the open folder */
const probes = new Map();
/** @type {Record<'peaks' | 'spectrum', AbortController | null>} the running ffmpeg job of each kind; a new one stops it */
const jobs = { peaks: null, spectrum: null };
/** @type {import('./prelabel.js').PrelabelHook | null} */
let hook = null;
/** @type {ReturnType<typeof validateAudioInfo> | null} */
let hookInfo = null;
let scriptPath = '';
let pythonPath = '';
let busy = false; // a native dialog or a hook start is open
let lastOutput = '';

/** @param {unknown} request */
function fileAt(request) {
  const { folderId, index } = /** @type {{ folderId?: unknown, index?: unknown }} */ (request ?? {});
  // A request for a folder that is no longer open is refused, so it cannot reach another folder's file.
  if (!folder || folderId !== folder.id || !Number.isInteger(index) || Number(index) < 0 || Number(index) >= folder.files.length)
    throw new Error('AUDIO_BAD_REQUEST');
  return folder.files[Number(index)];
}

/** Probed once per file; a failed probe is retried next time. @param {{ file: string }} entry */
function probe(entry) {
  let p = probes.get(entry.file);
  if (!p) probes.set(entry.file, (p = probeAudio(entry.file)));
  p.catch(() => probes.delete(entry.file));
  return p;
}

/**
 * ipcMain.handle whose errors reach the page only as documented codes (with an optional :detail).
 * @param {string} channel
 * @param {(event: Electron.IpcMainInvokeEvent, request: any) => Promise<unknown> | unknown} fn
 */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, request) => {
    try {
      return await fn(event, request);
    } catch (err) {
      const name = err instanceof Error ? (err.name === 'AbortError' ? 'AbortError' : err.message) : '';
      throw new Error(PUBLIC.some((code) => name === code || name.startsWith(`${code}:`)) ? name : 'AUDIO_FAILED');
    }
  });
}

/** Runs a native dialog for the page's window; null when the window is gone, a dialog is open or it was cancelled.
 * @param {Electron.IpcMainInvokeEvent} event @param {Electron.OpenDialogOptions} options */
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

/** One ffmpeg job of a kind at a time: a new request stops the previous one (the page has moved on).
 * @template T @param {'peaks' | 'spectrum'} kind @param {(signal: AbortSignal) => Promise<T>} run */
async function single(kind, run) {
  jobs[kind]?.abort();
  const job = (jobs[kind] = new AbortController());
  try {
    return await run(job.signal);
  } finally {
    if (jobs[kind] === job) jobs[kind] = null;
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

/** Must run before the app is ready: lets <audio> stream from veri-media: with seeking. */
export function registerMediaScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }]);
}

export function registerAudioLabelHandlers() {
  app.on('will-quit', closeHook);

  // veri-media://audio/<folder id>/<file index>: the file's bytes, a Range request answered with 206.
  protocol.handle(MEDIA_SCHEME, async (request) => {
    const url = new URL(request.url);
    const [, id, index] = url.pathname.split('/');
    /** @type {{ file: string }} */
    let entry;
    let size;
    try {
      if (url.host !== 'audio') throw new Error('AUDIO_BAD_REQUEST');
      entry = fileAt({ folderId: Number(id), index: Number(index) });
      size = (await stat(entry.file)).size;
    } catch {
      return new Response(null, { status: 404 });
    }
    const range = byteRange(request.headers.get('range'), size);
    if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    const { start, end } = range ?? { start: 0, end: size - 1 };
    const headers = {
      'Content-Type': AUDIO_MIME[path.extname(entry.file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': String(Math.max(0, end - start + 1)),
      'Accept-Ranges': 'bytes',
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    };
    const body = size > 0 ? /** @type {ReadableStream} */ (Readable.toWeb(createReadStream(entry.file, { start, end }))) : null;
    return new Response(body, { status: range ? 206 : 200, headers });
  });

  handle('audiolab:pick-folder', async (event) => {
    const dir = await pick(event, { properties: ['openDirectory'] });
    if (!dir) return null;
    const { files, truncated } = await listAudio(dir);
    if (files.length === 0) throw new Error('AUDIO_NO_FILES');
    folder = { id: nextId++, files };
    probes.clear();
    return {
      id: folder.id,
      name: path.basename(dir) || dir,
      files: files.map(({ rel, labeled }) => ({ name: rel, labeled })),
      truncated,
      vocab: await folderVocabulary(files),
    };
  });

  // The sound's facts and its labels. A label file that cannot be read does not stop the sound from opening; the
  // page shows it read-only, and a save would be refused anyway (writeAudioLabels reads the file again).
  handle('audiolab:open', async (_event, request) => {
    const entry = fileAt(request);
    const id = /** @type {NonNullable<typeof folder>} */ (folder).id;
    const media = await probe(entry);
    // Read against the probed length, as a save checks against it (a region past the end is kept, not edited).
    const labels = await readAudioLabels(entry.file, media.durationSec).catch((/** @type {Error} */ err) => ({ error: err.message }));
    const { durationSec, sampleRate, channels, codec } = media;
    return { media: { durationSec, sampleRate, channels, codec }, labels, url: `${MEDIA_SCHEME}://audio/${id}/${request.index}` };
  });

  handle('audiolab:peaks', async (_event, request) => {
    const entry = fileAt(request);
    const { durationSec, sampleRate, offsetSec } = await probe(entry);
    const rate = Math.min(1000, Math.max(1, Math.floor(MAX_PEAKS / durationSec)));
    return single('peaks', (signal) => audioPeaks(entry.file, { rate, sampleRate, durationSec, offsetSec, signal }));
  });

  handle('audiolab:spectrogram', async (_event, request) => {
    const entry = fileAt(request);
    const { start, end, width, height, maxHz } = request;
    const { durationSec, offsetSec } = await probe(entry);
    const int = (/** @type {unknown} */ v, /** @type {number} */ lo, /** @type {number} */ hi) => Number.isInteger(v) && Number(v) >= lo && Number(v) <= hi;
    if (!(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start && end <= durationSec + 0.5 && end - start <= MAX_SPECTRUM_SEC))
      throw new Error('AUDIO_BAD_REQUEST');
    if (!int(width, 16, 8192) || !int(height, 16, 1024) || !int(maxHz, 0, 192_000)) throw new Error('AUDIO_BAD_REQUEST');
    return single('spectrum', (signal) => spectrogramPng(entry.file, { start, end, width, height, maxHz, offsetSec, signal }));
  });

  handle('audiolab:save', async (_event, request) => {
    const entry = fileAt(request);
    const { durationSec } = await probe(entry);
    // The duration is the probed one, not the page's, so regions are cut to the real end of the sound.
    const edit = checkAudioEdit({ ...request.edit, duration: durationSec });
    const result = await writeAudioLabels(entry.file, edit);
    entry.labeled = result.stamp !== null;
    return result;
  });

  // Sound between silences (ffmpeg silencedetect), proposed as speech regions.
  handle('audiolab:segment', async (_event, request) => {
    const entry = fileAt(request);
    const { noiseDb, minSilenceSec } = request;
    if (!(Number.isFinite(noiseDb) && noiseDb >= -90 && noiseDb <= -10 && Number.isFinite(minSilenceSec) && minSilenceSec >= 0.05 && minSilenceSec <= 10))
      throw new Error('AUDIO_BAD_REQUEST');
    const { durationSec, offsetSec } = await probe(entry);
    const silences = await detectSilences(entry.file, { noiseDb, minSilenceSec, offsetSec });
    return soundSegments(durationSec, silences);
  });

  handle('audiolab:pick-script', async (event, filterName) => {
    const file = await pick(event, { properties: ['openFile'], filters: [{ name: String(filterName ?? 'Python'), extensions: ['py'] }] });
    if (file) scriptPath = file;
    return file ? path.basename(file) : null;
  });

  handle('audiolab:pick-python', async (event, filterName) => {
    const file = await pick(event, { properties: ['openFile'], filters: [{ name: String(filterName ?? 'Python'), extensions: ['exe'] }] });
    if (file) pythonPath = file;
    return file ? path.basename(file) : null;
  });

  // The hook answers `info` with the audio tasks it can pre-label (audio-labels.js validateAudioInfo).
  handle('audiolab:connect', async (_event, options) => {
    const { transport, url } = options ?? {};
    if (busy || (transport !== 'http' && transport !== 'stdio')) throw new Error('AUDIO_BAD_REQUEST');
    if (transport === 'stdio' && !scriptPath) throw new Error('HOOK_START_FAILED');
    busy = true;
    closeHook();
    try {
      const [command, ...args] = pythonPath ? [pythonPath, '-u', scriptPath, '--stdio'] : ['py', '-3.12', '-u', scriptPath, '--stdio'];
      // Kept before it answers `info` (it may still be loading a model), so will-quit closes it too.
      hook = transport === 'http'
        ? httpHook(checkHookUrl(url), { timeoutMs: HOOK_TIMEOUT_MS, validate: validateAudioInfo })
        : stdioHook({ command, args, cwd: path.dirname(scriptPath), timeoutMs: HOOK_TIMEOUT_MS, validate: validateAudioInfo });
      hookInfo = /** @type {ReturnType<typeof validateAudioInfo>} */ (await hook.info());
      return hookInfo;
    } catch (err) {
      closeHook();
      throw err;
    } finally {
      busy = false;
    }
  });

  handle('audiolab:disconnect', () => closeHook());

  // The hook gets the file's path (an hour of audio would be ~150 MB of base64) and its tasks; regions come back
  // as pending pre-labels.
  handle('audiolab:predict', async (_event, request) => {
    const entry = fileAt(request);
    const [current, info] = [hook, hookInfo];
    if (!current || !info) throw new Error('HOOK_UNREACHABLE');
    const { durationSec } = await probe(entry);
    const reply = await current.predict(
      /** @type {any} */ ({ schemaVersion: 1, kind: 'audio', audioId: entry.rel, audioPath: entry.file, durationSec, tasks: info.tasks }),
    );
    return checkAudioPrediction(reply, info, durationSec);
  });

  // Every labeled file of the folder, in every format, into a new folder under the one the user picks.
  handle('audiolab:export', async (event) => {
    if (!folder) throw new Error('AUDIO_BAD_REQUEST');
    const { files } = folder;
    const parent = await pick(event, { properties: ['openDirectory', 'createDirectory'] });
    if (!parent) return null;
    /** @type {import('./audio-labels.js').ExportItem[]} */
    const items = [];
    let skipped = 0;
    for (const entry of files.filter((f) => f.labeled)) {
      try {
        const read = await readAudioLabels(entry.file);
        if (read.stamp === null) continue;
        const duration = read.duration ?? (await probe(entry)).durationSec;
        items.push({ rel: entry.rel, file: entry.file, duration, scene: read.scene, regions: read.regions });
      } catch {
        skipped++;
      }
    }
    const dir = await createUniqueDir(path.join(parent, 'audio-labels'));
    const result = await exportAudioLabels(items, dir);
    lastOutput = dir;
    return { dir: path.basename(dir), ...result, skipped };
  });

  handle('audiolab:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));
}
