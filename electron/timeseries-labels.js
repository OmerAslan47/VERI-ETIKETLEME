// Time-series sidecar labels, model hook contract, and exporters (Electron-free, tests: timeseries-labels.test.js).
// Sidecar path: <data file full name>.json (e.g. imu_01.csv.json), format "veri-etiketleme-timeseries", version 1.
// Safety rules mirror audio-labels.js: foreign JSON is read-only (LABEL_INVALID), re-read before write (LABEL_CONFLICT),
// unknown top-level and region fields plus out-of-range/unrepresentable regions are preserved, no file is created for
// unlabeled data, and writes use temp file + atomic rename.
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { comparePaths } from './labelme.js';
import {
  INDEX_COLUMN,
  TS_EXTENSIONS,
  classifyNumericTime,
  detectDelimiter,
  parseCsvLine,
  parseTimeValue,
  streamLines,
} from './timeseries.js';

export const FORMAT = 'veri-etiketleme-timeseries';
export const TS_TASKS = ['segment', 'point', 'anomaly', 'classification'];

const MAX_FILES = 100_000;
const MAX_REGIONS = 100_000;
const MAX_LABEL = 256;
const MAX_NOTE = 20_000;
const MAX_CHANNELS = 1024;
const DETAIL_MAX = 300;

/** @typedef {'segment' | 'point'} TsRegionKind */
/** @typedef {'epoch_ms' | 'seconds' | 'index'} TsTimeMode */
/** @typedef {{ column: string, mode: TsTimeMode, timezone: string, start: number, end: number, samples: number }} TsTimeAxis */
/** @typedef {{
 *   id: string,
 *   kind: TsRegionKind,
 *   start: number,
 *   end: number,
 *   label: string,
 *   channels: string[],
 *   note: string,
 *   source: 'manual' | 'auto',
 *   review: 'accepted' | 'pending',
 *   score?: number,
 * }} TsRegion */
/** @typedef {{
 *   stamp: number | null,
 *   timeAxis: TsTimeAxis,
 *   seriesLabel: string | null,
 *   regions: TsRegion[],
 * }} TsEdit */
/** @typedef {{
 *   rel: string,
 *   file: string,
 *   timeAxis: TsTimeAxis,
 *   channels: string[],
 *   seriesLabel: string | null,
 *   regions: TsRegion[],
 * }} TsExportItem */

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v @returns {v is string} */
const isLabel = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= MAX_LABEL;
/** @param {unknown} v @returns {v is number} */
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
/** @param {string} s */
const cutDetail = (s) => s.replace(/[\r\n]+/g, ' ').trim().slice(0, DETAIL_MAX);

/**
 * Walks dir and subfolders for time-series files in natural order.
 * Unreadable subfolders are skipped; unreadable root throws TS_FOLDER_UNREADABLE.
 * @param {string} dir
 * @param {{ limit?: number }} [options]
 */
export async function listTimeSeries(dir, { limit = MAX_FILES } = {}) {
  /** @type {{ rel: string, file: string, labeled: boolean }[]} */
  const files = [];
  let truncated = false;
  /** @param {string} folder @param {string} rel */
  async function walk(folder, rel) {
    const entries = await readdir(folder, { withFileTypes: true });
    const names = new Set(entries.filter((e) => e.isFile()).map((e) => e.name.toLowerCase()));
    for (const e of entries) {
      if (!e.isFile() || !TS_EXTENSIONS.includes(path.extname(e.name).toLowerCase())) continue;
      if (files.length >= limit) return void (truncated = true);
      files.push({
        rel: rel ? `${rel}/${e.name}` : e.name,
        file: path.join(folder, e.name),
        labeled: names.has(`${e.name.toLowerCase()}.json`),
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
    throw new Error('TS_FOLDER_UNREADABLE');
  }
  files.sort((a, b) => comparePaths(a.rel, b.rel));
  return { files, truncated };
}

/** @param {string} dataFile */
export const tsLabelPath = (dataFile) => `${dataFile}.json`;

/**
 * Normalizes one region against an optional [minT, maxT] time range. Returns null if invalid or completely out of range.
 * @param {unknown} r
 * @param {{ range?: { start: number, end: number }, id?: string }} [options]
 * @returns {TsRegion | null}
 */
function normalizeRegion(r, { range, id } = {}) {
  if (!isRecord(r)) return null;
  const {
    kind,
    start,
    end,
    label,
    channels = [],
    note = '',
    source = 'manual',
    review = 'accepted',
    score,
  } = r;
  const rid = id ?? r.id;
  if (typeof rid !== 'string' || !rid || rid.length > 64) return null;
  if ((kind !== 'segment' && kind !== 'point') || !isLabel(label)) return null;
  if (!finite(start)) return null;
  const rawEnd = kind === 'point' && end === undefined ? start : end;
  if (!finite(rawEnd)) return null;

  let s = start;
  let e = kind === 'point' ? start : rawEnd;
  if (kind === 'point' && rawEnd !== start) return null;
  if (kind === 'segment' && !(e > s)) return null;

  if (range) {
    if (kind === 'point') {
      if (s < range.start || s > range.end) return null;
    } else {
      // Completely out-of-range segments are kept untouched rather than dropped or mangled.
      if (e <= range.start || s >= range.end) return null;
      s = Math.max(range.start, s);
      e = Math.min(range.end, e);
      if (!(e > s)) return null;
    }
  }

  if (!Array.isArray(channels) || channels.length > MAX_CHANNELS || !channels.every(isLabel)) return null;
  if (typeof note !== 'string' || note.length > MAX_NOTE) return null;
  if ((source !== 'manual' && source !== 'auto') || (review !== 'accepted' && review !== 'pending')) return null;
  if (score !== undefined && !(finite(score) && score >= 0 && score <= 1)) return null;

  return {
    id: rid,
    kind,
    start: s,
    end: e,
    label: label.trim(),
    channels: [...new Set(/** @type {string[]} */ (channels).map((c) => c.trim()))],
    note,
    source,
    review,
    ...(score !== undefined ? { score } : {}),
  };
}

/**
 * Splits stored regions into editable ones (unique stable ids, preserving raw fields in byId) and kept ones
 * (unrepresentable or out-of-range regions preserved verbatim on save).
 * @param {unknown[]} stored
 * @param {{ start: number, end: number } | undefined} range
 */
function splitRegions(stored, range) {
  /** @type {TsRegion[]} */
  const regions = [];
  /** @type {Map<string, Record<string, unknown>>} */
  const byId = new Map();
  /** @type {unknown[]} */
  const kept = [];
  /** @type {string[]} */
  const reserved = [];

  const seen = new Set(stored.map((r) => (isRecord(r) && typeof r.id === 'string' ? r.id : '')));
  const used = new Set();

  stored.forEach((raw, i) => {
    let id =
      isRecord(raw) && typeof raw.id === 'string' && raw.id && raw.id.length <= 64 && !used.has(raw.id)
        ? raw.id
        : `r${i + 1}`;
    if (!(isRecord(raw) && raw.id === id)) {
      while (seen.has(id) || used.has(id)) id += '_';
    }
    const region = normalizeRegion(raw, { id, range });
    if (!region) {
      kept.push(raw);
      if (isRecord(raw) && typeof raw.id === 'string' && raw.id) reserved.push(raw.id);
      return;
    }
    used.add(id);
    regions.push(region);
    byId.set(id, /** @type {Record<string, unknown>} */ (raw));
  });
  return { regions, byId, kept, reserved };
}

/** @param {string} text */
function parseLabelFile(text) {
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('LABEL_INVALID');
  }
  if (!isRecord(data) || data.format !== FORMAT || !Array.isArray(data.regions)) {
    throw new Error('LABEL_INVALID');
  }
  return /** @type {Record<string, unknown> & { regions: unknown[] }} */ (data);
}

/** @param {string} file */
async function readCurrent(file) {
  try {
    // stat before reading so a concurrent modification produces a stamp mismatch on write.
    const mtime = (await stat(file)).mtimeMs;
    return { mtime, data: parseLabelFile(await readFile(file, 'utf8')) };
  } catch (err) {
    if (err instanceof Error && err.message === 'LABEL_INVALID') throw err;
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return { mtime: null, data: null };
    throw new Error('LABEL_UNREADABLE');
  }
}

/**
 * Parses stored timeAxis if present and well-formed, otherwise returns null.
 * @param {unknown} raw
 * @returns {TsTimeAxis | null}
 */
function parseStoredTimeAxis(raw) {
  if (!isRecord(raw)) return null;
  const { column, mode, timezone = '', start, end, samples } = raw;
  if (typeof column !== 'string' || !column) return null;
  if (mode !== 'epoch_ms' && mode !== 'seconds' && mode !== 'index') return null;
  if (typeof timezone !== 'string') return null;
  if (!finite(start) || !finite(end) || !Number.isInteger(samples) || Number(samples) < 0) return null;
  return { column, mode, timezone, start, end, samples: Number(samples) };
}

/**
 * Reads a time-series data file's sidecar JSON.
 * Throws LABEL_INVALID (foreign/broken JSON) or LABEL_UNREADABLE.
 * @param {string} dataFile
 * @param {{ start: number, end: number }} [range]
 */
export async function readTsLabels(dataFile, range) {
  const { mtime, data } = await readCurrent(tsLabelPath(dataFile));
  if (!data) {
    return {
      stamp: null,
      seriesLabel: /** @type {string | null} */ (null),
      regions: /** @type {TsRegion[]} */ ([]),
      kept: 0,
      reserved: /** @type {string[]} */ ([]),
      timeAxis: /** @type {TsTimeAxis | null} */ (null),
    };
  }
  const storedAxis = parseStoredTimeAxis(data.timeAxis);
  const effectiveRange = range ?? (storedAxis ? { start: storedAxis.start, end: storedAxis.end } : undefined);
  const { regions, kept, reserved } = splitRegions(data.regions, effectiveRange);
  const seriesLabel = isLabel(data.seriesLabel) ? data.seriesLabel.trim() : null;
  return {
    stamp: mtime,
    seriesLabel,
    regions,
    kept: kept.length,
    reserved,
    timeAxis: storedAxis,
  };
}

/**
 * Validates a save payload from the renderer. Throws TS_BAD_REQUEST on invalid data.
 * @param {unknown} value
 * @param {TsTimeAxis} timeAxis authoritative timeAxis from the main process
 * @returns {TsEdit}
 */
export function checkTsEdit(value, timeAxis) {
  const bad = () => new Error('TS_BAD_REQUEST');
  if (!isRecord(value)) throw bad();
  const { stamp, seriesLabel, regions } = value;
  if (!(stamp === null || finite(stamp))) throw bad();
  if (!(seriesLabel === null || seriesLabel === '' || isLabel(seriesLabel))) throw bad();
  if (!Array.isArray(regions) || regions.length > MAX_REGIONS) throw bad();
  const range = { start: timeAxis.start, end: timeAxis.end };
  const ids = new Set();
  const checked = Array.from(regions, (r) => {
    const region = normalizeRegion(r, { range });
    if (!region || ids.has(region.id)) throw bad();
    ids.add(region.id);
    return region;
  });
  return {
    stamp,
    timeAxis,
    seriesLabel: typeof seriesLabel === 'string' && seriesLabel.trim() ? seriesLabel.trim() : null,
    regions: checked,
  };
}

/**
 * Writes time-series labels atomically (temp + rename) after re-reading and verifying stamp (LABEL_CONFLICT).
 * Preserves unknown top-level and region fields and out-of-range/unrepresentable regions.
 * Never creates a file for unlabeled data.
 * @param {string} dataFile
 * @param {TsEdit} edit validated by checkTsEdit
 */
export async function writeTsLabels(dataFile, edit) {
  const file = tsLabelPath(dataFile);
  const { mtime, data } = await readCurrent(file).catch((err) => {
    throw err.message === 'LABEL_INVALID' ? err : new Error('LABEL_SAVE_FAILED');
  });
  if (mtime !== edit.stamp) throw new Error('LABEL_CONFLICT');

  const range = { start: edit.timeAxis.start, end: edit.timeAxis.end };
  const { byId, kept } = data ? splitRegions(data.regions, range) : { byId: new Map(), kept: [] };
  const mergedRegions = [...edit.regions.map((r) => ({ ...byId.get(r.id), ...r })), ...kept];

  if (!data && mergedRegions.length === 0 && !edit.seriesLabel) {
    return { stamp: null };
  }

  const out = {
    ...data,
    format: FORMAT,
    version: 1,
    file: path.basename(dataFile),
    timeAxis: edit.timeAxis,
    seriesLabel: edit.seriesLabel,
    regions: mergedRegions,
  };

  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
    await rename(tmp, file);
    return { stamp: (await stat(file)).mtimeMs };
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    throw new Error('LABEL_SAVE_FAILED');
  }
}

/**
 * Collects unique region labels and series classes across labeled files in a folder.
 * @param {{ file: string, labeled: boolean }[]} files
 * @param {number} [limit]
 */
export async function folderVocabulary(files, limit = 5000) {
  const labels = new Set();
  const seriesLabels = new Set();
  for (const { file } of files.filter((f) => f.labeled).slice(0, limit)) {
    const read = await readTsLabels(file).catch(() => null);
    if (!read) continue;
    if (read.seriesLabel) seriesLabels.add(read.seriesLabel);
    for (const r of read.regions) labels.add(r.label);
  }
  return {
    labels: [...labels].sort((a, b) => a.localeCompare(b)),
    seriesLabels: [...seriesLabels].sort((a, b) => a.localeCompare(b)),
  };
}

// ---------- Model Hook Contract (report 6.4) ----------

/**
 * Validates hook /info reply for time-series:
 * { schemaVersion: 1, modelId, modelVersion, runtime?, tasks ⊆ ['segment','point','anomaly','classification'] (non-empty) }.
 * @param {unknown} value
 */
export function validateTsInfo(value) {
  if (isRecord(value) && value.schemaVersion === 1 && typeof value.error === 'string') {
    throw new Error(`HOOK_ERROR:${cutDetail(value.error)}`);
  }
  const invalid = () => new Error('HOOK_INVALID_RESPONSE');
  if (!isRecord(value) || value.schemaVersion !== 1 || !isLabel(value.modelId) || !isLabel(value.modelVersion)) {
    throw invalid();
  }
  const { tasks, runtime } = value;
  if (
    !Array.isArray(tasks) ||
    tasks.length === 0 ||
    !tasks.every((t) => typeof t === 'string' && TS_TASKS.includes(t)) ||
    new Set(tasks).size !== tasks.length
  ) {
    throw invalid();
  }
  if (runtime !== undefined && runtime !== null && !isLabel(runtime)) throw invalid();
  return {
    schemaVersion: /** @type {const} */ (1),
    modelId: value.modelId.trim(),
    modelVersion: value.modelVersion.trim(),
    ...(runtime ? { runtime: String(runtime).trim() } : {}),
    tasks: /** @type {('segment' | 'point' | 'anomaly' | 'classification')[]} */ (tasks),
  };
}

/**
 * Validates hook /predict reply:
 * { schemaVersion: 1, modelId, modelVersion, regions: [...], seriesLabel?: string | null }.
 * Valid regions become source: 'auto', review: 'pending'; invalid/out-of-range ones are dropped and counted.
 * @param {unknown} reply
 * @param {{ modelId: string, modelVersion: string }} info
 * @param {{ start: number, end: number }} range
 */
export function checkTsPrediction(reply, info, range) {
  if (isRecord(reply) && reply.schemaVersion === 1 && typeof reply.error === 'string') {
    throw new Error(`HOOK_ERROR:${cutDetail(reply.error)}`);
  }
  const same = (/** @type {unknown} */ v, /** @type {string} */ want) => typeof v === 'string' && v.trim() === want;
  if (
    !isRecord(reply) ||
    reply.schemaVersion !== 1 ||
    !same(reply.modelId, info.modelId) ||
    !same(reply.modelVersion, info.modelVersion)
  ) {
    throw new Error('HOOK_INVALID_RESPONSE');
  }
  const { regions = [], seriesLabel } = reply;
  if (
    !Array.isArray(regions) ||
    regions.length > MAX_REGIONS ||
    !(seriesLabel === undefined || seriesLabel === null || seriesLabel === '' || isLabel(seriesLabel))
  ) {
    throw new Error('HOOK_INVALID_RESPONSE');
  }

  /** @type {Omit<TsRegion, 'id'>[]} */
  const kept = [];
  for (const r of regions) {
    const candidate = isRecord(r)
      ? {
          ...r,
          end: r.kind === 'point' && r.end === undefined ? r.start : r.end,
          source: 'auto',
          review: 'pending',
        }
      : r;
    const region = normalizeRegion(candidate, { range, id: 'x' });
    if (region) {
      const { id: _ignored, ...rest } = region;
      kept.push(rest);
    }
  }

  return {
    regions: kept,
    seriesLabel: typeof seriesLabel === 'string' && seriesLabel.trim() ? seriesLabel.trim() : null,
    dropped: regions.length - kept.length,
  };
}

// ---------- Exports (segments.csv, <flat>_labeled.csv, labelstudio.json + labelstudio-config.xml) ----------

const csvCell = (/** @type {string} */ s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const xmlEsc = (/** @type {string} */ s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const byStart = (/** @type {TsRegion} */ a, /** @type {TsRegion} */ b) => a.start - b.start || a.end - b.end;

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
 * Formats a timestamp for segments.csv: ISO-8601 UTC for epoch_ms, plain number for seconds/index.
 * @param {number} value
 * @param {TsTimeMode} mode
 */
function formatSegmentTime(value, mode) {
  if (mode === 'epoch_ms') return new Date(value).toISOString();
  return String(value);
}

/**
 * Builds Label Studio XML config: <TimeSeries> with one <Channel> per column + <TimeSeriesLabels>,
 * and optional <Choices name="series_label"> when any exported file has a seriesLabel.
 * @param {{ channels: string[], labels: string[], seriesLabels: string[], timeColumn: string }} spec
 */
export function labelStudioTsConfig({ channels, labels, seriesLabels, timeColumn }) {
  const chList = channels.length > 0 ? channels : ['value'];
  const lblList = labels.length > 0 ? labels : [];
  const timeAttr = timeColumn && timeColumn !== INDEX_COLUMN ? ` timeColumn="${xmlEsc(timeColumn)}"` : '';
  const lines = ['<View>'];
  if (lblList.length > 0) {
    lines.push('  <TimeSeriesLabels name="label" toName="ts">');
    for (const lbl of lblList) lines.push(`    <Label value="${xmlEsc(lbl)}"/>`);
    lines.push('  </TimeSeriesLabels>');
  }
  lines.push(`  <TimeSeries name="ts" valueType="url" value="$csv"${timeAttr}>`);
  for (const ch of chList) lines.push(`    <Channel column="${xmlEsc(ch)}"/>`);
  lines.push('  </TimeSeries>');
  if (seriesLabels.length > 0) {
    lines.push('  <Choices name="series_label" toName="ts" choice="single">');
    for (const cls of seriesLabels) lines.push(`    <Choice value="${xmlEsc(cls)}"/>`);
    lines.push('  </Choices>');
  }
  lines.push('</View>', '');
  return lines.join('\n');
}

/**
 * One Label Studio task per exported time-series file.
 * Accepted regions -> annotations, pending -> predictions; start/end are numeric (SDK-valid).
 * @param {TsExportItem} item
 */
function labelStudioTsTask(item) {
  /** @param {TsRegion[]} regions @param {boolean} withSeriesLabel */
  const toResults = (regions, withSeriesLabel) => {
    const out = [];
    for (const r of regions) {
      out.push({
        id: r.id,
        from_name: 'label',
        to_name: 'ts',
        type: 'timeserieslabels',
        value: {
          start: r.start,
          end: r.kind === 'point' ? r.start : r.end,
          instant: r.kind === 'point',
          timeserieslabels: [r.label],
        },
      });
    }
    if (withSeriesLabel && item.seriesLabel) {
      out.push({
        id: 'series_label',
        from_name: 'series_label',
        to_name: 'ts',
        type: 'choices',
        value: { choices: [item.seriesLabel] },
      });
    }
    return out;
  };
  const accepted = item.regions.filter((r) => r.review === 'accepted').sort(byStart);
  const pending = item.regions.filter((r) => r.review === 'pending').sort(byStart);
  return {
    data: { csv: item.rel },
    annotations: [{ result: toResults(accepted, true) }],
    ...(pending.length > 0 ? { predictions: [{ model_version: 'pre-label', result: toResults(pending, false) }] } : {}),
  };
}

/**
 * Computes accepted labels for a sample at time `t` (optionally scoped to `seriesName` for TRAINSET long CSV),
 * plus any point events matched to this sample. Overlapping labels are sorted uniquely and joined with ";".
 * @param {number} t
 * @param {TsRegion[]} segments accepted segments
 * @param {Map<number, TsRegion[]>} pointHitsByTime timestamp -> accepted points snapping to this timestamp
 * @param {string | null} seriesName
 */
function sampleLabelAt(t, segments, pointHitsByTime, seriesName) {
  /** @type {Set<string>} */
  const matched = new Set();
  for (const seg of segments) {
    if (t >= seg.start && t <= seg.end) {
      if (!seriesName || seg.channels.length === 0 || seg.channels.includes(seriesName)) {
        matched.add(seg.label);
      }
    }
  }
  const pts = pointHitsByTime.get(t);
  if (pts) {
    for (const pt of pts) {
      if (!seriesName || pt.channels.length === 0 || pt.channels.includes(seriesName)) {
        matched.add(pt.label);
      }
    }
  }
  if (matched.size === 0) return '';
  return [...matched].sort((a, b) => a.localeCompare(b)).join(';');
}

/**
 * Maps each accepted point event to its nearest actual sample timestamp in the source file.
 * @param {number[]} sampleTimes
 * @param {TsRegion[]} points
 * @returns {Map<number, TsRegion[]>}
 */
function mapPointsToSampleTimes(sampleTimes, points) {
  /** @type {Map<number, TsRegion[]>} */
  const map = new Map();
  if (sampleTimes.length === 0 || points.length === 0) return map;
  const sorted = [...new Set(sampleTimes)].sort((a, b) => a - b);
  for (const pt of points) {
    // Binary search nearest timestamp
    let lo = 0;
    let hi = sorted.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sorted[mid] < pt.start) lo = mid + 1;
      else hi = mid;
    }
    let best = sorted[lo];
    if (lo > 0 && Math.abs(sorted[lo - 1] - pt.start) <= Math.abs(best - pt.start)) {
      best = sorted[lo - 1];
    }
    let bucket = map.get(best);
    if (!bucket) {
      bucket = [];
      map.set(best, bucket);
    }
    bucket.push(pt);
  }
  return map;
}

/**
 * Builds `<flat>_labeled.csv` from the original source file (wide CSV/TSV, TRAINSET long CSV, or JSONL),
 * preserving exact source row count and appending/populating the `label` column with accepted labels joined by ";".
 * @param {TsExportItem} item
 * @param {AbortSignal} [signal]
 */
async function buildLabeledCsv(item, signal) {
  const accepted = item.regions.filter((r) => r.review === 'accepted').sort(byStart);
  const segments = accepted.filter((r) => r.kind === 'segment');
  const points = accepted.filter((r) => r.kind === 'point');
  const ext = path.extname(item.file).toLowerCase();
  const targetCol = item.timeAxis.column;

  if (ext === '.jsonl' || ext === '.ndjson') {
    /** @type {Record<string, unknown>[]} */
    const rows = [];
    /** @type {string[]} */
    const allKeys = [];
    const keySet = new Set();
    /** @type {number[]} */
    const rowTimes = [];
    let timeScale = 1;
    let scaleKnown = item.timeAxis.mode === 'index';

    await streamLines(
      item.file,
      (line) => {
        if (line.trim() === '') return;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          return;
        }
        if (!isRecord(obj)) return;
        for (const k of Object.keys(obj)) {
          if (!keySet.has(k)) {
            keySet.add(k);
            allKeys.push(k);
          }
        }
        let t = rows.length;
        if (targetCol !== INDEX_COLUMN && item.timeAxis.mode !== 'index') {
          const parsed = parseTimeValue(obj[targetCol]);
          if (parsed.kind === 'invalid') return;
          if (parsed.kind === 'iso') {
            scaleKnown = true;
            timeScale = 1;
            t = parsed.value;
          } else {
            if (!scaleKnown) {
              timeScale = classifyNumericTime(parsed.value).scale;
              scaleKnown = true;
            }
            t = parsed.value * timeScale;
          }
        }
        rows.push(obj);
        rowTimes.push(t);
      },
      { signal },
    );

    const pointMap = mapPointsToSampleTimes(rowTimes, points);
    const cols = allKeys.includes('label') ? allKeys : [...allKeys, 'label'];
    const outLines = [cols.map(csvCell).join(',')];
    for (let i = 0; i < rows.length; i++) {
      const lbl = sampleLabelAt(rowTimes[i], segments, pointMap, null);
      const rec = rows[i];
      const cells = cols.map((k) => {
        if (k === 'label' && !allKeys.includes('label')) return csvCell(lbl);
        if (k === 'label') return csvCell(lbl);
        const v = rec[k];
        return csvCell(v === undefined || v === null ? '' : String(v));
      });
      outLines.push(cells.join(','));
    }
    return `${outLines.join('\n')}\n`;
  }

  // CSV / TSV (wide or TRAINSET long)
  let headerSeen = false;
  let delimiter = ',';
  /** @type {string[]} */
  let headers = [];
  let isTrainset = false;
  let timeIdx = -1;
  let timeScale = 1;
  let scaleKnown = item.timeAxis.mode === 'index';
  /** @type {{ cells: string[], t: number, series: string | null }[]} */
  const parsedRows = [];
  /** @type {number[]} */
  const rowTimes = [];

  await streamLines(
    item.file,
    (line) => {
      if (!headerSeen) {
        if (line.trim() === '') return;
        headerSeen = true;
        delimiter = detectDelimiter(line, ext);
        headers = parseCsvLine(line, delimiter).map((h) => h.trim());
        const low = headers.map((h) => h.toLowerCase());
        isTrainset =
          (low.length === 3 || low.length === 4) &&
          low[0] === 'series' &&
          low[1] === 'timestamp' &&
          low[2] === 'value' &&
          (low.length === 3 || low[3] === 'label');
        if (isTrainset) {
          timeIdx = 1;
        } else if (targetCol !== INDEX_COLUMN && item.timeAxis.mode !== 'index') {
          timeIdx = headers.indexOf(targetCol);
        }
        return;
      }
      if (line.trim() === '') return;
      const cells = parseCsvLine(line, delimiter);
      let t = parsedRows.length;
      if (timeIdx >= 0) {
        const parsed = parseTimeValue(cells[timeIdx] ?? '');
        if (parsed.kind === 'invalid') return;
        if (parsed.kind === 'iso') {
          scaleKnown = true;
          timeScale = 1;
          t = parsed.value;
        } else {
          if (!scaleKnown) {
            timeScale = classifyNumericTime(parsed.value).scale;
            scaleKnown = true;
          }
          t = parsed.value * timeScale;
        }
      }
      const series = isTrainset ? (cells[0] ?? '').trim() : null;
      parsedRows.push({ cells, t, series });
      rowTimes.push(t);
    },
    { signal },
  );

  const pointMap = mapPointsToSampleTimes(rowTimes, points);
  if (isTrainset) {
    const outLines = ['series,timestamp,value,label'];
    for (const row of parsedRows) {
      const lbl = sampleLabelAt(row.t, segments, pointMap, row.series);
      outLines.push([row.cells[0] ?? '', row.cells[1] ?? '', row.cells[2] ?? '', lbl].map(csvCell).join(','));
    }
    return `${outLines.join('\n')}\n`;
  }

  const outHeader = [...headers, 'label'];
  const outLines = [outHeader.map(csvCell).join(',')];
  for (const row of parsedRows) {
    const lbl = sampleLabelAt(row.t, segments, pointMap, null);
    const padded = headers.map((_, idx) => row.cells[idx] ?? '');
    padded.push(lbl);
    outLines.push(padded.map(csvCell).join(','));
  }
  return `${outLines.join('\n')}\n`;
}

/**
 * Exports all labeled time-series files into outDir:
 *   - segments.csv (file,kind,start,end,label,channels,note; accepted only)
 *   - <rel path with / -> __>_labeled.csv (source rows + label column, accepted only, overlapping joined with ";")
 *   - labelstudio.json (accepted -> annotations, pending -> predictions; numeric time)
 *   - labelstudio-config.xml (TimeSeries with one Channel per column + TimeSeriesLabels + optional Choices)
 * @param {TsExportItem[]} items
 * @param {string} outDir
 * @param {{ onProgress?: (done: number, total: number) => void, signal?: AbortSignal }} [options]
 */
export async function exportTsLabels(items, outDir, options = {}) {
  const { onProgress, signal } = options;
  const allChannels = new Set();
  const allLabels = new Set();
  const allSeriesLabels = new Set();
  let firstTimeColumn = '';
  const segmentRows = [];
  let acceptedCount = 0;
  let pendingCount = 0;

  const flatNamer = namer();
  /** @type {[string, string][]} */
  const files = [];

  for (let idx = 0; idx < items.length; idx++) {
    if (signal?.aborted) throw new Error('CANCELLED');
    const item = items[idx];
    if (!firstTimeColumn && item.timeAxis.column && item.timeAxis.column !== INDEX_COLUMN) {
      firstTimeColumn = item.timeAxis.column;
    }
    for (const ch of item.channels) allChannels.add(ch);
    if (item.seriesLabel) allSeriesLabels.add(item.seriesLabel);
    for (const r of item.regions) allLabels.add(r.label);

    const accepted = item.regions.filter((r) => r.review === 'accepted').sort(byStart);
    acceptedCount += accepted.length;
    pendingCount += item.regions.length - accepted.length;

    for (const r of accepted) {
      segmentRows.push(
        [
          item.rel,
          r.kind,
          formatSegmentTime(r.start, item.timeAxis.mode),
          formatSegmentTime(r.kind === 'point' ? r.start : r.end, item.timeAxis.mode),
          r.label,
          r.channels.join(';'),
          r.note,
        ]
          .map(csvCell)
          .join(','),
      );
    }

    const flatBase = flatNamer(item.rel.replace(/[\\/]/g, '__'));
    const labeledCsv = await buildLabeledCsv(item, signal);
    files.push([`${flatBase}_labeled.csv`, labeledCsv]);
    onProgress?.(idx + 1, items.length);
  }

  if (signal?.aborted) throw new Error('CANCELLED');

  const sortedChannels = [...allChannels];
  const sortedLabels = [...allLabels].sort((a, b) => a.localeCompare(b));
  const sortedSeriesLabels = [...allSeriesLabels].sort((a, b) => a.localeCompare(b));

  files.unshift(
    ['segments.csv', `${['file,kind,start,end,label,channels,note', ...segmentRows].join('\n')}\n`],
    ['labelstudio.json', `${JSON.stringify(items.map(labelStudioTsTask), null, 2)}\n`],
    [
      'labelstudio-config.xml',
      labelStudioTsConfig({
        channels: sortedChannels,
        labels: sortedLabels,
        seriesLabels: sortedSeriesLabels,
        timeColumn: firstTimeColumn,
      }),
    ],
  );

  await mkdir(outDir, { recursive: true });
  for (const [name, content] of files) {
    await writeFile(path.join(outDir, name), content, 'utf8');
  }

  return {
    written: files.map(([name]) => name),
    files: items.length,
    regions: acceptedCount,
    pending: pendingCount,
  };
}
