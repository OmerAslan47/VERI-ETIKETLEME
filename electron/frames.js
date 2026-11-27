// Video to frames with the local ffmpeg/ffprobe (free, offline). No Electron imports, so Node tests can run it.
// Binaries come from PATH, or from the folder in FFMPEG_DIR when it is set.
import { spawn } from 'node:child_process';
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';

/** @param {string} name */
const bin = (name) =>
  process.env.FFMPEG_DIR ? path.join(process.env.FFMPEG_DIR, process.platform === 'win32' ? `${name}.exe` : name) : name;

/**
 * Starts a binary. A missing binary rejects with Error('FFMPEG_NOT_FOUND').
 * @param {string} name
 * @param {string[]} args
 */
function start(name, args) {
  const child = spawn(bin(name), args, { windowsHide: true });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  // A late 'q' after ffmpeg closed its stdin must not crash the main process (EPIPE).
  child.stdin.on('error', () => {});
  /** @type {Promise<{ code: number | null, stderr: string }>} */
  const done = new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (err) => reject(/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT' ? new Error('FFMPEG_NOT_FOUND') : err));
    child.on('close', (code) => resolve({ code, stderr }));
  });
  return { child, done };
}

/**
 * Duration, frame rate, size and frame count of the first video stream.
 * The frame count comes from counting packets, which is exact for common containers and fast.
 * @param {string} file
 */
export async function probeVideo(file) {
  const { child, done } = start('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-count_packets',
    '-show_entries', 'stream=width,height,avg_frame_rate,nb_read_packets:format=duration',
    '-of', 'json', file,
  ]);
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const { code } = await done;
  /** @type {{ streams?: { width?: number, height?: number, avg_frame_rate?: string, nb_read_packets?: string }[], format?: { duration?: string } }} */
  let json = {};
  try {
    json = JSON.parse(out);
  } catch {}
  const stream = json.streams?.[0];
  const [num, den] = String(stream?.avg_frame_rate ?? '0/0').split('/').map(Number);
  const fps = den ? num / den : 0;
  const frameCount = Number(stream?.nb_read_packets ?? 0);
  const durationSec = Number(json.format?.duration) || (fps ? frameCount / fps : 0);
  if (code !== 0 || !stream?.width || !stream.height || !(frameCount > 0) || !(durationSec > 0)) throw new Error('VIDEO_UNREADABLE');
  return { durationSec, fps, width: stream.width, height: stream.height, frameCount };
}

/**
 * ffmpeg filter that keeps `count` frames evenly spread over `total`; null keeps every frame.
 * @param {number} count
 * @param {number} total
 */
export function selectFilter(count, total) {
  if (count >= total) return null;
  return `select='gt(floor(n*${count}/${total}),floor((n-1)*${count}/${total}))'`;
}

/**
 * Creates and returns the first free folder among base, base-2, base-3 …; existing folders are never reused.
 * @param {string} base
 */
export async function createUniqueDir(base) {
  for (let i = 1; ; i++) {
    const dir = i === 1 ? base : `${base}-${i}`;
    try {
      await mkdir(dir);
      return dir;
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'EEXIST') throw err;
    }
  }
}

/**
 * Writes `count` evenly spread frames (every frame when count >= total) as frame_000001.<format> into outDir.
 * Aborting asks ffmpeg to stop with 'q', so the last written frame is complete.
 * @param {{ input: string, outDir: string, count: number, total: number, format: 'jpg' | 'png',
 *   onProgress?: (written: number) => void, signal?: AbortSignal }} job
 */
export async function extractFrames({ input, outDir, count, total, format, onProgress, signal }) {
  // ffmpeg reads 'q' only every ~100 ms, so a job cancelled before it starts must not start at all.
  if (signal?.aborted) return { written: 0, cancelled: true };
  const filter = selectFilter(count, total);
  const pattern = path.join(outDir.replaceAll('%', '%%'), `frame_%06d.${format}`);
  const { child, done } = start('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-i', input,
    ...(filter ? ['-vf', filter, '-frames:v', String(count)] : []),
    '-fps_mode', 'passthrough',
    ...(format === 'jpg' ? ['-q:v', '2'] : []),
    '-progress', 'pipe:1', '-nostats', pattern,
  ]);
  signal?.addEventListener('abort', () => child.stdin.write('q'), { once: true });
  let rest = '';
  child.stdout.on('data', (d) => {
    const lines = (rest + d).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) if (line.startsWith('frame=')) onProgress?.(Number(line.slice(6)));
  });
  const { code, stderr } = await done;
  const aborted = signal?.aborted ?? false;
  if (code !== 0 && !aborted) throw new Error(`EXTRACTION_FAILED: ${stderr.trim().split('\n').pop()}`);
  const written = (await readdir(outDir)).filter((f) => f.startsWith('frame_')).length;
  // A stop that came after the last frame was written does not count as cancelled.
  return { written, cancelled: aborted && written < Math.min(count, total) };
}
