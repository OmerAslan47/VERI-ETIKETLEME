// Audio cutting and preparation with the local ffmpeg/ffprobe, following the usual pipeline of such tools
// (LosslessCut, pydub, ASR dataset scripts): probe → find cut points → segment list → export each segment
// → manifest. No Electron imports, so Node tests can run it.
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { start } from './ffmpeg.js';

/** @param {number} x */
const ms = (x) => Math.round(x * 1000) / 1000;

/**
 * Duration, sample rate, channels and codec of the first audio stream (audio or video files).
 * @param {string} file
 */
export async function probeAudio(file) {
  const { child, done } = start('ffprobe', [
    '-v', 'error', '-select_streams', 'a:0',
    '-show_entries', 'stream=codec_name,sample_rate,channels,duration:format=duration', '-of', 'json', file,
  ]);
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const { code } = await done;
  /** @type {{ streams?: { codec_name?: string, sample_rate?: string, channels?: number, duration?: string }[], format?: { duration?: string } }} */
  let json = {};
  try {
    json = JSON.parse(out);
  } catch {}
  const stream = json.streams?.[0];
  // The sound can end before the file does (a video whose audio stops early), so the stream's own duration wins.
  const durationSec = Number(stream?.duration) || Number(json.format?.duration);
  if (code !== 0 || !stream?.sample_rate || !stream.channels || !(durationSec > 0)) throw new Error('AUDIO_UNREADABLE');
  return { durationSec, sampleRate: Number(stream.sample_rate), channels: stream.channels, codec: stream.codec_name ?? '' };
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
 * Silences found by ffmpeg's silencedetect filter. A silence that runs to the end has end = Infinity.
 * @param {string} file
 * @param {{ noiseDb: number, minSilenceSec: number }} options
 */
export async function detectSilences(file, { noiseDb, minSilenceSec }) {
  const { done } = start('ffmpeg', [
    '-hide_banner', '-nostats', '-i', file, '-vn', '-af', `silencedetect=noise=${noiseDb}dB:d=${minSilenceSec}`, '-f', 'null', '-',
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
 * Writes each segment as segment_0001.wav … (16-bit PCM; optional resample and mono mix-down) and a
 * manifest.jsonl in the NeMo style: audio_filepath, duration, empty text to label later, source_offset.
 * Aborting stops between segments, so every written file is complete.
 * @param {{ input: string, outDir: string, segments: { start: number, end: number }[], sampleRate: number,
 *   mono: boolean, onProgress?: (written: number) => void, signal?: AbortSignal }} job
 */
export async function exportSegments({ input, outDir, segments, sampleRate, mono, onProgress, signal }) {
  const lines = [];
  for (const [i, seg] of segments.entries()) {
    if (signal?.aborted) break;
    const name = `segment_${String(i + 1).padStart(4, '0')}.wav`;
    const { done } = start('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-ss', String(seg.start), '-to', String(seg.end), '-i', input, '-vn',
      ...(mono ? ['-ac', '1'] : []), ...(sampleRate ? ['-ar', String(sampleRate)] : []),
      '-c:a', 'pcm_s16le', path.join(outDir, name),
    ]);
    const { code, stderr } = await done;
    if (code !== 0) throw new Error(`EXPORT_FAILED: ${stderr.trim().split('\n').pop()}`);
    lines.push(JSON.stringify({ audio_filepath: name, duration: ms(seg.end - seg.start), text: '', source_offset: seg.start }));
    onProgress?.(lines.length);
  }
  if (lines.length) await writeFile(path.join(outDir, 'manifest.jsonl'), `${lines.join('\n')}\n`);
  return { written: lines.length, cancelled: lines.length < segments.length };
}
