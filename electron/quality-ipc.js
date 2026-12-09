// IPC for the quality module (image dataset cleaning and quality checks: YOLO, COCO, LabelMe).
// Dataset paths and the analyzed report stay in the main process; the page never sends or receives file paths.
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { listImages } from './convert.js';
import { convertClient } from './convert-client.js';
import { registerMediaHost } from './media-protocol.js';
import { detectFormat } from './quality.js';

const VALID_FORMATS = new Set(['yolo', 'coco', 'labelme']);
const VALID_PHASES = new Set(['read', 'hash', 'compare', 'labels', 'clean']);
const KNOWN_ERRORS = new Set([
  'CANCELLED',
  'QUALITY_INVALID',
  'NO_CLASSES',
  'COCO_TOO_LARGE',
  'SOURCE_LOST',
  'QUALITY_FAILED',
]);
const GATE_IDS = [
  'exactDupPct',
  'nearDupPct',
  'leakedImages',
  'errorImagesPct',
  'imbalanceRatio',
  'minInstances',
  'missingInVal',
];
const GATE_ID_SET = new Set(GATE_IDS);

/** @type {Record<string, string>} */
const IMAGE_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
};

/** @type {Record<string, number>} */
const SEVERITY_RANK = { error: 0, warning: 1, info: 2 };

const THUMB_PATH_RE = /^\/([A-Za-z0-9_-]+)\/(\d+)$/;

let sourceDir = '';
let sourceName = '';
let currentRunId = '';
/** @type {string[]} */
let currentPaths = [];
/** @type {any} */
let currentReport = null;
let lastOutput = '';
let busy = false;
/** @type {AbortController | null} */
let job = null;

function clearRunState() {
  currentRunId = '';
  currentPaths = [];
  currentReport = null;
}

const worker = convertClient({
  url: new URL('./quality-worker.js', import.meta.url),
  onLost: clearRunState,
});

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isRecord = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/**
 * Normalizes worker/fs errors to public codes so OS paths never leak to the page.
 * SOURCE_LOST wins over CANCELLED so the page drops stale run state when the worker dies.
 * @param {AbortSignal | null} signal @param {unknown} err
 */
function publicError(signal, err) {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (msg === 'SOURCE_LOST' || msg.includes('SOURCE_LOST')) return new Error('SOURCE_LOST');
  if (signal?.aborted) return new Error('CANCELLED');
  if (KNOWN_ERRORS.has(msg)) return new Error(msg);
  return new Error('QUALITY_FAILED');
}

/** @param {import('electron').WebContents} sender @param {string} fallbackPhase */
const progressTo = (sender, fallbackPhase) => (
  /** @type {number} */ done,
  /** @type {number} */ total,
  /** @type {string} */ phase = fallbackPhase,
) => {
  if (!sender.isDestroyed()) {
    sender.send('quality:progress', {
      phase: VALID_PHASES.has(phase) ? phase : fallbackPhase,
      done,
      total,
    });
  }
};

/** RFC 4180 cell quoting. @param {unknown} value */
function csvCell(value) {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Builds UTF-8 BOM CSV for Excel: code,severity,file,object,detail.
 * @param {any} report
 */
function buildIssuesCsv(report) {
  const items = Array.isArray(report?.items) ? report.items : [];
  const entries = isRecord(report?.issues) ? Object.entries(report.issues) : [];
  entries.sort(([codeA, a], [codeB, b]) => {
    const sevA = isRecord(a) && typeof a.severity === 'string' ? (SEVERITY_RANK[a.severity] ?? 9) : 9;
    const sevB = isRecord(b) && typeof b.severity === 'string' ? (SEVERITY_RANK[b.severity] ?? 9) : 9;
    if (sevA !== sevB) return sevA - sevB;
    const countA = isRecord(a) && typeof a.count === 'number' ? a.count : 0;
    const countB = isRecord(b) && typeof b.count === 'number' ? b.count : 0;
    if (countB !== countA) return countB - countA;
    return codeA.localeCompare(codeB);
  });

  const lines = ['code,severity,file,object,detail'];
  for (const [code, rawEntry] of entries) {
    if (!isRecord(rawEntry)) continue;
    const severity = typeof rawEntry.severity === 'string' ? rawEntry.severity : '';
    const samples = Array.isArray(rawEntry.samples) ? rawEntry.samples : [];
    for (const sample of samples) {
      if (!isRecord(sample)) continue;
      const sampleCode = typeof sample.code === 'string' && sample.code ? sample.code : code;
      const itemIdx = typeof sample.item === 'number' && Number.isInteger(sample.item) ? sample.item : -1;
      const file = itemIdx >= 0 && itemIdx < items.length && typeof items[itemIdx]?.rel === 'string' ? items[itemIdx].rel : '';
      const object = typeof sample.object === 'number' && Number.isFinite(sample.object) ? String(sample.object) : '';
      const detail = typeof sample.detail === 'string' ? sample.detail : '';
      lines.push([sampleCode, severity, file, object, detail].map(csvCell).join(','));
    }
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/**
 * Validates limits, gates and pass sent by the page for quality:save-report.
 * @param {unknown} payload
 */
function validateReportExport(payload) {
  if (!isRecord(payload)) throw new Error('QUALITY_INVALID');
  const { limits, gates, pass } = payload;
  if (typeof pass !== 'boolean') throw new Error('QUALITY_INVALID');
  if (!isRecord(limits)) throw new Error('QUALITY_INVALID');

  /** @type {Record<string, number>} */
  const cleanLimits = {};
  for (const id of GATE_IDS) {
    const val = limits[id];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) throw new Error('QUALITY_INVALID');
    cleanLimits[id] = val;
  }

  if (!Array.isArray(gates) || gates.length !== GATE_IDS.length) throw new Error('QUALITY_INVALID');
  const seen = new Set();
  const cleanGates = [];
  for (const g of gates) {
    if (!isRecord(g)) throw new Error('QUALITY_INVALID');
    const { id, value, limit, op, pass: gatePass } = g;
    if (typeof id !== 'string' || !GATE_ID_SET.has(id) || seen.has(id)) throw new Error('QUALITY_INVALID');
    if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) throw new Error('QUALITY_INVALID');
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0) throw new Error('QUALITY_INVALID');
    if (op !== '<=' && op !== '>=') throw new Error('QUALITY_INVALID');
    if (gatePass !== null && typeof gatePass !== 'boolean') throw new Error('QUALITY_INVALID');
    seen.add(id);
    cleanGates.push({ id, value, limit, op, pass: gatePass });
  }
  return { limits: cleanLimits, gates: cleanGates, pass };
}

export function registerQualityHandlers() {
  // Thumbnails: veri-media://quality/<runId>/<index> resolves strictly to paths[index] of the current run.
  registerMediaHost('quality', async (url) => {
    const match = THUMB_PATH_RE.exec(url.pathname);
    if (!match || !currentRunId || match[1] !== currentRunId) return null;
    const index = Number(match[2]);
    if (!Number.isInteger(index) || index < 0 || index >= currentPaths.length) return null;
    const file = currentPaths[index];
    if (typeof file !== 'string' || !file) return null;
    const mime = IMAGE_MIME[path.extname(file).toLowerCase()];
    if (!mime) return null;
    try {
      const st = await stat(file);
      if (!st.isFile()) return null;
    } catch {
      return null;
    }
    return { file, mime };
  });

  ipcMain.handle('quality:pick', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || busy) return null;
    busy = true;
    try {
      const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
      if (picked.canceled || !picked.filePaths[0]) return null;
      const dir = picked.filePaths[0];
      const format = await detectFormat(dir);
      if (!VALID_FORMATS.has(format)) throw new Error('QUALITY_INVALID');
      const images = await listImages(dir);
      sourceDir = dir;
      sourceName = path.basename(dir);
      clearRunState();
      lastOutput = '';
      return { name: sourceName, format, images: images.length };
    } catch (err) {
      throw publicError(null, err);
    } finally {
      busy = false;
    }
  });

  ipcMain.handle('quality:run', async (event, options) => {
    if (busy) throw new Error('QUALITY_FAILED');
    if (!sourceDir) throw new Error('SOURCE_LOST');
    if (!isRecord(options)) throw new Error('QUALITY_INVALID');
    const { format, nearThreshold } = options;
    if (typeof format !== 'string' || !VALID_FORMATS.has(format)) throw new Error('QUALITY_INVALID');
    if (
      typeof nearThreshold !== 'number' ||
      !Number.isInteger(nearThreshold) ||
      nearThreshold < 0 ||
      nearThreshold > 32
    ) {
      throw new Error('QUALITY_INVALID');
    }

    busy = true;
    job = new AbortController();
    const { signal } = job;
    clearRunState();
    lastOutput = '';
    try {
      const onProgress = progressTo(event.sender, 'read');
      onProgress(0, 0, 'read');
      const res = await worker.ask({ type: 'analyze', dir: sourceDir, format, nearThreshold }, onProgress);
      if (signal.aborted) throw new Error('CANCELLED');
      if (!isRecord(res) || !isRecord(res.report) || !Array.isArray(res.paths)) {
        throw new Error('QUALITY_FAILED');
      }
      const runId = randomUUID();
      currentRunId = runId;
      currentPaths = res.paths.map((p) => (typeof p === 'string' ? p : ''));
      currentReport = res.report;
      return { ...res.report, runId };
    } catch (err) {
      clearRunState();
      throw publicError(signal, err);
    } finally {
      busy = false;
      job = null;
    }
  });

  ipcMain.handle('quality:cancel', () => {
    if (!job) return;
    job.abort();
    worker.tell({ type: 'cancel' });
  });

  ipcMain.handle('quality:clean', async (event, choices) => {
    if (busy) throw new Error('QUALITY_FAILED');
    if (!sourceDir || !currentRunId || !currentReport) throw new Error('SOURCE_LOST');
    if (!isRecord(choices)) throw new Error('QUALITY_INVALID');
    const { exact, near, leaks, labelErrors } = choices;
    if (
      typeof exact !== 'boolean' ||
      typeof near !== 'boolean' ||
      typeof leaks !== 'boolean' ||
      typeof labelErrors !== 'boolean' ||
      (!exact && !near && !leaks && !labelErrors)
    ) {
      throw new Error('QUALITY_INVALID');
    }

    busy = true;
    job = new AbortController();
    const { signal } = job;
    try {
      const onProgress = progressTo(event.sender, 'clean');
      onProgress(0, 0, 'clean');
      const res = await worker.ask(
        { type: 'clean', choices: { exact, near, leaks, labelErrors } },
        onProgress,
      );
      if (signal.aborted) throw new Error('CANCELLED');
      if (
        !isRecord(res) ||
        typeof res.folder !== 'string' ||
        !res.folder ||
        path.basename(res.folder) !== res.folder ||
        res.folder === '.' ||
        res.folder === '..' ||
        typeof res.copied !== 'number' ||
        typeof res.removed !== 'number'
      ) {
        throw new Error('QUALITY_FAILED');
      }
      lastOutput = path.join(path.dirname(sourceDir), res.folder);
      return { folder: res.folder, copied: res.copied, removed: res.removed };
    } catch (err) {
      throw publicError(signal, err);
    } finally {
      busy = false;
      job = null;
    }
  });

  ipcMain.handle('quality:save-report', async (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || busy) return null;
    if (!currentReport || !sourceName) throw new Error('SOURCE_LOST');
    const valid = validateReportExport(payload);

    busy = true;
    try {
      const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
      if (picked.canceled || !picked.filePaths[0]) return null;
      const outDir = picked.filePaths[0];
      const { runId: _drop, ...reportWithoutRunId } = currentReport;
      const reportDoc = {
        format: 'veri-etiketleme-quality',
        version: 1,
        createdAt: new Date().toISOString(),
        source: sourceName,
        report: reportWithoutRunId,
        limits: valid.limits,
        gates: valid.gates,
        pass: valid.pass,
      };
      const jsonText = `${JSON.stringify(reportDoc, null, 2)}\n`;
      const csvText = buildIssuesCsv(currentReport);
      await writeFile(path.join(outDir, 'quality-report.json'), jsonText, 'utf8');
      await writeFile(path.join(outDir, 'quality-issues.csv'), csvText, 'utf8');
      return { folder: path.basename(outDir), files: ['quality-report.json', 'quality-issues.csv'] };
    } catch (err) {
      throw publicError(null, err);
    } finally {
      busy = false;
    }
  });

  ipcMain.handle('quality:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));
}
