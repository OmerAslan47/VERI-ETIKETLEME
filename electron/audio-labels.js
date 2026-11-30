// Audio labels for the audio editor (module `audio`; Electron-free, tests: audio-labels.test.js).
// One JSON next to each audio file (<file name>.json, e.g. talk.wav.json) holds the file's acoustic scene and its time
// regions in two lanes: `speech` (speaker turns with transcript, emotion and paralinguistic tags) and `event` (sound
// events). A region the editor cannot represent, and every unknown field of the file and of a region, is kept as read.
// Exports write each slot's common formats; pre-labels from a model hook are checked here too.
import { readdir, readFile, rename, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { comparePaths } from './labelme.js';

export const AUDIO_EXTENSIONS = ['.wav', '.mp3', '.flac', '.ogg', '.opus', '.m4a', '.aac', '.webm'];
export const AUDIO_TASKS = ['transcription', 'diarization', 'sound-event', 'acoustic-scene', 'paralinguistic'];
export const FORMAT = 'veri-etiketleme-audio';
const LANES = ['speech', 'event'];
const MAX_FILES = 100_000;
const MAX_REGIONS = 100_000;
const MAX_LABEL = 256;
const MAX_TEXT = 20_000;
const MAX_TAGS = 32;

/** @typedef {{ id: string, lane: 'speech' | 'event', start: number, end: number, label: string, text: string, emotion: string,
 *   tags: string[], source: 'manual' | 'auto', review: 'accepted' | 'pending', score?: number }} Region */
/** @typedef {{ stamp: number | null, duration: number, scene: string, regions: Region[] }} AudioEdit */

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v @returns {v is string} */
const isLabel = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= MAX_LABEL;
/** @param {unknown} v @returns {v is number} */
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const ms = (/** @type {number} */ x) => Math.round(x * 1000) / 1000;

/**
 * Audio files under dir and its subfolders, in natural order. `labeled`: its label file exists.
 * An unreadable subfolder is skipped; an unreadable dir throws AUDIO_FOLDER_UNREADABLE.
 * @param {string} dir
 */
export async function listAudio(dir, { limit = MAX_FILES } = {}) {
  /** @type {{ rel: string, file: string, labeled: boolean }[]} */
  const files = [];
  let truncated = false;
  /** @param {string} folder @param {string} rel */
  async function walk(folder, rel) {
    const entries = await readdir(folder, { withFileTypes: true });
    const names = new Set(entries.filter((e) => e.isFile()).map((e) => e.name.toLowerCase()));
    for (const e of entries) {
      if (!e.isFile() || !AUDIO_EXTENSIONS.includes(path.extname(e.name).toLowerCase())) continue;
      if (files.length >= limit) return void (truncated = true);
      files.push({ rel: rel ? `${rel}/${e.name}` : e.name, file: path.join(folder, e.name), labeled: names.has(`${e.name.toLowerCase()}.json`) });
    }
    for (const e of entries) {
      if (e.isDirectory() && !truncated) await walk(path.join(folder, e.name), rel ? `${rel}/${e.name}` : e.name).catch(() => {});
    }
  }
  try {
    await walk(dir, '');
  } catch {
    throw new Error('AUDIO_FOLDER_UNREADABLE');
  }
  files.sort((a, b) => comparePaths(a.rel, b.rel));
  return { files, truncated };
}

/** @param {string} audioFile */
const audioLabelPath = (audioFile) => `${audioFile}.json`;

/**
 * The editable form of a region, or null. Times are rounded to milliseconds and, with `duration`, cut to the file.
 * @param {unknown} r
 * @param {{ duration?: number, id?: string }} [options] `id` replaces the region's own (read, hook replies)
 * @returns {Region | null}
 */
function normalize(r, { duration, id } = {}) {
  if (!isRecord(r)) return null;
  const { lane, start, end, label, text = '', emotion = '', tags = [], source = 'manual', review = 'accepted', score } = r;
  const rid = id ?? r.id;
  if (typeof rid !== 'string' || !rid || rid.length > 64) return null;
  if ((lane !== 'speech' && lane !== 'event') || !isLabel(label) || !finite(start) || !finite(end)) return null;
  const s = ms(Math.max(0, start));
  const e = ms(duration ? Math.min(end, duration) : end);
  if (!(e > s)) return null;
  if (typeof text !== 'string' || text.length > MAX_TEXT || !(emotion === '' || isLabel(emotion))) return null;
  if (!Array.isArray(tags) || tags.length > MAX_TAGS || !tags.every(isLabel)) return null;
  if ((source !== 'manual' && source !== 'auto') || (review !== 'accepted' && review !== 'pending')) return null;
  if (score !== undefined && !(finite(score) && score >= 0 && score <= 1)) return null;
  return { id: rid, lane, start: s, end: e, label, text, emotion, tags: [...new Set(/** @type {string[]} */ (tags))], source, review, ...(score !== undefined ? { score } : {}) };
}

/**
 * Splits stored regions into editable ones (each with a unique id; a missing or repeated id gets r<n>) and the ones
 * kept as read. The same stored list always gives the same ids, so a save can find each region's stored fields.
 * A region that starts at or after `duration` (the sound got shorter) is kept, so it neither blocks a save nor is lost.
 * @param {unknown[]} stored
 * @param {number | undefined} duration
 */
function splitRegions(stored, duration) {
  /** @type {Region[]} */
  const regions = [];
  /** @type {Map<string, Record<string, unknown>>} */
  const byId = new Map();
  /** @type {unknown[]} */
  const kept = [];
  const seen = new Set(stored.map((r) => (isRecord(r) && typeof r.id === 'string' ? r.id : '')));
  const used = new Set();
  stored.forEach((raw, i) => {
    let id = isRecord(raw) && typeof raw.id === 'string' && raw.id && raw.id.length <= 64 && !used.has(raw.id) ? raw.id : `r${i + 1}`;
    if (!(isRecord(raw) && raw.id === id)) while (seen.has(id) || used.has(id)) id += '_';
    const region = normalize(raw, { id, duration });
    if (!region) return void kept.push(raw);
    used.add(id);
    regions.push(region);
    byId.set(id, /** @type {Record<string, unknown>} */ (raw));
  });
  return { regions, byId, kept };
}

/** @param {string} text */
function parseLabelFile(text) {
  let data;
  try {
    data = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new Error('LABEL_INVALID');
  }
  // A JSON of the same name written by another tool is not ours: it is shown read-only, never overwritten.
  if (!isRecord(data) || data.format !== FORMAT || !Array.isArray(data.regions)) throw new Error('LABEL_INVALID');
  return /** @type {Record<string, unknown> & { regions: unknown[] }} */ (data);
}

/** @param {string} file */
async function readCurrent(file) {
  try {
    // stat before reading: a change in between makes the stamp older than the text, so a save is refused, not lost.
    const mtime = (await stat(file)).mtimeMs;
    return { mtime, data: parseLabelFile(await readFile(file, 'utf8')) };
  } catch (err) {
    if (err instanceof Error && err.message === 'LABEL_INVALID') throw err;
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return { mtime: null, data: null };
    throw new Error('LABEL_UNREADABLE');
  }
}

/**
 * The label file of an audio file. `stamp`: its modification time (null: no file), passed back by a save so a file
 * changed elsewhere is not overwritten. `kept`: stored regions the editor leaves untouched. `duration`: as saved (null: none).
 * Regions are cut to `soundSec` (the probed length; default: the saved duration), as a save will cut them.
 * Throws LABEL_INVALID (not ours or not JSON) or LABEL_UNREADABLE.
 * @param {string} audioFile
 * @param {number} [soundSec]
 */
export async function readAudioLabels(audioFile, soundSec) {
  const { mtime, data } = await readCurrent(audioLabelPath(audioFile));
  if (!data) return { stamp: null, scene: '', regions: /** @type {Region[]} */ ([]), kept: 0, duration: null };
  const duration = finite(data.duration) && data.duration > 0 ? data.duration : null; // as written by the last save
  const { regions, kept } = splitRegions(data.regions, soundSec ?? duration ?? undefined);
  return { stamp: mtime, scene: isLabel(data.scene) ? data.scene : '', regions, kept: kept.length, duration };
}

/**
 * Checks a save request from the page. Throws AUDIO_BAD_REQUEST.
 * @param {unknown} value
 * @returns {AudioEdit}
 */
export function checkAudioEdit(value) {
  const bad = () => new Error('AUDIO_BAD_REQUEST');
  if (!isRecord(value)) throw bad();
  const { stamp, duration, scene, regions } = value;
  if (!(stamp === null || finite(stamp)) || !finite(duration) || duration <= 0 || !(scene === '' || isLabel(scene))) throw bad();
  if (!Array.isArray(regions) || regions.length > MAX_REGIONS) throw bad();
  const ids = new Set();
  // Array.from visits the holes of a sparse array, so a hole fails the check.
  const checked = Array.from(regions, (r) => {
    const region = normalize(r, { duration });
    if (!region || ids.has(region.id)) throw bad();
    ids.add(region.id);
    return region;
  });
  return { stamp, duration, scene, regions: checked };
}

/**
 * Writes the editor's scene and regions into the audio file's label file. The file is read again: if it changed
 * since `stamp` (or appeared, or was removed), nothing is written (LABEL_CONFLICT). A region keeps the unknown fields
 * it was stored with; the kept regions follow unchanged. No file is created for an audio file without labels.
 * Written through a temporary file and a rename. Returns the new stamp.
 * @param {string} audioFile
 * @param {AudioEdit} edit checked by checkAudioEdit
 */
export async function writeAudioLabels(audioFile, edit) {
  const file = audioLabelPath(audioFile);
  const { mtime, data } = await readCurrent(file).catch((err) => {
    throw err.message === 'LABEL_INVALID' ? err : new Error('LABEL_SAVE_FAILED');
  });
  if (mtime !== edit.stamp) throw new Error('LABEL_CONFLICT');
  const { byId, kept } = data ? splitRegions(data.regions, edit.duration) : { byId: new Map(), kept: [] };
  const regions = [...edit.regions.map((r) => ({ ...byId.get(r.id), ...r })), ...kept];
  if (!data && regions.length === 0 && !edit.scene) return { stamp: null };
  const out = { ...data, format: FORMAT, version: 1, audio: path.basename(audioFile), duration: ms(edit.duration), scene: edit.scene || null, regions };
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
    await rename(tmp, file);
    return { stamp: (await stat(file)).mtimeMs };
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    throw new Error('LABEL_SAVE_FAILED');
  }
}

/** Labels used across a folder's label files (first `limit` labeled files), for the editor's pick lists. */
export async function folderVocabulary(/** @type {{ file: string, labeled: boolean }[]} */ files, limit = 5000) {
  /** @type {Record<'speech' | 'event' | 'scene' | 'emotion' | 'tags', Set<string>>} */
  const v = { speech: new Set(), event: new Set(), scene: new Set(), emotion: new Set(), tags: new Set() };
  for (const { file } of files.filter((f) => f.labeled).slice(0, limit)) {
    const read = await readAudioLabels(file).catch(() => null);
    if (!read) continue;
    if (read.scene) v.scene.add(read.scene);
    for (const r of read.regions) {
      v[r.lane].add(r.label);
      if (r.emotion) v.emotion.add(r.emotion);
      r.tags.forEach((t) => v.tags.add(t));
    }
  }
  return Object.fromEntries(Object.entries(v).map(([k, set]) => [k, [...set].sort((a, b) => a.localeCompare(b))]));
}

// ---------- Model hooks (contract: CODE_MAP.md "Ses etiketleme") ----------

/**
 * A hook's info for audio: schemaVersion 1, modelId, modelVersion, optional runtime, tasks ⊆ AUDIO_TASKS.
 * Error reply -> HOOK_ERROR:<message>; anything else malformed -> HOOK_INVALID_RESPONSE.
 * @param {unknown} value
 */
export function validateAudioInfo(value) {
  if (isRecord(value) && value.schemaVersion === 1 && typeof value.error === 'string') throw new Error(`HOOK_ERROR:${value.error.slice(0, 300)}`);
  const invalid = () => new Error('HOOK_INVALID_RESPONSE');
  if (!isRecord(value) || value.schemaVersion !== 1 || !isLabel(value.modelId) || !isLabel(value.modelVersion)) throw invalid();
  const { tasks, runtime } = value;
  if (!Array.isArray(tasks) || tasks.length === 0 || !tasks.every((t) => AUDIO_TASKS.includes(t)) || new Set(tasks).size !== tasks.length) throw invalid();
  if (runtime !== undefined && runtime !== null && !isLabel(runtime)) throw invalid();
  return { schemaVersion: 1, modelId: value.modelId.trim(), modelVersion: value.modelVersion.trim(), ...(runtime ? { runtime: String(runtime).trim() } : {}), tasks: /** @type {string[]} */ (tasks) };
}

/**
 * Checks a hook's predict reply: { schemaVersion: 1, modelId, modelVersion, regions: [{ lane, start, end, label, text?,
 * emotion?, tags?, score? }], scene? }. Regions are cut to the file and marked source auto, review pending; a region
 * that fails the checks is counted in `dropped`. The page gives them ids.
 * @param {unknown} reply
 * @param {{ modelId: string, modelVersion: string }} info
 * @param {number} duration
 */
export function checkAudioPrediction(reply, info, duration) {
  if (isRecord(reply) && reply.schemaVersion === 1 && typeof reply.error === 'string') throw new Error(`HOOK_ERROR:${reply.error.slice(0, 300)}`);
  const same = (/** @type {unknown} */ v, /** @type {string} */ want) => typeof v === 'string' && v.trim() === want; // info was trimmed
  if (!isRecord(reply) || reply.schemaVersion !== 1 || !same(reply.modelId, info.modelId) || !same(reply.modelVersion, info.modelVersion)) throw new Error('HOOK_INVALID_RESPONSE');
  const { regions = [], scene } = reply;
  if (!Array.isArray(regions) || regions.length > MAX_REGIONS || !(scene === undefined || scene === null || isLabel(scene))) throw new Error('HOOK_INVALID_RESPONSE');
  const kept = [];
  for (const r of regions) {
    const region = normalize(isRecord(r) ? { ...r, source: 'auto', review: 'pending' } : r, { duration, id: 'x' });
    if (region) kept.push((({ id, ...rest }) => rest)(region));
  }
  return { regions: kept, scene: scene ?? '', dropped: regions.length - kept.length };
}

// ---------- Playback ----------

/** @type {Record<string, string>} */
export const AUDIO_MIME = {
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg',
  '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.webm': 'audio/webm',
};

/**
 * The bytes a `Range: bytes=a-b` header asks of a file of `size` bytes: null for the whole file (no header, or a form
 * this server does not split, such as several ranges), 'unsatisfiable', or { start, end } (inclusive).
 * @param {string | null} header
 * @param {number} size
 */
export function byteRange(header, size) {
  const m = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!m || (m[1] === '' && m[2] === '')) return null;
  const start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  const end = m[1] === '' || m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start > end || start >= size) return 'unsatisfiable';
  return { start, end };
}

// ---------- Exports ----------

/** @typedef {{ rel: string, file: string, duration: number, scene: string, regions: Region[] }} ExportItem */

const fmt = (/** @type {number} */ x) => x.toFixed(3);
const oneLine = (/** @type {string} */ s) => s.replace(/\s+/g, ' ').trim();
const token = (/** @type {string} */ s) => oneLine(s).replace(/ /g, '_');
/** RTTM/UEM file id: the path without its extension, without whitespace. @param {string} rel */
const uri = (rel) => token(rel.slice(0, rel.length - path.extname(rel).length));
const csvCell = (/** @type {string} */ s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const xml = (/** @type {string} */ s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const vttText = (/** @type {string} */ s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** hh:mm:ss.ttt @param {number} sec */
function clock(sec) {
  const total = Math.round(sec * 1000);
  const h = Math.floor(total / 3_600_000), m = Math.floor(total / 60_000) % 60, s = Math.floor(total / 1000) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(total % 1000).padStart(3, '0')}`;
}
const byStart = (/** @type {Region} */ a, /** @type {Region} */ b) => a.start - b.start || a.end - b.end;
/** Gives each name once: a repeat gets _2, _3 … (compared without case, as Windows file names are). */
function namer() {
  const taken = new Set();
  return (/** @type {string} */ name) => {
    let out = name;
    for (let n = 2; taken.has(out.toLowerCase()); n++) out = `${name}_${n}`;
    taken.add(out.toLowerCase());
    return out;
  };
}

/**
 * The Label Studio labeling config matching the export: speakers and events as <Labels> on one <Audio>, transcript,
 * emotion and tags per speech region, the scene for the whole file. Controls without values are left out.
 * @param {Record<'speech' | 'event' | 'scene' | 'emotion' | 'tags', string[]>} v
 */
export function labelStudioConfig(v) {
  const list = (/** @type {string} */ tag, /** @type {string} */ item, /** @type {string[]} */ values, /** @type {string} */ attrs) =>
    values.length ? [`  <${tag} ${attrs}>`, ...values.map((x) => `    <${item} value="${xml(x)}"/>`), `  </${tag}>`] : [];
  return [
    '<View>',
    '  <Audio name="audio" value="$audio" hotkey="space"/>',
    ...list('Labels', 'Label', v.speech, 'name="speaker" toName="audio"'),
    ...list('Labels', 'Label', v.event, 'name="event" toName="audio"'),
    ...(v.speech.length ? ['  <TextArea name="transcription" toName="audio" perRegion="true" whenTagName="speaker" editable="true" rows="2"/>'] : []),
    ...list('Choices', 'Choice', v.speech.length ? v.emotion : [], 'name="emotion" toName="audio" perRegion="true" whenTagName="speaker" choice="single"'),
    ...list('Choices', 'Choice', v.speech.length ? v.tags : [], 'name="tags" toName="audio" perRegion="true" whenTagName="speaker" choice="multiple"'),
    ...list('Choices', 'Choice', v.scene, 'name="scene" toName="audio" choice="single"'),
    '</View>',
    '',
  ].join('\n');
}

/**
 * One Label Studio task per audio file. Accepted regions go to `annotations`, pending pre-labels to `predictions`,
 * as Label Studio itself keeps them. A region is one result per control sharing the region id.
 * @param {ExportItem} item
 */
function labelStudioTask(item) {
  const toResults = (/** @type {Region[]} */ regions, withScene = false) => {
    const original_length = item.duration;
    const base = { to_name: 'audio', original_length };
    const out = [];
    for (const r of regions) {
      const value = { start: r.start, end: r.end, channel: 0 };
      if (r.lane === 'event') {
        out.push({ id: r.id, from_name: 'event', type: 'labels', ...base, value: { ...value, labels: [r.label] } });
        continue;
      }
      out.push({ id: r.id, from_name: 'speaker', type: 'labels', ...base, value: { ...value, labels: [r.label] } });
      if (r.text.trim()) out.push({ id: r.id, from_name: 'transcription', type: 'textarea', ...base, value: { ...value, text: [r.text] } });
      if (r.emotion) out.push({ id: r.id, from_name: 'emotion', type: 'choices', ...base, value: { ...value, choices: [r.emotion] } });
      if (r.tags.length) out.push({ id: r.id, from_name: 'tags', type: 'choices', ...base, value: { ...value, choices: r.tags } });
    }
    if (withScene && item.scene) out.push({ id: 'scene', from_name: 'scene', to_name: 'audio', type: 'choices', value: { choices: [item.scene] } });
    return out;
  };
  const accepted = item.regions.filter((r) => r.review === 'accepted');
  const pending = item.regions.filter((r) => r.review === 'pending');
  return {
    data: { audio: item.rel },
    annotations: [{ result: toResults(accepted, true) }],
    ...(pending.length ? { predictions: [{ model_version: 'pre-label', result: toResults(pending) }] } : {}),
  };
}

/**
 * Writes every format into outDir (created by the caller): Label Studio JSON and config, RTTM + UEM (diarization),
 * NeMo ASR manifest, DCASE event TSV, scene TSV, a CSV of all regions, and per file WebVTT (transcripts with speakers)
 * and Audacity label tracks. Pending pre-labels are left out of every format except Label Studio's predictions.
 * A format with no rows is not written. Returns the written paths (relative to outDir) and counts.
 * @param {ExportItem[]} items
 * @param {string} outDir
 */
export async function exportAudioLabels(items, outDir) {
  const vocab = { speech: new Set(), event: new Set(), scene: new Set(), emotion: new Set(), tags: new Set() };
  const rttm = [], uem = [], nemo = [], events = [], scenes = [], csv = [];
  /** @type {[string, string][]} */
  const perFile = [];
  let pending = 0;
  // talk.wav and talk.mp3 share the RTTM id "talk"; a/b.wav and a__b.wav share a flat name: repeats get a suffix.
  const [fileId, flatName] = [namer(), namer()];
  for (const item of items) {
    const id = fileId(uri(item.rel));
    const flat = flatName(item.rel.replace(/[\\/]/g, '__'));
    const regions = item.regions.filter((r) => r.review === 'accepted').sort(byStart);
    pending += item.regions.length - regions.length;
    for (const r of item.regions) {
      vocab[r.lane].add(r.label);
      if (r.emotion) vocab.emotion.add(r.emotion);
      r.tags.forEach((t) => vocab.tags.add(t));
    }
    if (item.scene) {
      vocab.scene.add(item.scene);
      scenes.push(`${item.rel}\t${oneLine(item.scene)}`);
    }
    const speech = regions.filter((r) => r.lane === 'speech');
    if (speech.length) uem.push(`${id} 1 ${fmt(0)} ${fmt(item.duration)}`);
    const cues = [], tracks = [];
    for (const r of regions) {
      csv.push([item.rel, r.lane, fmt(r.start), fmt(r.end), r.label, r.text, r.emotion, r.tags.join(';'), r.source].map(csvCell).join(','));
      const text = oneLine(r.text);
      tracks.push(`${r.start.toFixed(6)}\t${r.end.toFixed(6)}\t${oneLine(r.label)}${text ? `: ${text}` : ''}`);
      if (r.lane === 'event') {
        events.push(`${item.rel}\t${fmt(r.start)}\t${fmt(r.end)}\t${oneLine(r.label)}`);
        continue;
      }
      rttm.push(`SPEAKER ${id} 1 ${fmt(r.start)} ${fmt(r.end - r.start)} <NA> <NA> ${token(r.label)} <NA> <NA>`);
      if (!text) continue;
      nemo.push(JSON.stringify({ audio_filepath: item.file, offset: r.start, duration: ms(r.end - r.start), text }));
      cues.push(`${clock(r.start)} --> ${clock(r.end)}\n<v ${vttText(oneLine(r.label))}>${vttText(text)}`);
    }
    if (cues.length) perFile.push([`subtitles/${flat}.vtt`, `WEBVTT\n\n${cues.join('\n\n')}\n`]);
    if (tracks.length) perFile.push([`audacity/${flat}.txt`, `${tracks.join('\n')}\n`]);
  }
  const sorted = Object.fromEntries(Object.entries(vocab).map(([k, set]) => [k, [...set].sort((a, b) => a.localeCompare(b))]));
  /** @type {[string, string][]} */
  const files = [
    ['labelstudio.json', `${JSON.stringify(items.map(labelStudioTask), null, 2)}\n`],
    ['labelstudio-config.xml', labelStudioConfig(/** @type {any} */ (sorted))],
    ...(/** @type {[string, string[], string?][]} */ ([
      ['diarization.rttm', rttm],
      ['diarization.uem', uem],
      ['asr_manifest.jsonl', nemo],
      ['events.tsv', events, 'filename\tonset\toffset\tevent_label'],
      ['scenes.tsv', scenes, 'filename\tscene_label'],
      ['regions.csv', csv, 'file,lane,start,end,label,text,emotion,tags,source'],
    ]).filter(([, rows]) => rows.length).map(([name, rows, head]) => /** @type {[string, string]} */ ([name, `${[...(head ? [head] : []), ...rows].join('\n')}\n`]))),
    ...perFile,
  ];
  for (const [name, text] of files) {
    await mkdir(path.dirname(path.join(outDir, name)), { recursive: true });
    await writeFile(path.join(outDir, name), text, 'utf8');
  }
  const regions = items.reduce((n, i) => n + i.regions.length, 0);
  return { written: files.map(([name]) => name), files: items.length, regions: regions - pending, pending };
}
