// Runs the real ffmpeg/ffprobe on a test signal: 6 s of a 440 Hz tone with silence at 1–2 s and 4–5 s.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { detectSilences, exportSegments, fixedSegments, probeAudio, soundSegments } from './audio.js';
import { createUniqueDir } from './frames.js';

const installed = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const skip = installed ? false : 'ffmpeg/ffprobe not on PATH';
const root = mkdtempSync(path.join(tmpdir(), 'audio-test-'));
const tone = path.join(root, 'tone.wav');
before(() => {
  if (!installed) return;
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
    "aevalsrc='if(between(t,1,2)+between(t,4,5),0,0.5*sin(2*PI*440*t))':s=44100:d=6", '-ac', '1', tone]);
});
after(() => rmSync(root, { recursive: true, force: true }));

/** @param {string} file */
const duration = (file) =>
  Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }));

test('fixedSegments covers the whole file; the last piece may be shorter', () => {
  assert.deepEqual(fixedSegments(6, 2), [{ start: 0, end: 2 }, { start: 2, end: 4 }, { start: 4, end: 6 }]);
  assert.deepEqual(fixedSegments(5, 2), [{ start: 0, end: 2 }, { start: 2, end: 4 }, { start: 4, end: 5 }]);
});

test('soundSegments keeps the sound between silences and drops tiny pieces', () => {
  const silences = [{ start: 1, end: 2 }, { start: 4, end: 5 }];
  assert.deepEqual(soundSegments(6, silences), [{ start: 0, end: 1 }, { start: 2, end: 4 }, { start: 5, end: 6 }]);
  assert.deepEqual(soundSegments(6, [{ start: 0.1, end: 3 }, { start: 5, end: Infinity }]), [{ start: 3, end: 5 }]);
});

test('probeAudio and detectSilences read the test signal', { skip }, async () => {
  assert.deepEqual(await probeAudio(tone), { durationSec: 6, sampleRate: 44100, channels: 1, codec: 'pcm_s16le' });
  const silences = await detectSilences(tone, { noiseDb: -40, minSilenceSec: 0.5 });
  assert.equal(silences.length, 2);
  assert.ok(Math.abs(silences[0].start - 1) < 0.01 && Math.abs(silences[1].end - 5) < 0.01, JSON.stringify(silences));
});

test('exportSegments writes 16 kHz mono WAV pieces of the right length and a manifest', { skip }, async () => {
  const outDir = await createUniqueDir(path.join(root, 'out'));
  /** @type {number[]} */
  const progress = [];
  const segments = soundSegments(6, await detectSilences(tone, { noiseDb: -40, minSilenceSec: 0.5 }));
  const result = await exportSegments({ input: tone, outDir, segments, sampleRate: 16000, mono: true, onProgress: (n) => progress.push(n) });
  assert.deepEqual(result, { written: 3, cancelled: false });
  assert.deepEqual(readdirSync(outDir), ['manifest.jsonl', 'segment_0001.wav', 'segment_0002.wav', 'segment_0003.wav']);
  assert.deepEqual(progress, [1, 2, 3]);
  segments.forEach((seg, i) => assert.ok(Math.abs(duration(path.join(outDir, `segment_000${i + 1}.wav`)) - (seg.end - seg.start)) < 0.01));
  const rate = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=sample_rate,channels', '-of', 'csv=p=0', path.join(outDir, 'segment_0002.wav')], { encoding: 'utf8' });
  assert.equal(rate.trim(), '16000,1');
  const manifest = readFileSync(path.join(outDir, 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(manifest[1], { audio_filepath: 'segment_0002.wav', duration: 2, text: '', source_offset: segments[1].start });
});

test('a video whose sound stops early is measured by its audio stream, not the file', { skip }, async () => {
  const short = path.join(root, 'short-audio.mp4'); // 6 s of video, 2 s of sound
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=6', '-f', 'lavfi', '-i',
    "aevalsrc='0.5*sin(2*PI*440*t)':s=48000:d=2", '-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p', short]);
  const info = await probeAudio(short);
  assert.ok(Math.abs(info.durationSec - 2) < 0.1, `duration ${info.durationSec}`);
});

test('aborting stops between segments; errors are reported as codes', { skip }, async () => {
  const outDir = await createUniqueDir(path.join(root, 'cancel'));
  const controller = new AbortController();
  const result = await exportSegments({
    input: tone, outDir, segments: fixedSegments(6, 1), sampleRate: 0, mono: false, signal: controller.signal,
    onProgress: (n) => n === 2 && controller.abort(),
  });
  assert.deepEqual(result, { written: 2, cancelled: true });
  assert.equal(readdirSync(outDir).filter((f) => f.endsWith('.wav')).length, 2);
  await assert.rejects(probeAudio(path.join(root, 'missing.wav')), { message: 'AUDIO_UNREADABLE' });
});
