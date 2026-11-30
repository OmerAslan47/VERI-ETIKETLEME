// Audio cutting and preparation with the local ffmpeg/ffprobe, following the usual pipeline of such tools
// (LosslessCut, pydub, ASR dataset scripts): probe → find cut points → segment list → export each segment
// → manifest. No Electron imports, so Node tests can run it.
import { open, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { start } from './ffmpeg.js';

/** @param {number} x */
const ms = (x) => Math.round(x * 1000) / 1000;

/**
 * Duration, sample rate, channels and codec of the first audio stream (audio or video files), and offsetSec: where that
 * sound starts in the file (a video's sound can start after its picture). Plans and silences use the sound's own
 * timeline [0, durationSec]; ffmpeg seeks add the offset.
 * @param {string} file
 */
export async function probeAudio(file) {
  const { child, done } = start('ffprobe', [
    '-v', 'error', '-select_streams', 'a:0',
    '-show_entries', 'stream=codec_name,sample_rate,channels,duration,start_time:format=duration,start_time', '-of', 'json', file,
  ]);
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const { code } = await done;
  /** @type {{ streams?: { codec_name?: string, sample_rate?: string, channels?: number, duration?: string, start_time?: string }[], format?: { duration?: string, start_time?: string } }} */
  let json = {};
  try {
    json = JSON.parse(out);
  } catch {}
  const stream = json.streams?.[0];
  // ffmpeg's -ss counts from the file's start time, the earliest of its streams.
  const offsetSec = Math.max(0, Number(stream?.start_time) - Number(json.format?.start_time)) || 0;
  // The sound can end before the file does (a video whose audio stops early), so the stream's own duration wins.
  const durationSec = Number(stream?.duration) || Number(json.format?.duration) - offsetSec;
  if (code !== 0 || !stream?.sample_rate || !stream.channels || !(durationSec > 0)) throw new Error('AUDIO_UNREADABLE');
  return { durationSec, sampleRate: Number(stream.sample_rate), channels: stream.channels, codec: stream.codec_name ?? '', offsetSec };
}

/**
 * Back-to-back segments of `lengthSec` covering the whole file; the last one may be shorter.
 * @param {number} durationSec
 * @param {number} lengthSec
 */
export function fixedSegments(durationSec, lengthSec) {
  const segments = [];
  for (let t = 0; t < durationSec - 0.001; t += lengthSec) segments.push({ start: ms(t), end: ms(Math.min(t + lengthSec, durationSec)) });
  return segments;
}

/**
 * The sound between silences; pieces shorter than `minSec` are dropped (as split-on-silence tools do).
 * @param {number} durationSec
 * @param {{ start: number, end: number }[]} silences
 */
export function soundSegments(durationSec, silences, minSec = 0.25) {
  const segments = [];
  let t = 0;
  for (const s of silences) {
    if (s.start - t >= minSec) segments.push({ start: ms(t), end: ms(s.start) });
    t = s.end;
  }
  if (durationSec - t >= minSec) segments.push({ start: ms(t), end: ms(durationSec) });
  return segments;
}

/**
 * Silences in the first audio stream found by ffmpeg's silencedetect filter, in seconds from the start of the sound
 * (offsetSec from probeAudio). A silence that runs to the end has end = Infinity.
 * @param {string} file
 * @param {{ noiseDb: number, minSilenceSec: number, offsetSec?: number }} options
 */
export async function detectSilences(file, { noiseDb, minSilenceSec, offsetSec = 0 }) {
  const { done } = start('ffmpeg', [
    '-hide_banner', '-nostats', ...(offsetSec > 0 ? ['-ss', String(offsetSec)] : []), '-i', file, '-map', '0:a:0',
    '-af', `silencedetect=noise=${noiseDb}dB:d=${minSilenceSec}`, '-f', 'null', '-',
  ]);
  const { code, stderr } = await done;
  if (code !== 0) throw new Error('AUDIO_UNREADABLE');
  /** @type {{ start: number, end: number }[]} */
  const silences = [];
  /** @type {number | null} */
  let open = null;
  for (const [, kind, value] of stderr.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    if (kind === 'start') open = Math.max(0, Number(value));
    else if (open !== null) {
      silences.push({ start: open, end: Number(value) });
      open = null;
    }
  }
  if (open !== null) silences.push({ start: open, end: Infinity });
  return silences;
}

/**
 * Seconds of sound in a WAV that ffmpeg has just written, counted as WAV readers count them: the data chunk's size over
 * the frame size and sample rate of the fmt chunk.
 * @param {string} file
 */
async function wavSeconds(file) {
  const fh = await open(file);
  try {
    const { size } = await fh.stat();
    const head = Buffer.alloc(Math.min(size, 65536));
    await fh.read(head, 0, head.length, 0);
    let at = 12, rate = 0, frame = 0;
    while (head.toString('latin1', 0, 4) === 'RIFF' && at + 8 <= head.length) {
      const id = head.toString('latin1', at, at + 4), len = head.readUInt32LE(at + 4);
      if (id === 'fmt ' && at + 22 <= head.length) {
        rate = head.readUInt32LE(at + 12);
        frame = head.readUInt16LE(at + 20);
      } else if (id === 'data' && rate && frame) return Math.floor(Math.min(len, size - at - 8) / frame) / rate;
      at += 8 + len + (len % 2);
    }
  } finally {
    await fh.close();
  }
  throw new Error('EXPORT_FAILED: unreadable WAV');
}

/**
 * Writes each segment as segment_0001.wav … (16-bit PCM; optional resample and mono mix-down) and a
 * manifest.jsonl in the NeMo style: audio_filepath, duration, empty text to label later, source_offset (seconds in the
 * source file). Segments are on the sound's own timeline; offsetSec (probeAudio) is added to every seek. Pieces put
 * back together have the length and timing of the decoded sound. The manifest duration is read back from the written file; a
 * segment that decodes to no samples at all (the last sliver of an Opus file) is deleted and the next file takes its number.
 * Aborting stops between segments, so every written file is complete.
 * @param {{ input: string, outDir: string, segments: { start: number, end: number }[], sampleRate: number,
 *   mono: boolean, offsetSec?: number, onProgress?: (done: number) => void, signal?: AbortSignal }} job
 */
export async function exportSegments({ input, outDir, segments, sampleRate, mono, offsetSec = 0, onProgress, signal }) {
  /** @type {string[]} */
  const lines = [];
  let stopped = false;
  for (const [i, seg] of segments.entries()) {
    if (signal?.aborted) {
      stopped = true;
      break;
    }
    const name = `segment_${String(lines.length + 1).padStart(4, '0')}.wav`;
    const file = path.join(outDir, name);
    // Seek up to 1 s before the cut, then cut on decoded samples. A codec needs the frames before a cut: seeking straight
    // to it lost the first AAC frame of every piece and changed the first samples of MP3 and Opus pieces (measured).
    const from = offsetSec + seg.start, pre = Math.min(from, 1);
    const { done } = start('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', ...(from > pre ? ['-ss', String(from - pre)] : []), '-i', input, '-map', '0:a:0',
      '-ss', String(pre), '-t', String(seg.end - seg.start),
      ...(mono ? ['-ac', '1'] : []), ...(sampleRate ? ['-ar', String(sampleRate)] : []), '-c:a', 'pcm_s16le', file,
    ]);
    const { code, stderr } = await done;
    if (code !== 0) throw new Error(`EXPORT_FAILED: ${stderr.trim().split('\n').pop()}`);
    const seconds = await wavSeconds(file);
    if (seconds > 0) lines.push(JSON.stringify({ audio_filepath: name, duration: ms(seconds), text: '', source_offset: ms(offsetSec + seg.start) }));
    else await rm(file);
    onProgress?.(i + 1);
  }
  if (lines.length) await writeFile(path.join(outDir, 'manifest.jsonl'), `${lines.join('\n')}\n`);
  return { written: lines.length, cancelled: stopped };
}

/**
 * Waveform peaks of the first audio stream mixed to mono: per bucket of 1/rate seconds the lowest and highest 16-bit
 * sample, decoded at the stream's own sample rate (a lower rate would hide high-pitched sounds). The audio editor draws
 * any zoom from these. Aborting kills ffmpeg and rejects with AbortError.
 * @param {string} file
 * @param {{ rate: number, sampleRate: number, durationSec: number, offsetSec?: number, signal?: AbortSignal }} options
 */
export async function audioPeaks(file, { rate, sampleRate, durationSec, offsetSec = 0, signal }) {
  const { child, done } = start('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', ...(offsetSec > 0 ? ['-ss', String(offsetSec)] : []), '-i', file, '-map', '0:a:0',
    '-ac', '1', '-f', 's16le', '-acodec', 'pcm_s16le', '-',
  ], { binary: true });
  const kill = () => child.kill();
  signal?.addEventListener('abort', kill);
  if (signal?.aborted) kill();
  let size = Math.ceil(durationSec * rate) + 16;
  let min = new Int16Array(size), max = new Int16Array(size);
  const per = sampleRate / rate; // samples per bucket
  let bucket = 0, next = per, sample = 0, lo = 32767, hi = -32768;
  /** @type {Buffer | null} */
  let carry = null;
  child.stdout.on('data', (/** @type {Buffer} */ chunk) => {
    const buf = carry ? Buffer.concat([carry, chunk]) : chunk;
    const even = buf.length - (buf.length % 2);
    carry = even < buf.length ? buf.subarray(even) : null;
    for (let i = 0; i < even; i += 2) {
      const v = buf.readInt16LE(i);
      if (v < lo) lo = v;
      if (v > hi) hi = v;
      if (++sample >= next) {
        if (bucket >= size) {
          size *= 2;
          const [a, b] = [new Int16Array(size), new Int16Array(size)];
          a.set(min), b.set(max);
          [min, max] = [a, b];
        }
        min[bucket] = lo, max[bucket] = hi, bucket++;
        next += per, lo = 32767, hi = -32768;
      }
    }
  });
  try {
    const { code } = await done;
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (code !== 0) throw new Error('AUDIO_UNREADABLE');
  } finally {
    signal?.removeEventListener('abort', kill);
  }
  if (lo <= hi && bucket < size) (min[bucket] = lo), (max[bucket] = hi), bucket++; // the last, partial bucket
  return { rate, min: min.slice(0, bucket), max: max.slice(0, bucket) };
}

/**
 * A spectrogram PNG of [start, end) seconds of the first audio stream, width x height pixels, 0 Hz at the bottom up to
 * maxHz (0: half the sample rate), drawn by ffmpeg's showspectrumpic (Hann window, log magnitude, viridis colours).
 * A band below the file's own top is made by resampling to 2 × maxHz first: showspectrumpic's `stop` option drew tones
 * up to 9 % of the height too high at some heights (110 and 220 px; measured with ffmpeg 9.0.2).
 * Aborting kills ffmpeg and rejects with AbortError.
 * @param {string} file
 * @param {{ start: number, end: number, width: number, height: number, maxHz?: number, offsetSec?: number, signal?: AbortSignal }} options
 */
export async function spectrogramPng(file, { start: from, end, width, height, maxHz = 0, offsetSec = 0, signal }) {
  const { child, done } = start('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-ss', String(offsetSec + from), '-t', String(end - from), '-i', file,
    '-filter_complex', `[0:a:0]${maxHz > 0 ? `aresample=${2 * maxHz},` : ''}showspectrumpic=s=${width}x${height}:legend=0:color=viridis`,
    '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-',
  ], { binary: true });
  const kill = () => child.kill();
  signal?.addEventListener('abort', kill);
  if (signal?.aborted) kill();
  /** @type {Buffer[]} */
  const parts = [];
  child.stdout.on('data', (/** @type {Buffer} */ d) => parts.push(d));
  try {
    const { code } = await done;
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (code !== 0 || parts.length === 0) throw new Error('AUDIO_UNREADABLE');
  } finally {
    signal?.removeEventListener('abort', kill);
  }
  return Buffer.concat(parts);
}
