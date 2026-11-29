// Video to frames with the local ffmpeg/ffprobe (free, offline). No Electron imports, so Node tests can run it.
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { start } from './ffmpeg.js';

/**
 * Duration, frame rate, size and frame count of the first video stream.
 * The frame count comes from counting packets, which is exact for common containers and fast.
 * @param {string} file
 */
export async function probeVideo(file) {
  const { child, done } = start('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-count_packets',
    '-show_entries', 'stream=width,height,avg_frame_rate,nb_read_packets,duration:stream_side_data=rotation:stream_tags=rotate:format=duration',
    '-of', 'json', file,
  ]);
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const { code } = await done;
  /** @type {{ streams?: { width?: number, height?: number, avg_frame_rate?: string, nb_read_packets?: string, duration?: string,
   *   side_data_list?: { rotation?: number }[], tags?: { rotate?: string } }[], format?: { duration?: string } }} */
  let json = {};
  try {
    json = JSON.parse(out);
  } catch {}
  const stream = json.streams?.[0];
  const [num, den] = String(stream?.avg_frame_rate ?? '0/0').split('/').map(Number);
  const fps = den ? num / den : 0;
  const frameCount = Number(stream?.nb_read_packets ?? 0);
  // The picture's own duration first: the file runs longer when its sound outlasts the video.
  const durationSec = Number(stream?.duration) || Number(json.format?.duration) || (fps ? frameCount / fps : 0);
  if (code !== 0 || !stream?.width || !stream.height || !(frameCount > 0) || !(durationSec > 0)) throw new Error('VIDEO_UNREADABLE');
  // ffmpeg turns frames upright as it decodes them (display matrix, or the older rotate tag), so a phone video stored
  // as 320x180 and turned 90° gives 180x320 frames: report the size the frames will have.
  const rotation = Number(stream.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? stream.tags?.rotate ?? 0);
  const turned = Math.abs(rotation) % 180 === 90;
  return { durationSec, fps, width: turned ? stream.height : stream.width, height: turned ? stream.width : stream.height, frameCount };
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
    '-hide_banner', '-loglevel', 'error', '-i', input, '-map', '0:v:0', // the stream probeVideo measured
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
