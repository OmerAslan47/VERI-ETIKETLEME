// Text NER & relation labels for the text-multimodal editor (slot `nlp`; Electron-free, tests: text-labels.test.js).
// One JSON sidecar next to each UTF-8 .txt file (<file name>.json, e.g. news.txt.json) holds spans and directed
// relations using Unicode code point offsets (Python str indices, after stripping any leading UTF-8 BOM).
// Unknown fields and unreadable/out-of-range spans or relations are kept unchanged; another tool's JSON is read-only.
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { comparePaths } from './labelme.js';

export const TEXT_EXTENSIONS = ['.txt'];
export const TEXT_TASKS = ['ner', 'relation'];
export const FORMAT = 'veri-etiketleme-text';
export const DIRECTIONS = ['auto', 'ltr', 'rtl'];
export const REL_DIRECTIONS = ['right', 'left', 'bi'];
export const EXPORT_FORMATS = ['doccano', 'labelstudio', 'brat', 'conll2003', 'hf', 'gliner'];
export const MAX_DOC_BYTES = 5 * 1024 * 1024;
const MAX_FILES = 100_000;
const MAX_SPANS = 100_000;
const MAX_RELATIONS = 200_000;
const MAX_LABEL = 256;
const MAX_CLASSES = 10_000;

/** @typedef {'auto' | 'ltr' | 'rtl'} TextDirection */
/** @typedef {'right' | 'left' | 'bi'} RelationDirection */
/** @typedef {{ id: string, start: number, end: number, label: string, text: string, source: 'manual' | 'auto', review: 'accepted' | 'pending', score?: number }} TextSpan */
/** @typedef {{ id: string, from: string, to: string, label: string, direction: RelationDirection, source: 'manual' | 'auto', review: 'accepted' | 'pending', score?: number }} TextRelation */
/** @typedef {{ stamp: number | null, direction: TextDirection, spans: TextSpan[], relations: TextRelation[] }} TextEdit */
/** @typedef {{ charLength: number, cpToU16: Int32Array, u16ToCp: Int32Array }} OffsetTable */
/** @typedef {{ rel: string, text: string, spans: TextSpan[], relations: TextRelation[] }} ExportDoc */

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v @returns {v is string} */
const isLabel = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= MAX_LABEL;
/** @param {unknown} v @returns {v is number} */
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const isHigh = (/** @type {number} */ c) => c >= 0xd800 && c <= 0xdbff;
const isLow = (/** @type {number} */ c) => c >= 0xdc00 && c <= 0xdfff;

/**
 * Builds bidirectional UTF-16 <-> Unicode code point lookup tables for `text`.
 * @param {string} text
 * @returns {OffsetTable}
 */
export function codePointTable(text) {
  const len = text.length;
  const u16ToCp = new Int32Array(len + 1);
  let cp = 0;
  for (let i = 0; i < len; ) {
    const step = i + 1 < len && isHigh(text.charCodeAt(i)) && isLow(text.charCodeAt(i + 1)) ? 2 : 1;
    u16ToCp[i] = cp;
    if (step === 2) u16ToCp[i + 1] = cp;
    i += step;
    cp++;
  }
  u16ToCp[len] = cp;
  const cpToU16 = new Int32Array(cp + 1);
  let c = 0;
  for (let i = 0; i < len; ) {
    cpToU16[c++] = i;
    const step = i + 1 < len && isHigh(text.charCodeAt(i)) && isLow(text.charCodeAt(i + 1)) ? 2 : 1;
    i += step;
  }
  cpToU16[cp] = len;
  return { charLength: cp, cpToU16, u16ToCp };
}

/**
 * Slices `text` by Unicode code point offsets `[start, end)`.
 * @param {string} text
 * @param {OffsetTable} table
 * @param {number} start
 * @param {number} end
 */
export function cpSlice(text, table, start, end) {
  const s = Math.max(0, Math.min(table.charLength, Math.trunc(start)));
  const e = Math.max(0, Math.min(table.charLength, Math.trunc(end)));
  return text.slice(table.cpToU16[s], table.cpToU16[e]);
}

/**
 * Reads a UTF-8 text file up to `maxBytes` (default 5 MB), rejecting invalid UTF-8 (TEXT_UNREADABLE)
 * and oversized files (TEXT_TOO_LARGE). Strips one leading UTF-8 BOM before offsets.
 * @param {string} file
 * @param {{ maxBytes?: number }} [options]
 */
export async function readTextDocument(file, { maxBytes = MAX_DOC_BYTES } = {}) {
  let info;
  try {
    info = await stat(file);
  } catch {
    throw new Error('TEXT_UNREADABLE');
  }
  if (!info.isFile()) throw new Error('TEXT_UNREADABLE');
  if (info.size > maxBytes) throw new Error('TEXT_TOO_LARGE');
  let buf;
  try {
    buf = await readFile(file);
  } catch {
    throw new Error('TEXT_UNREADABLE');
  }
  if (buf.byteLength > maxBytes) throw new Error('TEXT_TOO_LARGE');
  let raw;
  try {
    // fatal: true rejects invalid UTF-8 byte sequences instead of silently inserting U+FFFD.
    // ignoreBOM: true keeps U+FEFF so we strip exactly one leading BOM predictably.
    raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf);
  } catch {
    throw new Error('TEXT_UNREADABLE');
  }
  const text = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const table = codePointTable(text);
  return { text, charLength: table.charLength, table };
}

/**
 * Text files (.txt) under `dir` and its subfolders, in natural order. `labeled`: its sidecar JSON exists.
 * An unreadable subfolder is skipped; an unreadable `dir` throws TEXT_FOLDER_UNREADABLE.
 * @param {string} dir
 */
export async function listTextDocs(dir, { limit = MAX_FILES } = {}) {
  /** @type {{ rel: string, file: string, labeled: boolean }[]} */
  const files = [];
  let truncated = false;
  /** @param {string} folder @param {string} rel */
  async function walk(folder, rel) {
    const entries = await readdir(folder, { withFileTypes: true });
    const names = new Set(entries.filter((e) => e.isFile()).map((e) => e.name.toLowerCase()));
    for (const e of entries) {
      if (!e.isFile() || !TEXT_EXTENSIONS.includes(path.extname(e.name).toLowerCase())) continue;
      if (files.length >= limit) return void (truncated = true);
      files.push({
        rel: rel ? `${rel}/${e.name}` : e.name,
        file: path.join(folder, e.name),
        labeled: names.has(`${e.name.toLowerCase()}.json`),
      });
    }
    for (const e of entries) {
      if (e.isDirectory() && !truncated) await walk(path.join(folder, e.name), rel ? `${rel}/${e.name}` : e.name).catch(() => {});
    }
  }
  try {
    await walk(dir, '');
  } catch {
    throw new Error('TEXT_FOLDER_UNREADABLE');
  }
  files.sort((a, b) => comparePaths(a.rel, b.rel));
  return { files, truncated };
}

/** @param {string} docFile */
export const textLabelPath = (docFile) => `${docFile}.json`;

/**
 * Normalizes a single span or returns null when invalid or out of range.
 * @param {unknown} raw
 * @param {{ text?: string, table?: OffsetTable, charLength?: number, id?: string }} [options]
 * @returns {TextSpan | null}
 */
function normalizeSpan(raw, { text, table, charLength, id } = {}) {
  if (!isRecord(raw)) return null;
  const sid = id ?? raw.id;
  if (typeof sid !== 'string' || !sid || sid.length > 64) return null;
  const { start, end, label, source = 'manual', review = 'accepted', score } = raw;
  if (!Number.isInteger(start) || !Number.isInteger(end) || Number(start) < 0 || Number(end) <= Number(start)) return null;
  if (charLength !== undefined && Number(end) > charLength) return null;
  if (!isLabel(label)) return null;
  if ((source !== 'manual' && source !== 'auto') || (review !== 'accepted' && review !== 'pending')) return null;
  if (score !== undefined && !(finite(score) && score >= 0 && score <= 1)) return null;
  const s = Number(start);
  const e = Number(end);
  const spanText = text !== undefined && table !== undefined ? cpSlice(text, table, s, e) : (typeof raw.text === 'string' ? raw.text : '');
  return {
    id: sid,
    start: s,
    end: e,
    label: label.trim(),
    text: spanText,
    source,
    review,
    ...(score !== undefined ? { score } : {}),
  };
}

/**
 * Normalizes a single relation or returns null when invalid or dangling.
 * @param {unknown} raw
 * @param {{ spanIds: Set<string>, id?: string }} options
 * @returns {TextRelation | null}
 */
function normalizeRelation(raw, { spanIds, id }) {
  if (!isRecord(raw)) return null;
  const rid = id ?? raw.id;
  if (typeof rid !== 'string' || !rid || rid.length > 64) return null;
  const { from, to, label, direction = 'right', source = 'manual', review = 'accepted', score } = raw;
  if (typeof from !== 'string' || typeof to !== 'string' || !from || !to || from === to) return null;
  if (!spanIds.has(from) || !spanIds.has(to)) return null;
  if (!isLabel(label)) return null;
  if (direction !== 'right' && direction !== 'left' && direction !== 'bi') return null;
  if ((source !== 'manual' && source !== 'auto') || (review !== 'accepted' && review !== 'pending')) return null;
  if (score !== undefined && !(finite(score) && score >= 0 && score <= 1)) return null;
  return {
    id: rid,
    from,
    to,
    label: label.trim(),
    direction,
    source,
    review,
    ...(score !== undefined ? { score } : {}),
  };
}

/** @param {string} from @param {string} to @param {string} label */
const relKey = (from, to, label) => `${from}\0${to}\0${label}`;

/**
 * Splits stored spans and relations into editable ones (with deterministic stable ids s<n>/r<n> when missing
 * or repeated) and kept ones left untouched on save (including out-of-range spans if the document got shorter).
 * @param {unknown[]} storedSpans
 * @param {unknown[]} storedRelations
 * @param {{ text?: string, table?: OffsetTable, charLength?: number }} [options]
 */
function splitSidecar(storedSpans, storedRelations, options = {}) {
  /** @type {TextSpan[]} */
  const spans = [];
  /** @type {Map<string, Record<string, unknown>>} */
  const spanById = new Map();
  /** @type {unknown[]} */
  const keptSpans = [];
  const seenSpans = new Set(storedSpans.map((r) => (isRecord(r) && typeof r.id === 'string' ? r.id : '')));
  const usedSpans = new Set();

  storedSpans.forEach((raw, i) => {
    let id = isRecord(raw) && typeof raw.id === 'string' && raw.id && raw.id.length <= 64 && !usedSpans.has(raw.id) ? raw.id : `s${i + 1}`;
    if (!(isRecord(raw) && raw.id === id)) while (seenSpans.has(id) || usedSpans.has(id)) id += '_';
    const span = normalizeSpan(raw, { ...options, id });
    if (!span) return void keptSpans.push(raw);
    usedSpans.add(id);
    spans.push(span);
    spanById.set(id, /** @type {Record<string, unknown>} */ (raw));
  });

  /** @type {TextRelation[]} */
  const relations = [];
  /** @type {Map<string, Record<string, unknown>>} */
  const relById = new Map();
  /** @type {unknown[]} */
  const keptRelations = [];
  const seenRels = new Set(storedRelations.map((r) => (isRecord(r) && typeof r.id === 'string' ? r.id : '')));
  const usedRels = new Set();
  const seenTriples = new Set();

  storedRelations.forEach((raw, i) => {
    let id = isRecord(raw) && typeof raw.id === 'string' && raw.id && raw.id.length <= 64 && !usedRels.has(raw.id) ? raw.id : `r${i + 1}`;
    if (!(isRecord(raw) && raw.id === id)) while (seenRels.has(id) || usedRels.has(id)) id += '_';
    const rel = normalizeRelation(raw, { spanIds: usedSpans, id });
    if (!rel) return void keptRelations.push(raw);
    const triple = relKey(rel.from, rel.to, rel.label);
    if (seenTriples.has(triple)) return void keptRelations.push(raw);
    seenTriples.add(triple);
    usedRels.add(id);
    relations.push(rel);
    relById.set(id, /** @type {Record<string, unknown>} */ (raw));
  });

  const reservedSpans = new Set();
  for (const raw of keptSpans) {
    if (isRecord(raw) && typeof raw.id === 'string' && raw.id && !usedSpans.has(raw.id)) reservedSpans.add(raw.id);
  }
  const reservedRels = new Set();
  for (const raw of keptRelations) {
    if (!isRecord(raw)) continue;
    if (typeof raw.id === 'string' && raw.id && !usedRels.has(raw.id)) reservedRels.add(raw.id);
    if (typeof raw.from === 'string' && raw.from && !usedSpans.has(raw.from)) reservedSpans.add(raw.from);
    if (typeof raw.to === 'string' && raw.to && !usedSpans.has(raw.to)) reservedSpans.add(raw.to);
  }

  return {
    spans,
    spanById,
    keptSpans,
    relations,
    relById,
    keptRelations,
    reserved: { spans: [...reservedSpans], relations: [...reservedRels] },
  };
}

/** @param {string} text */
function parseLabelFile(text) {
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('LABEL_INVALID');
  }
  if (!isRecord(data) || data.format !== FORMAT || !Array.isArray(data.spans)) throw new Error('LABEL_INVALID');
  if (data.relations !== undefined && !Array.isArray(data.relations)) throw new Error('LABEL_INVALID');
  return /** @type {Record<string, unknown> & { spans: unknown[], relations?: unknown[] }} */ (data);
}

/** @param {string} file */
async function readCurrent(file) {
  try {
    // stat before reading so any modification in between yields a stale stamp and fails safely with LABEL_CONFLICT.
    const mtime = (await stat(file)).mtimeMs;
    return { mtime, data: parseLabelFile(await readFile(file, 'utf8')) };
  } catch (err) {
    if (err instanceof Error && err.message === 'LABEL_INVALID') throw err;
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return { mtime: null, data: null };
    throw new Error('LABEL_UNREADABLE');
  }
}

/**
 * Reads the sidecar label file of a text document.
 * Out-of-range spans (when `charLength` is shorter) and unreadable entries are kept untouched and counted in `kept`.
 * Throws LABEL_INVALID (not ours or malformed JSON) or LABEL_UNREADABLE.
 * @param {string} docFile
 * @param {{ text?: string, table?: OffsetTable, charLength?: number }} [doc]
 */
export async function readTextLabels(docFile, doc = {}) {
  const { mtime, data } = await readCurrent(textLabelPath(docFile));
  if (!data) {
    return {
      stamp: null,
      direction: /** @type {TextDirection} */ ('auto'),
      spans: /** @type {TextSpan[]} */ ([]),
      relations: /** @type {TextRelation[]} */ ([]),
      kept: 0,
      reserved: { spans: /** @type {string[]} */ ([]), relations: /** @type {string[]} */ ([]) },
      charLength: null,
    };
  }
  const savedLen = Number.isInteger(data.charLength) && Number(data.charLength) >= 0 ? Number(data.charLength) : null;
  const charLength = doc.charLength ?? savedLen ?? undefined;
  const { spans, keptSpans, relations, keptRelations, reserved } = splitSidecar(data.spans, data.relations ?? [], {
    text: doc.text,
    table: doc.table,
    charLength,
  });
  const direction = /** @type {TextDirection} */ (DIRECTIONS.includes(String(data.direction)) ? data.direction : 'auto');
  return {
    stamp: mtime,
    direction,
    spans,
    relations,
    kept: keptSpans.length + keptRelations.length,
    reserved,
    charLength: savedLen,
  };
}

/**
 * Validates a save request from the page against the actual document text and length.
 * Recomputes each span's `text` from the document slice. Throws TEXT_BAD_REQUEST on invalid data
 * or if a span/relation id collides with a reserved (kept) id.
 * @param {unknown} value
 * @param {{ text: string, table: OffsetTable, charLength: number }} doc
 * @param {{ spans?: Iterable<string>, relations?: Iterable<string> }} [reserved]
 * @returns {TextEdit}
 */
export function checkTextEdit(value, doc, reserved) {
  const bad = () => new Error('TEXT_BAD_REQUEST');
  if (!isRecord(value)) throw bad();
  const { stamp, direction, spans, relations } = value;
  if (!(stamp === null || finite(stamp))) throw bad();
  if (direction !== 'auto' && direction !== 'ltr' && direction !== 'rtl') throw bad();
  if (!Array.isArray(spans) || spans.length > MAX_SPANS) throw bad();
  if (!Array.isArray(relations) || relations.length > MAX_RELATIONS) throw bad();

  const reservedSpans = new Set(reserved?.spans ?? []);
  const reservedRels = new Set(reserved?.relations ?? []);

  const spanIds = new Set();
  const checkedSpans = Array.from(spans, (raw) => {
    const s = normalizeSpan(raw, doc);
    if (!s || spanIds.has(s.id) || reservedSpans.has(s.id)) throw bad();
    spanIds.add(s.id);
    return s;
  });

  const relIds = new Set();
  const triples = new Set();
  const checkedRelations = Array.from(relations, (raw) => {
    const r = normalizeRelation(raw, { spanIds });
    if (!r || relIds.has(r.id) || reservedRels.has(r.id)) throw bad();
    const triple = relKey(r.from, r.to, r.label);
    if (triples.has(triple)) throw bad();
    triples.add(triple);
    relIds.add(r.id);
    return r;
  });

  return { stamp, direction, spans: checkedSpans, relations: checkedRelations };
}

/**
 * Writes the editor's spans and relations into `<doc file>.json`.
 * Re-reads before writing (LABEL_CONFLICT if changed/created/deleted since `stamp`), preserves unknown top-level
 * and per-item fields, appends kept spans/relations unchanged, rejects edits whose ids collide with kept ids
 * (TEXT_BAD_REQUEST), creates no file for an unlabeled document, and writes atomically through a temporary file + rename.
 * @param {string} docFile
 * @param {TextEdit} edit checked by checkTextEdit
 * @param {{ text: string, table: OffsetTable, charLength: number }} doc
 */
export async function writeTextLabels(docFile, edit, doc) {
  const file = textLabelPath(docFile);
  const { mtime, data } = await readCurrent(file).catch((err) => {
    throw err.message === 'LABEL_INVALID' ? err : new Error('LABEL_SAVE_FAILED');
  });
  if (mtime !== edit.stamp) throw new Error('LABEL_CONFLICT');
  const { spanById, keptSpans, relById, keptRelations, reserved } = data
    ? splitSidecar(data.spans, data.relations ?? [], doc)
    : { spanById: new Map(), keptSpans: [], relById: new Map(), keptRelations: [], reserved: { spans: [], relations: [] } };
  const reservedSpans = new Set(reserved.spans);
  const reservedRels = new Set(reserved.relations);
  if (edit.spans.some((s) => reservedSpans.has(s.id)) || edit.relations.some((r) => reservedRels.has(r.id))) {
    throw new Error('TEXT_BAD_REQUEST');
  }
  const spans = [...edit.spans.map((s) => ({ ...spanById.get(s.id), ...s })), ...keptSpans];
  const relations = [...edit.relations.map((r) => ({ ...relById.get(r.id), ...r })), ...keptRelations];
  if (!data && spans.length === 0 && relations.length === 0) return { stamp: null };

  const out = {
    ...data,
    format: FORMAT,
    version: 1,
    file: path.basename(docFile),
    charLength: doc.charLength,
    direction: edit.direction,
    spans,
    relations,
  };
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

/**
 * Collects span and relation labels across a folder's labeled files (first `limit` files).
 * @param {{ file: string, labeled: boolean }[]} files
 */
export async function folderVocabulary(files, limit = 5000) {
  /** @type {{ spans: Set<string>, relations: Set<string> }} */
  const v = { spans: new Set(), relations: new Set() };
  for (const { file } of files.filter((f) => f.labeled).slice(0, limit)) {
    const read = await readTextLabels(file).catch(() => null);
    if (!read) continue;
    for (const s of read.spans) v.spans.add(s.label);
    for (const r of read.relations) v.relations.add(r.label);
  }
  return {
    spans: [...v.spans].sort((a, b) => a.localeCompare(b)),
    relations: [...v.relations].sort((a, b) => a.localeCompare(b)),
  };
}

// ---------- Model hooks (schemaVersion: 1, tasks: ["ner", "relation"]) ----------

/** @param {unknown} arr */
function checkClassList(arr) {
  if (!Array.isArray(arr) || arr.length > MAX_CLASSES) return null;
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    if (!isLabel(item)) return null;
    const clean = item.trim();
    if (seen.has(clean)) return null;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Validates a text model hook's `info` reply.
 * Error reply -> HOOK_ERROR:<msg>; malformed -> HOOK_INVALID_RESPONSE.
 * @param {unknown} value
 */
export function validateTextInfo(value) {
  if (isRecord(value) && value.schemaVersion === 1 && typeof value.error === 'string') {
    throw new Error(`HOOK_ERROR:${value.error.replace(/[\r\n]+/g, ' ').trim().slice(0, 300)}`);
  }
  const invalid = () => new Error('HOOK_INVALID_RESPONSE');
  if (!isRecord(value) || value.schemaVersion !== 1 || !isLabel(value.modelId) || !isLabel(value.modelVersion)) throw invalid();
  const { tasks, runtime, zeroShot, classes, relationClasses } = value;
  if (!Array.isArray(tasks) || tasks.length === 0 || !tasks.every((t) => TEXT_TASKS.includes(t)) || new Set(tasks).size !== tasks.length) {
    throw invalid();
  }
  if (runtime !== undefined && runtime !== null && !isLabel(runtime)) throw invalid();
  if (zeroShot !== undefined && typeof zeroShot !== 'boolean') throw invalid();
  const cleanClasses = classes === undefined ? undefined : checkClassList(classes);
  if (classes !== undefined && cleanClasses === null) throw invalid();
  const cleanRelClasses = relationClasses === undefined ? undefined : checkClassList(relationClasses);
  if (relationClasses !== undefined && cleanRelClasses === null) throw invalid();

  return {
    schemaVersion: 1,
    modelId: value.modelId.trim(),
    modelVersion: value.modelVersion.trim(),
    ...(runtime ? { runtime: String(runtime).trim() } : {}),
    tasks: /** @type {('ner' | 'relation')[]} */ (tasks),
    ...(zeroShot !== undefined ? { zeroShot } : {}),
    ...(cleanClasses ? { classes: cleanClasses } : {}),
    ...(cleanRelClasses ? { relationClasses: cleanRelClasses } : {}),
  };
}

/**
 * Validates a text model hook's `predict` reply against the document.
 * Spans and relations become `source: "auto"`, `review: "pending"`; out-of-range, zero-width,
 * dangling, or duplicate-triple predictions are dropped and counted.
 * @param {unknown} reply
 * @param {{ modelId: string, modelVersion: string }} info
 * @param {{ text: string, table: OffsetTable, charLength: number }} doc
 */
export function checkTextPrediction(reply, info, doc) {
  if (isRecord(reply) && reply.schemaVersion === 1 && typeof reply.error === 'string') {
    throw new Error(`HOOK_ERROR:${reply.error.replace(/[\r\n]+/g, ' ').trim().slice(0, 300)}`);
  }
  const same = (/** @type {unknown} */ v, /** @type {string} */ want) => typeof v === 'string' && v.trim() === want;
  if (!isRecord(reply) || reply.schemaVersion !== 1 || !same(reply.modelId, info.modelId) || !same(reply.modelVersion, info.modelVersion)) {
    throw new Error('HOOK_INVALID_RESPONSE');
  }
  const { spans: rawSpans = [], relations: rawRels = [] } = reply;
  if (!Array.isArray(rawSpans) || rawSpans.length > MAX_SPANS || !Array.isArray(rawRels) || rawRels.length > MAX_RELATIONS) {
    throw new Error('HOOK_INVALID_RESPONSE');
  }

  /** @type {TextSpan[]} */
  const spans = [];
  const spanIds = new Set();
  const declaredIds = new Set(rawSpans.map((r) => (isRecord(r) && typeof r.id === 'string' ? r.id : '')));
  rawSpans.forEach((raw, i) => {
    let id = isRecord(raw) && typeof raw.id === 'string' && raw.id && raw.id.length <= 64 && !spanIds.has(raw.id) ? raw.id : `h${i + 1}`;
    if (!(isRecord(raw) && raw.id === id)) while (declaredIds.has(id) || spanIds.has(id)) id += '_';
    const s = normalizeSpan(isRecord(raw) ? { ...raw, source: 'auto', review: 'pending' } : raw, { ...doc, id });
    if (!s) return;
    spanIds.add(id);
    spans.push(s);
  });

  /** @type {TextRelation[]} */
  const relations = [];
  const triples = new Set();
  rawRels.forEach((raw, i) => {
    const r = normalizeRelation(isRecord(raw) ? { ...raw, source: 'auto', review: 'pending' } : raw, { spanIds, id: `hr${i + 1}` });
    if (!r) return;
    const triple = relKey(r.from, r.to, r.label);
    if (triples.has(triple)) return;
    triples.add(triple);
    relations.push(r);
  });

  const droppedSpans = rawSpans.length - spans.length;
  const droppedRelations = rawRels.length - relations.length;
  return { spans, relations, droppedSpans, droppedRelations, dropped: droppedSpans + droppedRelations };
}

// ---------- Built-in tokenizer & Exports ----------

const TOKEN_RE = /[\p{L}\p{M}\p{N}]+|[^\s]/gu;
const LINE_SPLIT_RE = /\r\n|\n|\r/g;

/**
 * Splits `text` into sentences (lines) and tokenizes each non-empty line: runs of `\p{L}\p{M}\p{N}` are
 * one token; every other non-space code point is its own token. Token offsets are document-wide Unicode code points.
 * @param {string} text
 * @param {OffsetTable} table
 */
export function tokenizeLines(text, table) {
  /** @type {{ lineIndex: number, tokens: { text: string, start: number, end: number }[] }[]} */
  const sentences = [];
  LINE_SPLIT_RE.lastIndex = 0;
  let u16 = 0;
  let lineIndex = 0;
  /** @type {RegExpExecArray | null} */
  let sep;
  const pushLine = (/** @type {number} */ lineU16Start, /** @type {number} */ lineU16End, /** @type {number} */ idx) => {
    const lineText = text.slice(lineU16Start, lineU16End);
    TOKEN_RE.lastIndex = 0;
    /** @type {{ text: string, start: number, end: number }[]} */
    const tokens = [];
    /** @type {RegExpExecArray | null} */
    let m;
    while ((m = TOKEN_RE.exec(lineText)) !== null) {
      const startU16 = lineU16Start + m.index;
      const endU16 = startU16 + m[0].length;
      tokens.push({
        text: m[0],
        start: table.u16ToCp[startU16],
        end: table.u16ToCp[endU16],
      });
    }
    if (tokens.length > 0) sentences.push({ lineIndex: idx, tokens });
  };
  while ((sep = LINE_SPLIT_RE.exec(text)) !== null) {
    pushLine(u16, sep.index, lineIndex++);
    u16 = sep.index + sep[0].length;
  }
  pushLine(u16, text.length, lineIndex);
  return sentences;
}

const xml = (/** @type {string} */ s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const noSpace = (/** @type {string} */ s) => s.trim().replace(/\s+/g, '_');
const singleLine = (/** @type {string} */ s) => s.replace(/[\r\n\t]+/g, ' ');
const byStart = (/** @type {TextSpan} */ a, /** @type {TextSpan} */ b) => a.start - b.start || b.end - a.end || a.id.localeCompare(b.id);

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
 * Label Studio XML config for NER spans + relations (<Labels>, optional <Relations>, <Text>).
 * @param {{ spans: string[], relations: string[] }} vocab
 */
export function labelStudioConfig(vocab) {
  const spanLabels = vocab.spans.length ? vocab.spans : [];
  const relLabels = vocab.relations.length ? vocab.relations : [];
  return [
    '<View>',
    ...(spanLabels.length
      ? ['  <Labels name="label" toName="text">', ...spanLabels.map((l) => `    <Label value="${xml(l)}"/>`), '  </Labels>']
      : []),
    ...(relLabels.length
      ? ['  <Relations>', ...relLabels.map((l) => `    <Relation value="${xml(l)}"/>`), '  </Relations>']
      : []),
    '  <Text name="text" value="$text"/>',
    '</View>',
    '',
  ].join('\n');
}

/**
 * Maps accepted spans onto a document's tokenized sentences.
 * Returns per-sentence GLiNER spans (keeping overlaps, inclusive token ends) and per-sentence IOB2 tags
 * (keeping longest span, ties -> earlier start, counting dropped overlaps), plus widened span count.
 * @param {{ lineIndex: number, tokens: { text: string, start: number, end: number }[] }[]} sentences
 * @param {TextSpan[]} acceptedSpans
 */
function alignToTokens(sentences, acceptedSpans) {
  let widenedSpans = 0;
  let overlapsDropped = 0;

  /** @type {Map<number, { startTok: number, endTok: number, span: TextSpan }[]>} */
  const perSent = new Map();
  for (let si = 0; si < sentences.length; si++) perSent.set(si, []);

  for (const span of acceptedSpans) {
    let spanWidened = false;
    for (let si = 0; si < sentences.length; si++) {
      const toks = sentences[si].tokens;
      if (toks[toks.length - 1].end <= span.start || toks[0].start >= span.end) continue;
      let first = -1;
      let last = -1;
      for (let ti = 0; ti < toks.length; ti++) {
        if (toks[ti].end > span.start && toks[ti].start < span.end) {
          if (first === -1) first = ti;
          last = ti;
        }
      }
      if (first !== -1) {
        if (toks[first].start < span.start || toks[last].end > span.end) spanWidened = true;
        perSent.get(si)?.push({ startTok: first, endTok: last, span });
      }
    }
    if (spanWidened) widenedSpans++;
  }

  const aligned = sentences.map((sent, si) => {
    const entries = perSent.get(si) ?? [];
    // GLiNER preserves all aligned spans (sorted by startTok asc, endTok asc) with inclusive token ends.
    const glinerNer = [...entries]
      .sort((a, b) => a.startTok - b.startTok || a.endTok - b.endTok || a.span.id.localeCompare(b.span.id))
      .map((e) => [e.startTok, e.endTok, e.span.label]);

    // IOB2 cannot represent overlapping spans: keep longest (by code point length), ties -> earlier start.
    const ranked = [...entries].sort(
      (a, b) =>
        (b.span.end - b.span.start) - (a.span.end - a.span.start) ||
        a.span.start - b.span.start ||
        a.span.id.localeCompare(b.span.id),
    );
    const used = new Uint8Array(sent.tokens.length);
    const tags = new Array(sent.tokens.length).fill('O');
    for (const e of ranked) {
      let conflict = false;
      for (let t = e.startTok; t <= e.endTok; t++) {
        if (used[t]) {
          conflict = true;
          break;
        }
      }
      if (conflict) {
        overlapsDropped++;
        continue;
      }
      for (let t = e.startTok; t <= e.endTok; t++) {
        used[t] = 1;
        tags[t] = t === e.startTok ? `B-${e.span.label}` : `I-${e.span.label}`;
      }
    }
    return { lineIndex: sent.lineIndex, tokens: sent.tokens, tags, glinerNer };
  });

  return { aligned, widenedSpans, overlapsDropped };
}

/**
 * Exports labeled documents into `outDir` in the selected formats (default: all 6).
 * Formats: doccano.jsonl, labelstudio.json + labelstudio-config.xml, brat/<flat>.txt+.ann+annotation.conf,
 * conll2003.conll, hf_token_cls.jsonl + hf_labels.json, gliner_train.json.
 * Pending predictions only appear in `labelstudio.json` `predictions`. All offsets are Unicode code points.
 * @param {ExportDoc[]} items
 * @param {string} outDir
 * @param {string[]} [formats]
 */
export async function exportTextLabels(items, outDir, formats = EXPORT_FORMATS) {
  const chosen = new Set(formats.filter((f) => EXPORT_FORMATS.includes(f)));
  if (chosen.size === 0) throw new Error('TEXT_BAD_REQUEST');

  /** @type {Set<string>} */
  const allSpanLabels = new Set();
  /** @type {Set<string>} */
  const allRelLabels = new Set();
  /** @type {Set<string>} */
  const acceptedSpanLabels = new Set();
  /** @type {Set<string>} */
  const acceptedRelLabels = new Set();

  /** @type {string[]} */
  const doccanoLines = [];
  /** @type {unknown[]} */
  const lsTasks = [];
  /** @type {[string, string][]} */
  const bratFiles = [];
  /** @type {string[]} */
  const conllBlocks = [];
  /** @type {{ id: string, tokens: string[], tags: string[] }[]} */
  const hfRows = [];
  /** @type {{ tokenized_text: string[], ner: (string | number)[][] }[]} */
  const glinerRows = [];

  const flatName = namer();
  let totalAcceptedSpans = 0;
  let totalAcceptedRels = 0;
  let totalPending = 0;
  let overlapsDropped = 0;
  let widenedSpans = 0;

  for (const item of items) {
    const table = codePointTable(item.text);
    const acceptedSpans = item.spans.filter((s) => s.review === 'accepted').sort(byStart);
    const pendingSpans = item.spans.filter((s) => s.review === 'pending').sort(byStart);
    const acceptedIds = new Set(acceptedSpans.map((s) => s.id));
    const pendingIds = new Set(pendingSpans.map((s) => s.id));

    const acceptedRels = item.relations.filter((r) => r.review === 'accepted' && acceptedIds.has(r.from) && acceptedIds.has(r.to));
    const pendingRels = item.relations.filter((r) => r.review === 'pending' && pendingIds.has(r.from) && pendingIds.has(r.to));

    totalAcceptedSpans += acceptedSpans.length;
    totalAcceptedRels += acceptedRels.length;
    totalPending += pendingSpans.length + item.relations.filter((r) => r.review === 'pending').length;

    for (const s of item.spans) allSpanLabels.add(s.label);
    for (const s of acceptedSpans) acceptedSpanLabels.add(s.label);
    for (const r of acceptedRels) {
      allRelLabels.add(r.label);
      acceptedRelLabels.add(r.label);
    }
    for (const r of pendingRels) allRelLabels.add(r.label);

    // 1. doccano.jsonl (entities + relations form)
    if (chosen.has('doccano')) {
      const idMap = new Map();
      const entities = acceptedSpans.map((s, idx) => {
        idMap.set(s.id, idx);
        return { id: idx, start_offset: s.start, end_offset: s.end, label: s.label };
      });
      const relations = acceptedRels.map((r, idx) => ({
        id: idx,
        from_id: r.direction === 'left' ? idMap.get(r.to) : idMap.get(r.from),
        to_id: r.direction === 'left' ? idMap.get(r.from) : idMap.get(r.to),
        type: r.label,
      }));
      doccanoLines.push(JSON.stringify({ text: item.text, entities, relations }));
    }

    // 2. Label Studio JSON
    if (chosen.has('labelstudio')) {
      const toResults = (/** @type {TextSpan[]} */ spans, /** @type {TextRelation[]} */ rels) => [
        ...spans.map((s) => ({
          id: s.id,
          from_name: 'label',
          to_name: 'text',
          type: 'labels',
          value: { start: s.start, end: s.end, text: cpSlice(item.text, table, s.start, s.end), labels: [s.label] },
        })),
        ...rels.map((r) => ({
          from_id: r.from,
          to_id: r.to,
          type: 'relation',
          direction: r.direction,
          labels: [r.label],
        })),
      ];
      lsTasks.push({
        data: { text: item.text, file: item.rel },
        annotations: [{ result: toResults(acceptedSpans, acceptedRels) }],
        ...(pendingSpans.length
          ? { predictions: [{ model_version: 'pre-label', result: toResults(pendingSpans, pendingRels) }] }
          : {}),
      });
    }

    // 3. brat standoff
    if (chosen.has('brat')) {
      const noExt = item.rel.toLowerCase().endsWith('.txt') ? item.rel.slice(0, -4) : item.rel;
      const flat = flatName(noExt.replace(/[\\/]/g, '__'));
      const tMap = new Map();
      /** @type {string[]} */
      const annLines = [];
      acceptedSpans.forEach((s, idx) => {
        const tid = `T${idx + 1}`;
        tMap.set(s.id, tid);
        const slice = singleLine(cpSlice(item.text, table, s.start, s.end));
        annLines.push(`${tid}\t${noSpace(s.label)} ${s.start} ${s.end}\t${slice}`);
      });
      acceptedRels.forEach((r, idx) => {
        const arg1 = r.direction === 'left' ? tMap.get(r.to) : tMap.get(r.from);
        const arg2 = r.direction === 'left' ? tMap.get(r.from) : tMap.get(r.to);
        annLines.push(`R${idx + 1}\t${noSpace(r.label)} Arg1:${arg1} Arg2:${arg2}`);
      });
      bratFiles.push([`brat/${flat}.txt`, item.text]);
      bratFiles.push([`brat/${flat}.ann`, annLines.length ? `${annLines.join('\n')}\n` : '']);
    }

    // 4, 5, 6. Token-based formats (CoNLL-2003, HuggingFace token_cls, GLiNER)
    if (chosen.has('conll2003') || chosen.has('hf') || chosen.has('gliner')) {
      const sentences = tokenizeLines(item.text, table);
      const { aligned, widenedSpans: w, overlapsDropped: o } = alignToTokens(sentences, acceptedSpans);
      widenedSpans += w;
      if (chosen.has('conll2003') || chosen.has('hf')) overlapsDropped += o;

      if (chosen.has('conll2003')) {
        const sentTexts = aligned.map((sent) =>
          sent.tokens
            .map((tok, ti) => {
              const tag = sent.tags[ti] === 'O' ? 'O' : `${sent.tags[ti].slice(0, 2)}${noSpace(sent.tags[ti].slice(2))}`;
              return `${tok.text} -X- _ ${tag}`;
            })
            .join('\n'),
        );
        conllBlocks.push(['-DOCSTART- -X- O', ...sentTexts].join('\n\n'));
      }
      if (chosen.has('hf')) {
        for (const sent of aligned) {
          hfRows.push({
            id: `${item.rel}#${sent.lineIndex}`,
            tokens: sent.tokens.map((t) => t.text),
            tags: sent.tags,
          });
        }
      }
      if (chosen.has('gliner')) {
        for (const sent of aligned) {
          glinerRows.push({
            tokenized_text: sent.tokens.map((t) => t.text),
            ner: sent.glinerNer,
          });
        }
      }
    }
  }

  /** @type {[string, string][]} */
  const files = [];

  if (chosen.has('doccano')) {
    files.push(['doccano.jsonl', doccanoLines.length ? `${doccanoLines.join('\n')}\n` : '']);
  }
  if (chosen.has('labelstudio')) {
    const sortedVocab = {
      spans: [...allSpanLabels].sort((a, b) => a.localeCompare(b)),
      relations: [...allRelLabels].sort((a, b) => a.localeCompare(b)),
    };
    files.push(['labelstudio.json', `${JSON.stringify(lsTasks, null, 2)}\n`]);
    files.push(['labelstudio-config.xml', labelStudioConfig(sortedVocab)]);
  }
  if (chosen.has('brat')) {
    const entities = [...acceptedSpanLabels].map(noSpace).sort((a, b) => a.localeCompare(b));
    const rels = [...acceptedRelLabels].map(noSpace).sort((a, b) => a.localeCompare(b));
    const conf = [
      '[entities]',
      ...entities,
      '',
      '[relations]',
      ...rels.map((r) => `${r}\tArg1:<ENTITY>, Arg2:<ENTITY>`),
      '',
      '[events]',
      '',
      '[attributes]',
      '',
    ].join('\n');
    files.push(['brat/annotation.conf', conf]);
    files.push(...bratFiles);
  }
  if (chosen.has('conll2003')) {
    files.push(['conll2003.conll', conllBlocks.length ? `${conllBlocks.join('\n\n')}\n` : '']);
  }
  if (chosen.has('hf')) {
    const sortedLabels = [...acceptedSpanLabels].sort((a, b) => a.localeCompare(b));
    const labelList = ['O', ...sortedLabels.flatMap((l) => [`B-${l}`, `I-${l}`])];
    const tagToId = new Map(labelList.map((l, i) => [l, i]));
    files.push(['hf_labels.json', `${JSON.stringify(labelList, null, 2)}\n`]);
    const lines = hfRows.map((r) => JSON.stringify({ id: r.id, tokens: r.tokens, ner_tags: r.tags.map((t) => tagToId.get(t) ?? 0) }));
    files.push(['hf_token_cls.jsonl', lines.length ? `${lines.join('\n')}\n` : '']);
  }
  if (chosen.has('gliner')) {
    files.push(['gliner_train.json', `${JSON.stringify(glinerRows, null, 2)}\n`]);
  }

  for (const [name, content] of files) {
    await mkdir(path.dirname(path.join(outDir, name)), { recursive: true });
    await writeFile(path.join(outDir, name), content, 'utf8');
  }

  return {
    written: files.map(([name]) => name),
    files: items.length,
    spans: totalAcceptedSpans,
    relations: totalAcceptedRels,
    pending: totalPending,
    warnings: { overlapsDropped, widenedSpans },
  };
}
