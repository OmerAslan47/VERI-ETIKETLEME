// Runs the real ffmpeg/ffprobe on a test signal: 6 s of a 440 Hz tone with silence at 1–2 s and 4–5 s.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { audioPeaks, detectSilences, exportSegments, fixedSegments, probeAudio, soundSegments, spectrogramPng } from './audio.js';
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
  assert.deepEqual(await probeAudio(tone), { durationSec: 6, sampleRate: 44100, channels: 1, codec: 'pcm_s16le', offsetSec: 0 });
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

test('the manifest gives each file its real length; a segment with no samples is not kept and numbers stay consecutive', { skip }, async () => {
  /** @param {string} dir */
  const manifestOf = (dir) => readFileSync(path.join(dir, 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  // The middle segment lies past the end of the 6 s tone: ffmpeg writes a WAV header with no samples and exits 0.
  const outDir = await createUniqueDir(path.join(root, 'empty-piece'));
  const result = await exportSegments({ input: tone, outDir, segments: [{ start: 0, end: 1 }, { start: 10, end: 11 }, { start: 2, end: 3 }], sampleRate: 16000, mono: true });
  assert.deepEqual(result, { written: 2, cancelled: false });
  assert.deepEqual(readdirSync(outDir), ['manifest.jsonl', 'segment_0001.wav', 'segment_0002.wav']);
  assert.deepEqual(manifestOf(outDir).map((m) => [m.audio_filepath, m.duration, m.source_offset]), [['segment_0001.wav', 1, 0], ['segment_0002.wav', 1, 2]]);
  // A cut seeks early and trims decoded samples, so AAC pieces put back together line up with the whole decoded sound (a
  // seek straight to each cut dropped the first AAC frame of every piece). AAC's noise substitution lets a decode that
  // starts at a seek differ a little in noisy bands (measured: at most 122); one sample off on this tone differs by > 1000.
  /** @param {string} file */
  const pcm = (file) => execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 's16le', '-'], { maxBuffer: 1 << 26 });
  const aac = path.join(root, 'tone.m4a');
  execFileSync('ffmpeg', ['-v', 'error', '-i', tone, '-c:a', 'aac', aac]);
  const aacDir = await createUniqueDir(path.join(root, 'aac'));
  await exportSegments({ input: aac, outDir: aacDir, segments: fixedSegments((await probeAudio(aac)).durationSec, 2), sampleRate: 0, mono: false });
  const pieces = manifestOf(aacDir);
  for (const m of pieces) assert.ok(Math.abs(m.duration - duration(path.join(aacDir, m.audio_filepath))) < 0.0006, JSON.stringify(m));
  const whole = pcm(aac), joined = Buffer.concat(pieces.map((m) => pcm(path.join(aacDir, m.audio_filepath))));
  assert.equal(joined.length, whole.length);
  let worst = 0;
  for (let i = 0; i < joined.length; i += 2) worst = Math.max(worst, Math.abs(joined.readInt16LE(i) - whole.readInt16LE(i)));
  assert.ok(worst < 500, `largest sample difference ${worst}`);
});

test('the first audio track is used, and a sound that starts late is found and cut on its own timeline', { skip }, async () => {
  // 6 s of video; track a:0 is a 1.2 s mono 16 kHz tone with a gap at 0.4–0.7 s that starts 3 s into the file;
  // track a:1 is 6 s of 5.1 silence at 48 kHz (ffmpeg's own pick without -map: it has the most channels).
  const file = path.join(root, 'late-sound.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=6', '-itsoffset', '3', '-f', 'lavfi', '-i',
    "aevalsrc='if(between(t,0.4,0.7),0,0.5*sin(2*PI*440*t))':s=16000:d=1.2", '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=5.1:d=6',
    '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p', file]);
  const info = await probeAudio(file);
  assert.ok(info.channels === 1 && info.sampleRate === 16000 && info.offsetSec > 2.5 && info.offsetSec <= 3, JSON.stringify(info));
  const silences = await detectSilences(file, { noiseDb: -40, minSilenceSec: 0.2, offsetSec: info.offsetSec });
  assert.ok(silences.length === 1 && silences[0].start > 0.3 && silences[0].start < 0.8, JSON.stringify(silences));
  const outDir = await createUniqueDir(path.join(root, 'late'));
  await exportSegments({ input: file, outDir, segments: [{ start: 0, end: info.durationSec }], sampleRate: 0, mono: false, offsetSec: info.offsetSec });
  const piece = path.join(outDir, 'segment_0001.wav');
  const format = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=sample_rate,channels', '-of', 'csv=p=0', piece], { encoding: 'utf8' });
  assert.equal(format.trim(), '16000,1');
  assert.ok(duration(piece) > 0.9, `duration ${duration(piece)}`);
  const [line] = readFileSync(path.join(outDir, 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(line.source_offset, Math.round(info.offsetSec * 1000) / 1000);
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

test('audioPeaks: silence is flat, the tone reaches its amplitude, one bucket per 10 ms', { skip }, async () => {
  const { min, max, rate } = await audioPeaks(tone, { rate: 100, sampleRate: 44100, durationSec: 6 });
  assert.equal(rate, 100);
  assert.equal(min.length, 600);
  const amp = Math.round(0.5 * 32767);
  for (const b of [10, 50, 250, 590]) assert.ok(max[b] > amp - 200 && min[b] < -(amp - 200), `bucket ${b} is tone`);
  for (const b of [105, 150, 195, 405, 495]) assert.ok(max[b] === 0 && min[b] === 0, `bucket ${b} is silent`);
});

test('spectrogramPng: a PNG of the asked window; aborting stops ffmpeg', { skip }, async () => {
  const png = await spectrogramPng(tone, { start: 0.5, end: 2.5, width: 200, height: 64, maxHz: 8000 });
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.readUInt32BE(16), 200); // IHDR width
  assert.equal(png.readUInt32BE(20), 64); // IHDR height
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(audioPeaks(tone, { rate: 100, sampleRate: 44100, durationSec: 6, signal: ac.signal }), { name: 'AbortError' });
});

test('spectrogramPng puts a tone at its frequency (0 Hz at the bottom, maxHz at the top)', { skip }, async () => {
  for (const height of [110, 220]) {
    const png = await spectrogramPng(tone, { start: 0, end: 1, width: 40, height, maxHz: 8000 });
    const gray = execFileSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { input: png });
    let bright = 0;
    for (let row = 0; row < height; row++) if (gray[row * 40 + 20] > gray[bright * 40 + 20]) bright = row;
    const want = (height - 1) * (1 - 440 / 8000);
    assert.ok(Math.abs(bright - want) <= 1.5, `440 Hz at row ${bright} of ${height}, want ${want}`);
  }
});
