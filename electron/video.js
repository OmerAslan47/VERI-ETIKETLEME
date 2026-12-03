// Video probing, presentation timestamp (pts) indexing, and H.264 proxy transcoding via local ffmpeg/ffprobe.
// Electron-free so Node tests run directly against real generated videos.
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { start } from './ffmpeg.js';
import { probeVideo } from './frames.js';
import { comparePaths } from './labelme.js';

export const VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.mpg', '.mpeg', '.wmv', '.ts'];
const MAX_FILES = 100_000;
const PROGRESS_STEP = 2000;

const NATIVE_CODECS = new Set(['h264', 'vp8', 'vp9', 'av1']);
const NATIVE_CONTAINERS = new Set(['mp4', 'mov', 'm4v', 'webm', 'matroska']);
const NATIVE_PIX_FMTS = new Set(['', 'yuv420p', 'yuvj420p', 'nv12']);

/** @typedef {{ rel: string, file: string, labeled: boolean }} VideoFileEntry */
/** @typedef {{
 *   durationSec: number,
 *   fps: number,
 *   width: number,
 *   height: number,
 *   frameCount: number,
 *   codec: string,
 *   pixFmt: string,
 *   container: string,
 *   startTime: number,
 * }} VideoInfo */

/**
 * Recursively lists videos under `dir` in natural path order.
 * `labeled` is true when `<video filename>.video.json` exists next to the file.
 * Unreadable subfolders are skipped; an unreadable root throws VIDEO_FOLDER_UNREADABLE.
 * @param {string} dir
 * @param {{ limit?: number }} [options]
 */
export async function listVideos(dir, { limit = MAX_FILES } = {}) {
  /** @type {VideoFileEntry[]} */
  const files = [];
  let truncated = false;
  /** @param {string} folder @param {string} rel */
  async function walk(folder, rel) {
    const entries = await readdir(folder, { withFileTypes: true });
    const names = new Set(entries.filter((e) => e.isFile()).map((e) => e.name.toLowerCase()));
    for (const e of entries) {
      if (!e.isFile() || !VIDEO_EXTENSIONS.includes(path.extname(e.name).toLowerCase())) continue;
      if (files.length >= limit) return void (truncated = true);
      files.push({
        rel: rel ? `${rel}/${e.name}` : e.name,
        file: path.join(folder, e.name),
        labeled: names.has(`${e.name.toLowerCase()}.video.json`),
      });
    }
    for (const e of entries) {
      if (e.isDirectory() && !truncated) {
        await walk(path.join(folder, e.name), rel ? `${rel}/${e.name}` : e.name).catch(() => {});
      }
    }
  }
  try {
    await walk(dir, '');
  } catch {
    throw new Error('VIDEO_FOLDER_UNREADABLE');
  }
  files.sort((a, b) => comparePaths(a.rel, b.rel));
  return { files, truncated };
}

/**
 * Rotation-aware video metadata reusing `probeVideo` from frames.js plus codec, container, pixel format, and start_time.
 * @param {string} file
 * @returns {Promise<VideoInfo>}
 */
export async function videoInfo(file) {
  const base = await probeVideo(file);
  const { child, done } = start('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=codec_name,pix_fmt,start_time:format=format_name,start_time',
    '-of', 'json', file,
  ]);
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const { code } = await done;
  if (code !== 0) throw new Error('VIDEO_UNREADABLE');
  /** @type {{ streams?: { codec_name?: string, pix_fmt?: string, start_time?: string }[], format?: { format_name?: string, start_time?: string } }} */
  let json = {};
  try {
    json = JSON.parse(out);
  } catch {
    throw new Error('VIDEO_UNREADABLE');
  }
  const stream = json.streams?.[0];
  const codec = typeof stream?.codec_name === 'string' ? stream.codec_name.toLowerCase() : '';
  const pixFmt = typeof stream?.pix_fmt === 'string' ? stream.pix_fmt.toLowerCase() : '';
  const container = typeof json.format?.format_name === 'string' ? json.format.format_name.toLowerCase() : '';
  const streamStart = Number(stream?.start_time);
  const formatStart = Number(json.format?.start_time);
  const startTime = Number.isFinite(streamStart) ? streamStart : Number.isFinite(formatStart) ? formatStart : 0;
  return { ...base, codec, pixFmt, container, startTime };
}

/**
 * Heuristic indicating whether Chromium <video> can likely decode the file natively without a proxy.
 * @param {Pick<VideoInfo, 'codec' | 'container' | 'pixFmt'>} info
 */
export function playableHint(info) {
  const codec = (info.codec || '').toLowerCase();
  const pixFmt = (info.pixFmt || '').toLowerCase();
  const formats = (info.container || '')
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return (
    NATIVE_CODECS.has(codec) &&
    NATIVE_PIX_FMTS.has(pixFmt) &&
    formats.some((f) => NATIVE_CONTAINERS.has(f))
  );
}

/**
 * Extracts all video packet presentation timestamps (`pts_time`) from stream v:0 via ffprobe, streamed line by line,
 * sorted ascending into a Float64Array. Detects VFR when any frame duration differs by >1% from the median duration.
 * Packets without a finite pts_time are skipped and counted in `skipped`.
 * @param {string} file
 * @param {{ signal?: AbortSignal, onProgress?: (count: number) => void }} [options]
 */
export async function frameTable(file, { signal, onProgress } = {}) {
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
  const { child, done } = start('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'packet=pts_time',
    '-of', 'default=nw=1:nk=1', file,
  ]);
  const kill = () => child.kill();
  signal?.addEventListener('abort', kill, { once: true });

  /** @type {number[]} */
  const values = [];
  let skipped = 0;
  let seen = 0;
  let rest = '';

  /** @param {string} line */
  const consumeLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    seen++;
    const num = Number(trimmed);
    if (Number.isFinite(num)) values.push(num);
    else skipped++;
    if (onProgress && seen % PROGRESS_STEP === 0) onProgress(seen);
  };

  child.stdout.on('data', (chunk) => {
    const lines = (rest + chunk).split(/\r?\n/);
    rest = lines.pop() ?? '';
    for (const line of lines) consumeLine(line);
  });

  try {
    const { code } = await done;
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (code !== 0) throw new Error('VIDEO_UNREADABLE');
  } finally {
    signal?.removeEventListener('abort', kill);
  }
  if (rest) consumeLine(rest);
  if (onProgress && seen > 0) onProgress(seen);
  if (values.length === 0) throw new Error('VIDEO_UNREADABLE');

  const pts = Float64Array.from(values);
  pts.sort();

  let fps = 0;
  let vfr = false;
  if (pts.length >= 2) {
    const deltas = new Float64Array(pts.length - 1);
    for (let i = 0; i < deltas.length; i++) deltas[i] = pts[i + 1] - pts[i];
    const sorted = Float64Array.from(deltas);
    sorted.sort();
    const mid = sorted.length >> 1;
    const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    if (median > 0) {
      fps = 1 / median;
      const tol = median * 0.01;
      for (let i = 0; i < deltas.length; i++) {
        if (Math.abs(deltas[i] - median) > tol) {
          vfr = true;
          break;
        }
      }
    }
  }

  return { pts, vfr, fps, skipped };
}

/**
 * Transcodes the first video stream into a Chromium-playable H.264 yuv420p MP4 proxy while preserving every frame
 * (`-fps_mode passthrough`, no audio). Writes to a temp file and renames atomically; aborting removes the temp file
 * and rejects with AbortError.
 * @param {string} file
 * @param {string} outFile
 * @param {{ signal?: AbortSignal, onProgress?: (frame: number) => void }} [options]
 */
export async function makeProxy(file, outFile, { signal, onProgress } = {}) {
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
  await mkdir(path.dirname(outFile), { recursive: true });
  const tmp = `${outFile}.${process.pid}.${Date.now()}.tmp.mp4`;

  const { child, done } = start('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', file,
    '-map', '0:v:0',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-fps_mode', 'passthrough',
    '-an',
    '-preset', 'veryfast',
    '-crf', '18',
    '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats',
    '-f', 'mp4', tmp,
  ]);

  const kill = () => child.kill();
  signal?.addEventListener('abort', kill, { once: true });

  let rest = '';
  child.stdout.on('data', (chunk) => {
    const lines = (rest + chunk).split(/\r?\n/);
    rest = lines.pop() ?? '';
    for (const line of lines) {
      if (line.startsWith('frame=')) {
        const n = Number(line.slice(6).trim());
        if (Number.isFinite(n)) onProgress?.(n);
      }
    }
  });

  try {
    const { code, stderr } = await done;
    if (signal?.aborted) {
      await rm(tmp, { force: true }).catch(() => {});
      throw new DOMException('aborted', 'AbortError');
    }
    if (code !== 0) {
      await rm(tmp, { force: true }).catch(() => {});
      const tail = stderr.trim().split(/\r?\n/).pop() || 'ffmpeg failed';
      throw new Error(`VIDEO_PROXY_FAILED: ${tail.slice(0, 300)}`);
    }
    await rename(tmp, outFile);
    return { file: outFile };
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  } finally {
    signal?.removeEventListener('abort', kill);
  }
}
