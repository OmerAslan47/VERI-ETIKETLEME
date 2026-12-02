// Time-series & sensor data reader and min-max windowing engine (Electron-free, tests: timeseries.test.js).
// Supports wide CSV/TSV, TRAINSET long CSV (series,timestamp,value[,label]) and JSONL/NDJSON.
// Streams files chunk-by-chunk (BOM & CRLF safe, cancellable, progress reporting), stores time in Float64Array
// and channels in Float32Array, stably sorts non-monotonic timestamps with a warning, and answers viewport queries
// with per-pixel min/max buckets (preserving single-sample spikes) or raw points when <= 2 samples/pixel.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';

export const TS_EXTENSIONS = ['.csv', '.tsv', '.jsonl', '.ndjson'];
export const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
export const MAX_VALUES = 50_000_000; // rows * numeric channels
export const MAX_VISIBLE_CHANNELS = 64;
export const INDEX_COLUMN = '__index__';

const TIME_NAMES = new Set(['time', 'timestamp', 'ts', 'datetime', 'date', 't']);
const CHUNK_BYTES = 1024 * 1024; // 1 MiB stream chunks for responsive progress & cancel

/** @typedef {'epoch_ms' | 'seconds' | 'index'} TsTimeMode */
/** @typedef {'wide' | 'trainset' | 'jsonl'} TsSourceFormat */
/** @typedef {{ name: string, min: number, max: number, finiteCount: number, defaultVisible: boolean }} TsChannelMeta */
/** @typedef {{ outOfOrder: number, naiveIsoUtc: number, badLines: number, hiddenChannels: number }} TsWarnings */
/** @typedef {{ column: string, mode: TsTimeMode, timezone: string, start: number, end: number, samples: number }} TsTimeAxis */
/** @typedef {{
 *   format: TsSourceFormat,
 *   delimiter: string,
 *   columns: string[],
 *   timeAxis: TsTimeAxis,
 *   channels: TsChannelMeta[],
 *   warnings: TsWarnings,
 *   times: Float64Array,
 *   series: Map<string, Float32Array>,
 *   channelNames: string[],
 * }} TsDataset */

/**
 * Growable typed array builder (doubles capacity, trims on finish). No spread operators.
 */
class Float64Builder {
  constructor(initial = 1024) {
    this.buf = new Float64Array(initial);
    this.len = 0;
  }
  /** @param {number} v */
  push(v) {
    if (this.len >= this.buf.length) {
      const next = new Float64Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.len++] = v;
  }
  finish() {
    return this.buf.subarray(0, this.len);
  }
}

class Float32Builder {
  constructor(initial = 1024) {
    this.buf = new Float32Array(initial);
    this.len = 0;
  }
  /** @param {number} v */
  push(v) {
    if (this.len >= this.buf.length) {
      const next = new Float32Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.len++] = v;
  }
  /** Fill with NaN up to targetLen. @param {number} targetLen */
  padTo(targetLen) {
    if (targetLen <= this.len) return;
    if (targetLen > this.buf.length) {
      let cap = this.buf.length;
      while (cap < targetLen) cap *= 2;
      const next = new Float32Array(cap);
      next.set(this.buf.subarray(0, this.len));
      this.buf = next;
    }
    this.buf.fill(NaN, this.len, targetLen);
    this.len = targetLen;
  }
  finish() {
    return this.buf.subarray(0, this.len);
  }
}

/**
 * Parses a numeric cell per IEEE-754 using Number(). Empty/whitespace/non-finite -> NaN (gap).
 * @param {unknown} raw
 * @returns {number}
 */
export function parseNumeric(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  if (typeof raw !== 'string') return NaN;
  const trimmed = raw.trim();
  if (trimmed === '') return NaN;
  const v = Number(trimmed);
  return Number.isFinite(v) ? v : NaN;
}

// Strict ISO-8601 date/time pattern (supports 'T' or space separator, fractional seconds, Z or +-HH:MM / +-HHMM / +-HH).
const ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

/**
 * Normalizes timezone offset token (e.g. 'z' -> 'Z', '+0300' -> '+03:00', '+03' -> '+03:00').
 * @param {string} tz
 */
function normalizeTz(tz) {
  if (tz === 'Z' || tz === 'z') return 'Z';
  if (/^[+-]\d{2}:\d{2}$/.test(tz)) return tz;
  if (/^[+-]\d{4}$/.test(tz)) return `${tz.slice(0, 3)}:${tz.slice(3)}`;
  if (/^[+-]\d{2}$/.test(tz)) return `${tz}:00`;
  return tz;
}

/**
 * Parses a timestamp cell into { value, kind, tz, naiveIso }.
 * kind: 'iso' (value in UTC epoch_ms), 'num' (raw finite number), 'invalid'.
 * @param {unknown} raw
 * @returns {{ kind: 'iso', value: number, tz: string, naiveIso: boolean } | { kind: 'num', value: number } | { kind: 'invalid' }}
 */
export function parseTimeValue(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? { kind: 'num', value: raw } : { kind: 'invalid' };
  }
  if (typeof raw !== 'string') return { kind: 'invalid' };
  const s = raw.trim();
  if (!s) return { kind: 'invalid' };
  // Fast check: plain number (including scientific notation)
  const asNum = Number(s);
  if (Number.isFinite(asNum)) return { kind: 'num', value: asNum };
  const m = ISO_RE.exec(s);
  if (!m) return { kind: 'invalid' };
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = m[4] ? Number(m[4]) : 0;
  const min = m[5] ? Number(m[5]) : 0;
  const sec = m[6] ? Number(m[6]) : 0;
  const frac = m[7] ? Number(`0.${m[7]}`) * 1000 : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || min > 59 || sec > 60) {
    return { kind: 'invalid' };
  }
  let offsetMin = 0;
  let tz = 'Z';
  let naiveIso = false;
  if (m[8]) {
    tz = normalizeTz(m[8]);
    if (tz !== 'Z') {
      const sign = tz[0] === '-' ? -1 : 1;
      const oh = Number(tz.slice(1, 3));
      const om = Number(tz.slice(4, 6));
      if (oh > 23 || om > 59) return { kind: 'invalid' };
      offsetMin = sign * (oh * 60 + om);
    }
  } else {
    naiveIso = true;
  }
  const utcMs = Date.UTC(year, month - 1, day, hour, min, sec) + frac - offsetMin * 60_000;
  if (!Number.isFinite(utcMs)) return { kind: 'invalid' };
  return { kind: 'iso', value: utcMs, tz, naiveIso };
}

/**
 * Classifies numeric timestamps by magnitude:
 * - >= 1e11 and < 1e15: Unix epoch milliseconds (mode 'epoch_ms', scale 1)
 * - >= 1e9 and < 1e11: Unix epoch seconds (mode 'epoch_ms', scale 1000)
 * - otherwise: relative seconds (mode 'seconds', scale 1)
 * @param {number} sampleValue
 * @returns {{ mode: TsTimeMode, scale: number, timezone: string }}
 */
export function classifyNumericTime(sampleValue) {
  const abs = Math.abs(sampleValue);
  if (abs >= 1e11 && abs < 1e15) return { mode: 'epoch_ms', scale: 1, timezone: 'Z' };
  if (abs >= 1e9 && abs < 1e11) return { mode: 'epoch_ms', scale: 1000, timezone: 'Z' };
  return { mode: 'seconds', scale: 1, timezone: '' };
}

/**
 * Detects delimiter from the header line (ignoring characters inside double quotes).
 * @param {string} headerLine
 * @param {string} ext
 */
export function detectDelimiter(headerLine, ext) {
  if (ext === '.tsv') return '\t';
  let inQuote = false;
  let commas = 0;
  let semis = 0;
  let tabs = 0;
  for (let i = 0; i < headerLine.length; i++) {
    const c = headerLine[i];
    if (c === '"') inQuote = !inQuote;
    else if (!inQuote) {
      if (c === ',') commas++;
      else if (c === ';') semis++;
      else if (c === '\t') tabs++;
    }
  }
  if (tabs > commas && tabs >= semis) return '\t';
  if (semis > commas && semis > tabs) return ';';
  return ',';
}

/**
 * Parses one CSV/TSV line into fields (RFC-4180 quotes, doubled-quote escape).
 * @param {string} line
 * @param {string} delim
 * @returns {string[]}
 */
export function parseCsvLine(line, delim) {
  const out = [];
  let field = '';
  let inQuote = false;
  const n = line.length;
  for (let i = 0; i < n; i++) {
    const ch = line[i];
    if (inQuote) {
      if (ch === '"') {
        if (i + 1 < n && line[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuote = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.length === 0) {
      inQuote = true;
    } else if (ch === delim) {
      out.push(field);
      field = '';
    } else {
      field += ch;
    }
  }
  out.push(field);
  return out;
}

/**
 * Streams a text file line by line (handles BOM on first line, CRLF/LF, progress & AbortSignal).
 * @param {string} filePath
 * @param {(line: string, lineNo: number) => void} onLine
 * @param {{ onProgress?: (done: number, total: number) => void, signal?: AbortSignal, totalBytes?: number }} [options]
 */
export async function streamLines(filePath, onLine, options = {}) {
  const { onProgress, signal, totalBytes = 0 } = options;
  if (signal?.aborted) throw new Error('CANCELLED');

  let lineNo = 0;
  let carry = '';
  let bytesRead = 0;
  let lastReported = 0;
  const reportStep = Math.max(256 * 1024, Math.floor(totalBytes / 100));

  const stream = createReadStream(filePath, { highWaterMark: CHUNK_BYTES });
  const decoder = new TextDecoder('utf-8');

  const onAbort = () => stream.destroy(new Error('CANCELLED'));
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    for await (const chunk of stream) {
      if (signal?.aborted) throw new Error('CANCELLED');
      const buf = /** @type {Buffer} */ (chunk);
      bytesRead += buf.length;
      const text = carry + decoder.decode(buf, { stream: true });
      let start = 0;
      for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 10) {
          let end = i;
          if (end > start && text.charCodeAt(end - 1) === 13) end--;
          let line = text.slice(start, end);
          if (lineNo === 0 && line.charCodeAt(0) === 0xfeff) line = line.slice(1);
          onLine(line, lineNo++);
          start = i + 1;
        }
      }
      carry = text.slice(start);
      if (onProgress && bytesRead - lastReported >= reportStep) {
        lastReported = bytesRead;
        onProgress(bytesRead, totalBytes);
      }
    }
    if (signal?.aborted) throw new Error('CANCELLED');
    const tail = carry + decoder.decode();
    if (tail.length > 0) {
      let line = tail.endsWith('\r') ? tail.slice(0, -1) : tail;
      if (lineNo === 0 && line.charCodeAt(0) === 0xfeff) line = line.slice(1);
      onLine(line, lineNo++);
    }
    if (onProgress) onProgress(totalBytes || bytesRead, totalBytes || bytesRead);
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.message === 'CANCELLED')) {
      throw new Error('CANCELLED');
    }
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    stream.destroy();
  }
}

/**
 * Checks whether headers match TRAINSET long form: series,timestamp,value[,label].
 * @param {string[]} headers
 */
function isTrainsetHeaders(headers) {
  if (headers.length !== 3 && headers.length !== 4) return false;
  const low = headers.map((h) => h.trim().toLowerCase());
  return low[0] === 'series' && low[1] === 'timestamp' && low[2] === 'value' && (low.length === 3 || low[3] === 'label');
}

/**
 * Picks the auto-detected time column index (or -1 for row index).
 * @param {string[]} headers
 * @param {string | undefined} requested
 */
function chooseTimeColumn(headers, requested) {
  if (requested === INDEX_COLUMN) return -1;
  if (requested !== undefined) {
    const idx = headers.indexOf(requested);
    if (idx < 0) throw new Error('TS_BAD_REQUEST');
    return idx;
  }
  for (let i = 0; i < headers.length; i++) {
    if (TIME_NAMES.has(headers[i].trim().toLowerCase())) return i;
  }
  return 0;
}

/**
 * Stably sorts times and all channel Float32Arrays in ascending time order if non-monotonic.
 * Returns count of out-of-order rows (rows with time < running maximum).
 * @param {Float64Array} times
 * @param {Map<string, Float32Array>} series
 */
function ensureMonotonic(times, series) {
  const n = times.length;
  if (n <= 1) return 0;
  let maxSoFar = times[0];
  let outOfOrder = 0;
  for (let i = 1; i < n; i++) {
    if (times[i] < maxSoFar) outOfOrder++;
    else maxSoFar = times[i];
  }
  if (outOfOrder === 0) return 0;

  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  // Tie-break by original index guarantees stability and keeps duplicate timestamps in order.
  order.sort((a, b) => times[a] - times[b] || a - b);

  const nextTimes = new Float64Array(n);
  for (let i = 0; i < n; i++) nextTimes[i] = times[order[i]];
  times.set(nextTimes);

  const tmp = new Float32Array(n);
  for (const [, arr] of series) {
    for (let i = 0; i < n; i++) tmp[i] = arr[order[i]];
    arr.set(tmp);
  }
  return outOfOrder;
}

/**
 * Computes global channel metadata with plain loops (no spread).
 * @param {string[]} channelNames
 * @param {Map<string, Float32Array>} series
 * @returns {TsChannelMeta[]}
 */
function buildChannelMeta(channelNames, series) {
  /** @type {TsChannelMeta[]} */
  const meta = [];
  for (let c = 0; c < channelNames.length; c++) {
    const name = channelNames[c];
    const arr = /** @type {Float32Array} */ (series.get(name));
    let min = Infinity;
    let max = -Infinity;
    let finiteCount = 0;
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (Number.isFinite(v)) {
        if (v < min) min = v;
        if (v > max) max = v;
        finiteCount++;
      }
    }
    meta.push({
      name,
      min: finiteCount > 0 ? min : 0,
      max: finiteCount > 0 ? max : 1,
      finiteCount,
      defaultVisible: c < MAX_VISIBLE_CHANNELS,
    });
  }
  return meta;
}

/**
 * Indexes a CSV, TSV, or JSONL/NDJSON time-series file via streaming.
 * @param {string} filePath
 * @param {{ timeColumn?: string, onProgress?: (done: number, total: number) => void, signal?: AbortSignal }} [options]
 * @returns {Promise<TsDataset>}
 */
export async function readTimeSeries(filePath, options = {}) {
  const { timeColumn, onProgress, signal } = options;
  let info;
  try {
    info = await stat(filePath);
  } catch {
    throw new Error('TS_UNREADABLE');
  }
  if (!info.isFile()) throw new Error('TS_UNREADABLE');
  if (info.size > MAX_FILE_BYTES) throw new Error('TS_TOO_LARGE');

  const ext = path.extname(filePath).toLowerCase();
  if (!TS_EXTENSIONS.includes(ext)) throw new Error('TS_UNREADABLE');
  if (ext === '.jsonl' || ext === '.ndjson') {
    return readJsonl(filePath, info.size, { timeColumn, onProgress, signal });
  }
  return readCsv(filePath, ext, info.size, { timeColumn, onProgress, signal });
}

/**
 * @param {string} filePath
 * @param {string} ext
 * @param {number} totalBytes
 * @param {{ timeColumn?: string, onProgress?: (done: number, total: number) => void, signal?: AbortSignal }} options
 * @returns {Promise<TsDataset>}
 */
async function readCsv(filePath, ext, totalBytes, options) {
  const { timeColumn, onProgress, signal } = options;
  let delimiter = ',';
  /** @type {string[]} */
  let headers = [];
  /** @type {TsSourceFormat} */
  let format = 'wide';
  let timeIdx = -1;
  let headerSeen = false;

  // Wide mode state
  const timesBuilder = new Float64Builder();
  /** @type {Float32Builder[]} */
  let colBuilders = [];
  /** @type {number[]} */
  let colIndices = [];
  /** @type {number[]} */
  let colFiniteCounts = [];
  /** @type {TsTimeMode | null} */
  let detectedMode = null;
  let timeScale = 1;
  let detectedTz = '';
  let naiveIsoUtc = 0;
  let badLines = 0;
  let fallbackToIndex = false;
  let explicitTime = timeColumn !== undefined;

  // Trainset long mode state
  /** @type {string[]} */
  const tsSeriesNames = [];
  /** @type {Map<string, number>} */
  const tsSeriesIndex = new Map();
  /** @type {Float32Builder[]} */
  const tsSeriesBuilders = [];
  /** @type {Map<number, number>} maps timestamp -> most recent row index for merging distinct series at same timestamp */
  const tsRowByTime = new Map();

  let rowCount = 0;

  await streamLines(
    filePath,
    (line) => {
      if (!headerSeen) {
        if (line.trim() === '') return;
        headerSeen = true;
        delimiter = detectDelimiter(line, ext);
        const rawHeaders = parseCsvLine(line, delimiter);
        // Ensure unique non-empty column names
        const used = new Set();
        headers = rawHeaders.map((h, i) => {
          const base = h.trim() || `col_${i + 1}`;
          let name = base;
          for (let k = 2; used.has(name); k++) name = `${base}_${k}`;
          used.add(name);
          return name;
        });
        if (headers.length === 0) throw new Error('TS_INVALID');

        if (isTrainsetHeaders(headers) && (timeColumn === undefined || timeColumn === headers[1])) {
          format = 'trainset';
          timeIdx = 1;
          return;
        }
        format = 'wide';
        timeIdx = chooseTimeColumn(headers, timeColumn);
        colIndices = [];
        colBuilders = [];
        colFiniteCounts = [];
        for (let i = 0; i < headers.length; i++) {
          if (i === timeIdx) continue;
          colIndices.push(i);
          colBuilders.push(new Float32Builder());
          colFiniteCounts.push(0);
        }
        if (timeIdx === -1) {
          detectedMode = 'index';
          timeScale = 1;
        }
        return;
      }

      if (line.trim() === '') return;
      const cells = parseCsvLine(line, delimiter);

      if (format === 'trainset') {
        const sName = (cells[0] ?? '').trim();
        const tParsed = parseTimeValue(cells[1] ?? '');
        const val = parseNumeric(cells[2] ?? '');
        if (!sName || tParsed.kind === 'invalid') {
          badLines++;
          return;
        }
        let tVal = 0;
        if (tParsed.kind === 'iso') {
          if (detectedMode === null) {
            detectedMode = 'epoch_ms';
            detectedTz = tParsed.tz;
            timeScale = 1;
          }
          if (tParsed.naiveIso) naiveIsoUtc++;
          tVal = tParsed.value;
        } else {
          if (detectedMode === null) {
            const cls = classifyNumericTime(tParsed.value);
            detectedMode = cls.mode;
            timeScale = cls.scale;
            detectedTz = cls.timezone;
          }
          tVal = tParsed.value * timeScale;
        }

        let sIdx = tsSeriesIndex.get(sName);
        if (sIdx === undefined) {
          sIdx = tsSeriesNames.length;
          tsSeriesIndex.set(sName, sIdx);
          tsSeriesNames.push(sName);
          const b = new Float32Builder();
          b.padTo(rowCount);
          tsSeriesBuilders.push(b);
          if (rowCount * tsSeriesNames.length > MAX_VALUES) throw new Error('TS_TOO_LARGE');
        }

        // Reuse row for the same timestamp if this series hasn't been written there yet; otherwise open a new row.
        const existingRow = tsRowByTime.get(tVal);
        if (existingRow !== undefined && Number.isNaN(tsSeriesBuilders[sIdx].buf[existingRow])) {
          tsSeriesBuilders[sIdx].buf[existingRow] = val;
        } else {
          const newRow = rowCount++;
          if (rowCount * tsSeriesNames.length > MAX_VALUES) throw new Error('TS_TOO_LARGE');
          timesBuilder.push(tVal);
          for (let c = 0; c < tsSeriesBuilders.length; c++) {
            tsSeriesBuilders[c].push(c === sIdx ? val : NaN);
          }
          tsRowByTime.set(tVal, newRow);
        }
        return;
      }

      // Wide CSV/TSV row
      let tVal = rowCount;
      if (timeIdx >= 0 && !fallbackToIndex) {
        const parsed = parseTimeValue(cells[timeIdx] ?? '');
        if (parsed.kind === 'invalid') {
          if (rowCount === 0 && !explicitTime) {
            // Auto-detected column isn't parseable as time: fall back to row index and treat col 0 as potential channel.
            fallbackToIndex = true;
            detectedMode = 'index';
            timeScale = 1;
            tVal = rowCount;
          } else {
            badLines++;
            return;
          }
        } else if (parsed.kind === 'iso') {
          if (detectedMode === null) {
            detectedMode = 'epoch_ms';
            detectedTz = parsed.tz;
            timeScale = 1;
          }
          if (parsed.naiveIso) naiveIsoUtc++;
          tVal = parsed.value;
        } else {
          if (detectedMode === null) {
            const cls = classifyNumericTime(parsed.value);
            detectedMode = cls.mode;
            timeScale = cls.scale;
            detectedTz = cls.timezone;
          }
          tVal = parsed.value * timeScale;
        }
      }

      rowCount++;
      if (rowCount * Math.max(1, colBuilders.length) > MAX_VALUES) throw new Error('TS_TOO_LARGE');
      timesBuilder.push(tVal);
      for (let c = 0; c < colIndices.length; c++) {
        const v = parseNumeric(cells[colIndices[c]] ?? '');
        if (Number.isFinite(v)) colFiniteCounts[c]++;
        colBuilders[c].push(v);
      }
    },
    { onProgress, signal, totalBytes },
  );

  if (!headerSeen || rowCount === 0) throw new Error('TS_INVALID');

  const times = timesBuilder.finish();
  /** @type {Map<string, Float32Array>} */
  const series = new Map();
  /** @type {string[]} */
  const channelNames = [];

  const finalFormat = /** @type {TsSourceFormat} */ (format);
  if (finalFormat === 'trainset') {
    for (let c = 0; c < tsSeriesNames.length; c++) {
      channelNames.push(tsSeriesNames[c]);
      series.set(tsSeriesNames[c], tsSeriesBuilders[c].finish());
    }
  } else {
    for (let c = 0; c < colIndices.length; c++) {
      if (colFiniteCounts[c] === 0) continue; // drop purely non-numeric columns (e.g. string notes/labels)
      const name = headers[colIndices[c]];
      channelNames.push(name);
      series.set(name, colBuilders[c].finish());
    }
  }

  if (channelNames.length === 0) throw new Error('TS_INVALID');
  if (rowCount * channelNames.length > MAX_VALUES) throw new Error('TS_TOO_LARGE');

  const outOfOrder = ensureMonotonic(times, series);
  const channels = buildChannelMeta(channelNames, series);
  const finalTimeCol =
    finalFormat === 'trainset' ? headers[1] : timeIdx >= 0 && !fallbackToIndex ? headers[timeIdx] : INDEX_COLUMN;
  const finalMode = /** @type {TsTimeMode} */ (detectedMode ?? 'index');
  const start = times[0];
  const end = times[times.length - 1];

  return {
    format: finalFormat,
    delimiter,
    columns: finalFormat === 'trainset' ? [headers[1]] : headers,
    timeAxis: {
      column: finalTimeCol,
      mode: finalMode,
      timezone: finalMode === 'epoch_ms' ? detectedTz || 'Z' : '',
      start,
      end: end > start ? end : start,
      samples: rowCount,
    },
    channels,
    warnings: {
      outOfOrder,
      naiveIsoUtc,
      badLines,
      hiddenChannels: Math.max(0, channels.length - MAX_VISIBLE_CHANNELS),
    },
    times,
    series,
    channelNames,
  };
}

/**
 * Streams a JSONL / NDJSON file (one JSON object per line).
 * @param {string} filePath
 * @param {number} totalBytes
 * @param {{ timeColumn?: string, onProgress?: (done: number, total: number) => void, signal?: AbortSignal }} options
 * @returns {Promise<TsDataset>}
 */
async function readJsonl(filePath, totalBytes, options) {
  const { timeColumn, onProgress, signal } = options;
  /** @type {string[]} */
  const allKeys = [];
  const allKeySet = new Set();
  /** @type {string | null} */
  let chosenTimeCol = timeColumn === INDEX_COLUMN ? INDEX_COLUMN : timeColumn ?? null;

  const timesBuilder = new Float64Builder();
  /** @type {string[]} */
  const channelNames = [];
  /** @type {Map<string, number>} */
  const channelIdx = new Map();
  /** @type {Float32Builder[]} */
  const builders = [];
  /** @type {number[]} */
  const finiteCounts = [];

  /** @type {TsTimeMode | null} */
  let detectedMode = chosenTimeCol === INDEX_COLUMN ? 'index' : null;
  let timeScale = 1;
  let detectedTz = '';
  let naiveIsoUtc = 0;
  let badLines = 0;
  let rowCount = 0;
  let fallbackToIndex = false;

  await streamLines(
    filePath,
    (line) => {
      if (line.trim() === '') return;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        badLines++;
        return;
      }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        badLines++;
        return;
      }
      const rec = /** @type {Record<string, unknown>} */ (obj);
      const keys = Object.keys(rec);
      for (const k of keys) {
        if (!allKeySet.has(k)) {
          allKeySet.add(k);
          allKeys.push(k);
        }
      }

      if (chosenTimeCol === null) {
        chosenTimeCol = keys.find((k) => TIME_NAMES.has(k.toLowerCase())) ?? keys[0] ?? INDEX_COLUMN;
        if (chosenTimeCol === INDEX_COLUMN) detectedMode = 'index';
      }

      let tVal = rowCount;
      if (chosenTimeCol !== INDEX_COLUMN && !fallbackToIndex) {
        const parsed = parseTimeValue(rec[chosenTimeCol]);
        if (parsed.kind === 'invalid') {
          if (rowCount === 0 && timeColumn === undefined) {
            fallbackToIndex = true;
            detectedMode = 'index';
            timeScale = 1;
            tVal = rowCount;
          } else {
            badLines++;
            return;
          }
        } else if (parsed.kind === 'iso') {
          if (detectedMode === null) {
            detectedMode = 'epoch_ms';
            detectedTz = parsed.tz;
            timeScale = 1;
          }
          if (parsed.naiveIso) naiveIsoUtc++;
          tVal = parsed.value;
        } else {
          if (detectedMode === null) {
            const cls = classifyNumericTime(parsed.value);
            detectedMode = cls.mode;
            timeScale = cls.scale;
            detectedTz = cls.timezone;
          }
          tVal = parsed.value * timeScale;
        }
      }

      const row = rowCount++;
      timesBuilder.push(tVal);
      // Ensure every existing channel builder gets a NaN default for this row, then fill present numeric values.
      for (let c = 0; c < builders.length; c++) builders[c].push(NaN);

      for (const k of keys) {
        if (k === chosenTimeCol && !fallbackToIndex) continue;
        const v = parseNumeric(rec[k]);
        if (!Number.isFinite(v)) continue;
        let idx = channelIdx.get(k);
        if (idx === undefined) {
          idx = channelNames.length;
          channelIdx.set(k, idx);
          channelNames.push(k);
          const b = new Float32Builder();
          b.padTo(rowCount);
          builders.push(b);
          finiteCounts.push(0);
        }
        builders[idx].buf[row] = v;
        finiteCounts[idx]++;
      }

      if (rowCount * Math.max(1, channelNames.length) > MAX_VALUES) throw new Error('TS_TOO_LARGE');
    },
    { onProgress, signal, totalBytes },
  );

  if (rowCount === 0 || channelNames.length === 0) throw new Error('TS_INVALID');
  if (timeColumn !== undefined && timeColumn !== INDEX_COLUMN && !allKeySet.has(timeColumn)) {
    throw new Error('TS_BAD_REQUEST');
  }

  const times = timesBuilder.finish();
  /** @type {Map<string, Float32Array>} */
  const series = new Map();
  for (let c = 0; c < channelNames.length; c++) {
    series.set(channelNames[c], builders[c].finish());
  }

  const outOfOrder = ensureMonotonic(times, series);
  const channels = buildChannelMeta(channelNames, series);
  const finalTimeCol = !fallbackToIndex && chosenTimeCol ? chosenTimeCol : INDEX_COLUMN;
  const finalMode = /** @type {TsTimeMode} */ (detectedMode ?? 'index');
  const start = times[0];
  const end = times[times.length - 1];

  return {
    format: 'jsonl',
    delimiter: ',',
    columns: allKeys,
    timeAxis: {
      column: finalTimeCol,
      mode: finalMode,
      timezone: finalMode === 'epoch_ms' ? detectedTz || 'Z' : '',
      start,
      end: end > start ? end : start,
      samples: rowCount,
    },
    channels,
    warnings: {
      outOfOrder,
      naiveIsoUtc,
      badLines,
      hiddenChannels: Math.max(0, channels.length - MAX_VISIBLE_CHANNELS),
    },
    times,
    series,
    channelNames,
  };
}

/** First index i where arr[i] >= target. @param {Float64Array} arr @param {number} target */
export function lowerBound(arr, target) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index i where arr[i] > target. @param {Float64Array} arr @param {number} target */
export function upperBound(arr, target) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Extracts visible window data for the requested channels.
 * - When samples inside [start, end] <= 2 * widthPx: returns raw { mode: 'raw', times, series, ranges }.
 * - Otherwise: returns { mode: 'buckets', widthPx, start, end, buckets: Record<name, { min, max, first, last, count, hasNaN }>, ranges }
 *   with exact widthPx buckets so single-sample spikes are never lost.
 * @param {TsDataset} dataset
 * @param {{ start: number, end: number, widthPx: number, channels: string[] }} query
 */
export function windowPeaks(dataset, query) {
  const { start, end, widthPx, channels } = query;
  const width = Math.max(1, Math.min(8192, Math.floor(widthPx)));
  const span = end - start;
  const { times, series } = dataset;
  const n = times.length;
  const requested = channels.filter((name) => series.has(name)).slice(0, MAX_VISIBLE_CHANNELS);

  const i0 = lowerBound(times, start);
  const i1 = upperBound(times, end);
  const inWindow = i1 - i0;

  /** @type {Record<string, [number, number]>} */
  const ranges = {};

  if (span <= 0 || inWindow <= 2 * width) {
    // Raw point mode: include one neighbor on each side so lines extend cleanly to viewport edges.
    const from = Math.max(0, i0 - 1);
    const to = Math.min(n, i1 + 1);
    const outTimes = times.slice(from, to);
    /** @type {Record<string, Float32Array>} */
    const outSeries = {};
    for (const name of requested) {
      const src = /** @type {Float32Array} */ (series.get(name));
      const sliced = src.slice(from, to);
      outSeries[name] = sliced;
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = i0; i < i1; i++) {
        const v = src[i];
        if (Number.isFinite(v)) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      if (lo === Infinity) {
        for (let i = 0; i < sliced.length; i++) {
          const v = sliced[i];
          if (Number.isFinite(v)) {
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        }
      }
      ranges[name] = lo <= hi ? [lo, hi] : [0, 1];
    }
    return { mode: /** @type {const} */ ('raw'), start, end, widthPx: width, times: outTimes, series: outSeries, ranges };
  }

  // Min-max bucket mode (exact `width` buckets, preserving every extreme).
  const invSpan = width / span;
  /** @type {Record<string, { min: Float32Array, max: Float32Array, first: Float32Array, last: Float32Array, count: Uint32Array, hasNaN: Uint8Array }>} */
  const buckets = {};

  for (const name of requested) {
    const src = /** @type {Float32Array} */ (series.get(name));
    const bMin = new Float32Array(width);
    const bMax = new Float32Array(width);
    const bFirst = new Float32Array(width);
    const bLast = new Float32Array(width);
    const bCount = new Uint32Array(width);
    const bHasNaN = new Uint8Array(width);
    bMin.fill(NaN);
    bMax.fill(NaN);
    bFirst.fill(NaN);
    bLast.fill(NaN);

    let lo = Infinity;
    let hi = -Infinity;

    for (let i = i0; i < i1; i++) {
      let px = Math.floor((times[i] - start) * invSpan);
      if (px < 0) px = 0;
      else if (px >= width) px = width - 1;
      const v = src[i];
      if (!Number.isFinite(v)) {
        bHasNaN[px] = 1;
        continue;
      }
      if (v < lo) lo = v;
      if (v > hi) hi = v;
      if (bCount[px] === 0) {
        bMin[px] = v;
        bMax[px] = v;
        bFirst[px] = v;
        bLast[px] = v;
        bCount[px] = 1;
      } else {
        if (v < bMin[px]) bMin[px] = v;
        if (v > bMax[px]) bMax[px] = v;
        bLast[px] = v;
        bCount[px]++;
      }
    }
    buckets[name] = { min: bMin, max: bMax, first: bFirst, last: bLast, count: bCount, hasNaN: bHasNaN };
    ranges[name] = lo <= hi ? [lo, hi] : [0, 1];
  }

  return { mode: /** @type {const} */ ('buckets'), start, end, widthPx: width, buckets, ranges };
}

/**
 * Compact overview (400 buckets for up to the first 4 visible channels) included in open metadata.
 * @param {TsDataset} dataset
 */
export function buildOverview(dataset) {
  const chs = dataset.channelNames.slice(0, 4);
  const { start, end } = dataset.timeAxis;
  return windowPeaks(dataset, { start, end, widthPx: 400, channels: chs });
}
