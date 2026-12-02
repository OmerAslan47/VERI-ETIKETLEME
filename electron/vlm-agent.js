// VLM & agent data core (module `text-multimodal`, slot `vlm-agent`; Electron-free, tests: vlm-agent.test.js).
// Supports two workflows:
//   1. Image + chat + grounding: folder of images, sidecar `<full image name>.vlm.json` (format "veri-etiketleme-vlm",
//      kind "image-chat"), pixel-space bbox/point regions clamped to [0,w]x[0,h], caption, and messages with [rN] links.
//   2. Trajectory review: folder of JSON trajectories, read-only source files (never written), sidecar
//      `<trajectory name>.review.json` (kind "trajectory-review") with per-step verdicts, error types, and corrections.
// Exports accepted (non-pending) data to LLaVA, ShareGPT, OpenAI chat JSONL, Qwen2.5-VL, Qwen3-VL, Florence-2,
// OS-Atlas, and trajectory/rejected JSONL. Validates local prelabel hooks (`prelabel.js`).
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { imageSize } from './convert.js';
import { comparePaths, IMAGE_EXTENSIONS, isMaskFile } from './labelme.js';

export const FORMAT = 'veri-etiketleme-vlm';
export const VERSION = 1;
export const VLM_TASKS = ['caption', 'vqa', 'grounding', 'trajectory-judge'];
export const ACTION_TYPES = [
  'click',
  'double_click',
  'right_click',
  'type',
  'scroll',
  'drag',
  'key',
  'wait',
  'finish',
  'tool',
];
export const VERDICTS = ['correct', 'incorrect', 'unsure'];
export const ERROR_TYPES = ['wrong_target', 'wrong_action', 'hallucination', 'loop', 'other'];
export const MESSAGE_ROLES = ['user', 'assistant', 'tool'];
export const EXPORT_FORMATS = [
  'llava',
  'sharegpt',
  'openai',
  'qwen25vl',
  'qwen3vl',
  'florence2',
  'osatlas',
  'trajectories',
];

const MAX_FILES = 100_000;
export const MAX_STEPS = 2000;
const MAX_REGIONS = 10_000;
const MAX_MESSAGES = 10_000;
const MAX_LABEL = 256;
const MAX_TEXT = 50_000;
const MAX_MODEL_FIELD = 200;

/** @type {Record<string, string>} */
const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
};

/** @typedef {[number, number]} Point */
/** @typedef {{ id: string, type: 'bbox' | 'point', points: Point[], label: string, source: 'manual' | 'auto', review: 'accepted' | 'pending', score?: number }} VlmRegion */
/** @typedef {{ id: string, role: 'user' | 'assistant' | 'tool', text: string, regionIds: string[], source?: 'manual' | 'auto', review?: 'accepted' | 'pending', score?: number }} VlmMessage */
/** @typedef {{ stamp: number | null, width: number, height: number, caption: string, captionReview?: 'accepted' | 'pending', regions: VlmRegion[], messages: VlmMessage[] }} ImageChatEdit */
/** @typedef {{ name: string, arguments: string }} ToolCall */
/** @typedef {{ type: 'click' | 'double_click' | 'right_click' | 'type' | 'scroll' | 'drag' | 'key' | 'wait' | 'finish' | 'tool', point?: Point | null, bbox?: [number, number, number, number] | null, to?: Point | null, text?: string | null, toolCall?: ToolCall | null, toolResult?: string | null }} AgentAction */
/** @typedef {{ stepIndex: number, image: string, thought: string, action: AgentAction, extra?: Record<string, unknown> }} TrajectoryStep */
/** @typedef {{ stepIndex: number, verdict: 'correct' | 'incorrect' | 'unsure' | null, errorType: 'wrong_target' | 'wrong_action' | 'hallucination' | 'loop' | 'other' | null, correctedAction: AgentAction | null, note: string, source?: 'manual' | 'auto', review?: 'accepted' | 'pending', score?: number }} StepReview */
/** @typedef {{ stamp: number | null, steps: StepReview[] }} TrajectoryEdit */

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v @returns {v is number} */
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
/** @param {unknown} v @returns {v is string} */
const isLabel = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= MAX_LABEL;
/** @param {number} x */
const r2 = (x) => Math.round(x * 100) / 100;
/** @param {number} x */
const r4 = (x) => Math.round(x * 10_000) / 10_000;
/** @param {number} v @param {number} lo @param {number} hi */
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

/** @param {string} imageFile */
export const vlmLabelPath = (imageFile) => `${imageFile}.vlm.json`;

/** @param {string} trajFile */
export const reviewLabelPath = (trajFile) =>
  path.join(path.dirname(trajFile), `${path.parse(trajFile).name}.review.json`);

// ---------- Coordinate helpers ----------

/**
 * Clamps a point to [0, width] x [0, height] and rounds to 2 decimals.
 * @param {Point} p
 * @param {number} width
 * @param {number} height
 * @returns {Point}
 */
export function clampPoint(p, width, height) {
  return [r2(clamp(p[0], 0, width)), r2(clamp(p[1], 0, height))];
}

/**
 * Normalizes and clamps a bbox [x1, y1, x2, y2] to [0, width] x [0, height]. Returns null if degenerate.
 * @param {[number, number, number, number]} box
 * @param {number} width
 * @param {number} height
 * @returns {[number, number, number, number] | null}
 */
export function clampBbox(box, width, height) {
  const x1 = r2(clamp(Math.min(box[0], box[2]), 0, width));
  const y1 = r2(clamp(Math.min(box[1], box[3]), 0, height));
  const x2 = r2(clamp(Math.max(box[0], box[2]), 0, width));
  const y2 = r2(clamp(Math.max(box[1], box[3]), 0, height));
  return x2 > x1 && y2 > y1 ? [x1, y1, x2, y2] : null;
}

/** Qwen2.5-VL absolute pixel integer coordinate. @param {number} v @param {number} size */
export function toQwen25Coord(v, size) {
  return Math.round(clamp(v, 0, size));
}

/** Qwen3-VL 0..1000 normalized integer coordinate. @param {number} v @param {number} size */
export function toQwen3Coord(v, size) {
  return clamp(Math.round((clamp(v, 0, size) / size) * 1000), 0, 1000);
}

/** Florence-2 <loc_0..999> bin index (floor + clamp to 0..999). @param {number} v @param {number} size */
export function toFlorenceLocBin(v, size) {
  return clamp(Math.floor((clamp(v, 0, size) * 1000) / size), 0, 999);
}

/** Florence-2 `<loc_x1><loc_y1><loc_x2><loc_y2>` string. @param {[number, number, number, number]} box @param {number} width @param {number} height */
export function toFlorenceBoxTokens(box, width, height) {
  const [x1, y1, x2, y2] = box;
  return (
    `<loc_${toFlorenceLocBin(x1, width)}>` +
    `<loc_${toFlorenceLocBin(y1, height)}>` +
    `<loc_${toFlorenceLocBin(x2, width)}>` +
    `<loc_${toFlorenceLocBin(y2, height)}>`
  );
}

/** OS-Atlas [0, 1] normalized bbox. @param {[number, number, number, number]} box @param {number} width @param {number} height */
export function toOsAtlasBbox(box, width, height) {
  const [x1, y1, x2, y2] = box;
  return [
    r4(clamp(x1, 0, width) / width),
    r4(clamp(y1, 0, height) / height),
    r4(clamp(x2, 0, width) / width),
    r4(clamp(y2, 0, height) / height),
  ];
}

// ---------- Folder listing ----------

/**
 * Lists images under dir and its subfolders in natural order.
 * Skips *.mask.png; tracks whether `<full image name>.vlm.json` exists. Ignores LabelMe `<stem>.json`.
 * @param {string} dir
 * @param {{ limit?: number }} [options]
 */
export async function listVlmImages(dir, { limit = MAX_FILES } = {}) {
  /** @type {{ rel: string, file: string, labeled: boolean }[]} */
  const items = [];
  let truncated = false;
  /** @param {string} folder @param {string} rel */
  async function walk(folder, rel) {
    const entries = await readdir(folder, { withFileTypes: true });
    const files = entries.filter((e) => e.isFile()).map((e) => e.name);
    const lower = new Set(files.map((n) => n.toLowerCase()));
    for (const name of files) {
      if (isMaskFile(name) || !IMAGE_EXTENSIONS.includes(path.extname(name).toLowerCase())) continue;
      if (items.length >= limit) {
        truncated = true;
        return;
      }
      items.push({
        rel: rel ? `${rel}/${name}` : name,
        file: path.join(folder, name),
        labeled: lower.has(`${name.toLowerCase()}.vlm.json`),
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
    throw new Error('VLM_FOLDER_UNREADABLE');
  }
  items.sort((a, b) => comparePaths(a.rel, b.rel));
  return { items, truncated };
}

/**
 * Lists trajectory .json files under dir and its subfolders in natural order.
 * Excludes our sidecars (*.review.json, *.vlm.json) and LabelMe JSONs sitting next to an image of the same stem.
 * @param {string} dir
 * @param {{ limit?: number }} [options]
 */
export async function listTrajectories(dir, { limit = MAX_FILES } = {}) {
  /** @type {{ rel: string, file: string, labeled: boolean }[]} */
  const items = [];
  let truncated = false;
  /** @param {string} folder @param {string} rel */
  async function walk(folder, rel) {
    const entries = await readdir(folder, { withFileTypes: true });
    const files = entries.filter((e) => e.isFile()).map((e) => e.name);
    const lower = new Set(files.map((n) => n.toLowerCase()));
    const imageStems = new Set();
    for (const name of files) {
      if (!isMaskFile(name) && IMAGE_EXTENSIONS.includes(path.extname(name).toLowerCase())) {
        imageStems.add(path.parse(name).name.toLowerCase());
      }
    }
    for (const name of files) {
      const low = name.toLowerCase();
      if (!low.endsWith('.json')) continue;
      if (low.endsWith('.review.json') || low.endsWith('.vlm.json')) continue;
      const stem = path.parse(name).name.toLowerCase();
      if (imageStems.has(stem)) continue; // LabelMe file next to an image
      if (items.length >= limit) {
        truncated = true;
        return;
      }
      items.push({
        rel: rel ? `${rel}/${name}` : name,
        file: path.join(folder, name),
        labeled: lower.has(`${stem}.review.json`),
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
    throw new Error('VLM_FOLDER_UNREADABLE');
  }
  items.sort((a, b) => comparePaths(a.rel, b.rel));
  return { items, truncated };
}

// ---------- Image-chat sidecar (<image>.vlm.json) ----------

/** @param {unknown} p @returns {p is Point} */
const isPoint = (p) => Array.isArray(p) && p.length === 2 && finite(p[0]) && finite(p[1]);

/**
 * Normalizes a region. Clamps to [0, width] x [0, height] when width/height > 0.
 * @param {unknown} r
 * @param {{ width?: number, height?: number, id?: string }} [options]
 * @returns {VlmRegion | null}
 */
function normalizeRegion(r, { width, height, id } = {}) {
  if (!isRecord(r)) return null;
  const rid = id ?? r.id;
  if (typeof rid !== 'string' || !rid || rid.length > 64) return null;
  const { type, points, label, source = 'manual', review = 'accepted', score } = r;
  if ((type !== 'bbox' && type !== 'point') || !Array.isArray(points)) return null;
  if (!isLabel(label)) return null;
  if ((source !== 'manual' && source !== 'auto') || (review !== 'accepted' && review !== 'pending')) return null;
  if (score !== undefined && !(finite(score) && score >= 0 && score <= 1)) return null;

  /** @type {Point[]} */
  let normPts;
  if (type === 'bbox') {
    if (points.length !== 2 || !isPoint(points[0]) || !isPoint(points[1])) return null;
    if (width && height) {
      const clamped = clampBbox([points[0][0], points[0][1], points[1][0], points[1][1]], width, height);
      if (!clamped) return null;
      normPts = [
        [clamped[0], clamped[1]],
        [clamped[2], clamped[3]],
      ];
    } else {
      const x1 = r2(Math.min(points[0][0], points[1][0]));
      const y1 = r2(Math.min(points[0][1], points[1][1]));
      const x2 = r2(Math.max(points[0][0], points[1][0]));
      const y2 = r2(Math.max(points[0][1], points[1][1]));
      if (!(x2 > x1 && y2 > y1)) return null;
      normPts = [
        [x1, y1],
        [x2, y2],
      ];
    }
  } else {
    if (points.length !== 1 || !isPoint(points[0])) return null;
    normPts = width && height ? [clampPoint(points[0], width, height)] : [[r2(points[0][0]), r2(points[0][1])]];
  }
  return {
    id: rid,
    type,
    points: normPts,
    label: label.trim(),
    source,
    review,
    ...(score !== undefined ? { score } : {}),
  };
}

/**
 * Normalizes a chat message.
 * @param {unknown} m
 * @param {{ id?: string }} [options]
 * @returns {VlmMessage | null}
 */
function normalizeMessage(m, { id } = {}) {
  if (!isRecord(m)) return null;
  const mid = id ?? m.id;
  if (typeof mid !== 'string' || !mid || mid.length > 64) return null;
  const { role, text, regionIds = [], source, review, score } = m;
  if (typeof role !== 'string' || !MESSAGE_ROLES.includes(role)) return null;
  if (typeof text !== 'string' || text.length > MAX_TEXT) return null;
  if (!Array.isArray(regionIds) || regionIds.length > MAX_REGIONS) return null;
  /** @type {string[]} */
  const cleanIds = [];
  const seen = new Set();
  for (const rid of regionIds) {
    if (typeof rid !== 'string' || !rid || rid.length > 64) return null;
    if (!seen.has(rid)) {
      seen.add(rid);
      cleanIds.push(rid);
    }
  }
  if (source !== undefined && source !== 'manual' && source !== 'auto') return null;
  if (review !== undefined && review !== 'accepted' && review !== 'pending') return null;
  if (score !== undefined && !(finite(score) && score >= 0 && score <= 1)) return null;
  return {
    id: mid,
    role: /** @type {VlmMessage['role']} */ (role),
    text,
    regionIds: cleanIds,
    ...(source ? { source } : {}),
    ...(review ? { review } : {}),
    ...(score !== undefined ? { score } : {}),
  };
}

/**
 * @param {unknown[]} stored
 * @param {number | undefined} width
 * @param {number | undefined} height
 */
function splitRegions(stored, width, height) {
  /** @type {VlmRegion[]} */
  const regions = [];
  /** @type {Map<string, Record<string, unknown>>} */
  const byId = new Map();
  /** @type {unknown[]} */
  const kept = [];
  const seen = new Set(stored.map((r) => (isRecord(r) && typeof r.id === 'string' ? r.id : '')));
  const used = new Set();
  stored.forEach((raw, i) => {
    let id =
      isRecord(raw) && typeof raw.id === 'string' && raw.id && raw.id.length <= 64 && !used.has(raw.id)
        ? raw.id
        : `r${i + 1}`;
    if (!(isRecord(raw) && raw.id === id)) while (seen.has(id) || used.has(id)) id += '_';
    const region = normalizeRegion(raw, { width, height, id });
    if (!region) {
      kept.push(raw);
      return;
    }
    used.add(id);
    regions.push(region);
    byId.set(id, /** @type {Record<string, unknown>} */ (raw));
  });
  return { regions, byId, kept };
}

/** @param {unknown[]} stored */
function splitMessages(stored) {
  /** @type {VlmMessage[]} */
  const messages = [];
  /** @type {Map<string, Record<string, unknown>>} */
  const byId = new Map();
  /** @type {unknown[]} */
  const kept = [];
  const seen = new Set(stored.map((m) => (isRecord(m) && typeof m.id === 'string' ? m.id : '')));
  const used = new Set();
  stored.forEach((raw, i) => {
    let id =
      isRecord(raw) && typeof raw.id === 'string' && raw.id && raw.id.length <= 64 && !used.has(raw.id)
        ? raw.id
        : `m${i + 1}`;
    if (!(isRecord(raw) && raw.id === id)) while (seen.has(id) || used.has(id)) id += '_';
    const msg = normalizeMessage(raw, { id });
    if (!msg) {
      kept.push(raw);
      return;
    }
    used.add(id);
    messages.push(msg);
    byId.set(id, /** @type {Record<string, unknown>} */ (raw));
  });
  return { messages, byId, kept };
}

/** @param {string} text @param {'image-chat' | 'trajectory-review'} wantKind */
function parseSidecar(text, wantKind) {
  let data;
  try {
    data = JSON.parse(text.replace(/^\ufeff/, ''));
  } catch {
    throw new Error('LABEL_INVALID');
  }
  if (!isRecord(data) || data.format !== FORMAT || data.kind !== wantKind) throw new Error('LABEL_INVALID');
  if (wantKind === 'image-chat' && (!Array.isArray(data.regions) || !Array.isArray(data.messages))) {
    throw new Error('LABEL_INVALID');
  }
  if (wantKind === 'trajectory-review' && !Array.isArray(data.steps)) {
    throw new Error('LABEL_INVALID');
  }
  return data;
}

/** @param {string} file @param {'image-chat' | 'trajectory-review'} wantKind */
async function readSidecarCurrent(file, wantKind) {
  try {
    const mtime = (await stat(file)).mtimeMs;
    return { mtime, data: parseSidecar(await readFile(file, 'utf8'), wantKind) };
  } catch (err) {
    if (err instanceof Error && err.message === 'LABEL_INVALID') throw err;
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return { mtime: null, data: null };
    throw new Error('LABEL_UNREADABLE');
  }
}

/**
 * Reads an image's `<image>.vlm.json` sidecar.
 * @param {string} imageFile
 * @param {{ width?: number, height?: number }} [size]
 */
export async function readVlmLabels(imageFile, size) {
  const { mtime, data } = await readSidecarCurrent(vlmLabelPath(imageFile), 'image-chat');
  if (!data) {
    return {
      stamp: null,
      width: size?.width ?? null,
      height: size?.height ?? null,
      caption: '',
      captionReview: /** @type {'accepted' | 'pending'} */ ('accepted'),
      regions: /** @type {VlmRegion[]} */ ([]),
      messages: /** @type {VlmMessage[]} */ ([]),
      kept: 0,
    };
  }
  const w = size?.width ?? (finite(data.width) && data.width > 0 ? data.width : undefined);
  const h = size?.height ?? (finite(data.height) && data.height > 0 ? data.height : undefined);
  const reg = splitRegions(/** @type {unknown[]} */ (data.regions), w, h);
  const msg = splitMessages(/** @type {unknown[]} */ (data.messages));
  const caption = typeof data.caption === 'string' ? data.caption.slice(0, MAX_TEXT) : '';
  /** @type {'accepted' | 'pending'} */
  const captionReview = data.captionReview === 'pending' ? 'pending' : 'accepted';
  return {
    stamp: mtime,
    width: w ?? null,
    height: h ?? null,
    caption,
    captionReview,
    regions: reg.regions,
    messages: msg.messages,
    kept: reg.kept.length + msg.kept.length,
  };
}

/**
 * Validates a save edit payload for image-chat mode. Throws VLM_BAD_REQUEST.
 * @param {unknown} value
 * @returns {ImageChatEdit}
 */
export function checkVlmEdit(value) {
  const bad = () => new Error('VLM_BAD_REQUEST');
  if (!isRecord(value)) throw bad();
  const { stamp, width, height, caption, captionReview = 'accepted', regions, messages } = value;
  if (!(stamp === null || finite(stamp))) throw bad();
  if (!finite(width) || !finite(height) || width <= 0 || height <= 0) throw bad();
  if (typeof caption !== 'string' || caption.length > MAX_TEXT) throw bad();
  if (captionReview !== 'accepted' && captionReview !== 'pending') throw bad();
  if (!Array.isArray(regions) || regions.length > MAX_REGIONS) throw bad();
  if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) throw bad();

  const regIds = new Set();
  const checkedRegions = Array.from(regions, (r) => {
    const region = normalizeRegion(r, { width, height });
    if (!region || regIds.has(region.id)) throw bad();
    regIds.add(region.id);
    return region;
  });

  const msgIds = new Set();
  const checkedMessages = Array.from(messages, (m) => {
    const msg = normalizeMessage(m);
    if (!msg || msgIds.has(msg.id)) throw bad();
    msgIds.add(msg.id);
    return msg;
  });

  return {
    stamp,
    width: Math.round(width),
    height: Math.round(height),
    caption,
    captionReview,
    regions: checkedRegions,
    messages: checkedMessages,
  };
}

/**
 * Writes `<image>.vlm.json` with conflict detection, unknown-field preservation, and temp+rename.
 * Untouched empty image creates no file.
 * @param {string} imageFile
 * @param {ImageChatEdit} edit
 */
export async function writeVlmLabels(imageFile, edit) {
  const file = vlmLabelPath(imageFile);
  const { mtime, data } = await readSidecarCurrent(file, 'image-chat').catch((err) => {
    throw err.message === 'LABEL_INVALID' ? err : new Error('LABEL_SAVE_FAILED');
  });
  if (mtime !== edit.stamp) throw new Error('LABEL_CONFLICT');

  const reg = data
    ? splitRegions(/** @type {unknown[]} */ (data.regions), edit.width, edit.height)
    : { byId: new Map(), kept: [] };
  const msg = data ? splitMessages(/** @type {unknown[]} */ (data.messages)) : { byId: new Map(), kept: [] };

  const regions = [...edit.regions.map((r) => ({ ...reg.byId.get(r.id), ...r })), ...reg.kept];
  const messages = [...edit.messages.map((m) => ({ ...msg.byId.get(m.id), ...m })), ...msg.kept];

  if (!data && !edit.caption && regions.length === 0 && messages.length === 0) {
    return { stamp: null };
  }

  /** @type {Record<string, unknown>} */
  const out = {
    ...data,
    format: FORMAT,
    version: VERSION,
    kind: 'image-chat',
    image: path.basename(imageFile),
    width: edit.width,
    height: edit.height,
    caption: edit.caption,
    regions,
    messages,
  };
  if (edit.captionReview === 'pending') out.captionReview = 'pending';
  else delete out.captionReview;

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

// ---------- Trajectory reading & review sidecar (<trajectory>.review.json) ----------

/**
 * Resolves a trajectory step screenshot path strictly inside folderRoot.
 * Rejects absolute paths, drive letters, NUL bytes, and any `..` segments with TRAJ_IMAGE_OUTSIDE.
 * @param {string} folderRoot
 * @param {string} trajFile
 * @param {string} imgRel
 */
export function resolveStepImage(folderRoot, trajFile, imgRel) {
  if (typeof imgRel !== 'string' || !imgRel.trim() || imgRel.includes('\0')) {
    throw new Error('TRAJ_IMAGE_OUTSIDE');
  }
  const normalized = imgRel.trim().replaceAll('\\', '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || path.isAbsolute(imgRel.trim())) {
    throw new Error('TRAJ_IMAGE_OUTSIDE');
  }
  const segments = normalized.split('/');
  if (segments.some((s) => s === '..')) {
    throw new Error('TRAJ_IMAGE_OUTSIDE');
  }
  const rootAbs = path.resolve(folderRoot);
  const trajDir = path.dirname(path.resolve(trajFile));
  const resolved = path.resolve(trajDir, normalized);
  const rootCmp = process.platform === 'win32' ? rootAbs.toLowerCase() : rootAbs;
  const resCmp = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  if (resCmp !== rootCmp && !resCmp.startsWith(rootCmp + path.sep)) {
    throw new Error('TRAJ_IMAGE_OUTSIDE');
  }
  return { absPath: resolved, rel: normalized };
}

/**
 * Validates and normalizes an AgentAction. Optionally clamps coordinates to image size.
 * @param {unknown} raw
 * @param {{ width?: number, height?: number }} [size]
 * @returns {AgentAction | null}
 */
export function normalizeAction(raw, size) {
  if (!isRecord(raw)) return null;
  if (typeof raw.type !== 'string' || !ACTION_TYPES.includes(raw.type)) return null;
  /** @type {AgentAction} */
  const out = { type: /** @type {AgentAction['type']} */ (raw.type) };

  if (raw.point !== undefined && raw.point !== null) {
    if (!isPoint(raw.point)) return null;
    out.point = size?.width && size?.height ? clampPoint(raw.point, size.width, size.height) : [r2(raw.point[0]), r2(raw.point[1])];
  } else if (raw.point === null) {
    out.point = null;
  }

  if (raw.bbox !== undefined && raw.bbox !== null) {
    if (!Array.isArray(raw.bbox) || raw.bbox.length !== 4 || !raw.bbox.every(finite)) return null;
    const box = /** @type {[number, number, number, number]} */ (raw.bbox);
    if (size?.width && size?.height) {
      const clamped = clampBbox(box, size.width, size.height);
      if (!clamped) return null;
      out.bbox = clamped;
    } else {
      const x1 = r2(Math.min(box[0], box[2]));
      const y1 = r2(Math.min(box[1], box[3]));
      const x2 = r2(Math.max(box[0], box[2]));
      const y2 = r2(Math.max(box[1], box[3]));
      if (!(x2 > x1 && y2 > y1)) return null;
      out.bbox = [x1, y1, x2, y2];
    }
  } else if (raw.bbox === null) {
    out.bbox = null;
  }

  if (raw.to !== undefined && raw.to !== null) {
    if (!isPoint(raw.to)) return null;
    out.to = size?.width && size?.height ? clampPoint(raw.to, size.width, size.height) : [r2(raw.to[0]), r2(raw.to[1])];
  } else if (raw.to === null) {
    out.to = null;
  }

  if (raw.text !== undefined && raw.text !== null) {
    if (typeof raw.text !== 'string' || raw.text.length > MAX_TEXT) return null;
    out.text = raw.text;
  } else if (raw.text === null) {
    out.text = null;
  }

  if (raw.toolCall !== undefined && raw.toolCall !== null) {
    if (
      !isRecord(raw.toolCall) ||
      typeof raw.toolCall.name !== 'string' ||
      !raw.toolCall.name.trim() ||
      raw.toolCall.name.length > MAX_LABEL ||
      typeof raw.toolCall.arguments !== 'string' ||
      raw.toolCall.arguments.length > MAX_TEXT
    ) {
      return null;
    }
    out.toolCall = { name: raw.toolCall.name, arguments: raw.toolCall.arguments };
  } else if (raw.toolCall === null) {
    out.toolCall = null;
  }

  if (raw.toolResult !== undefined && raw.toolResult !== null) {
    if (typeof raw.toolResult !== 'string' || raw.toolResult.length > MAX_TEXT) return null;
    out.toolResult = raw.toolResult;
  } else if (raw.toolResult === null) {
    out.toolResult = null;
  }

  return out;
}

/**
 * Reads and validates a trajectory JSON file. Never modifies it.
 * Throws TRAJ_INVALID on schema mismatch or TRAJ_IMAGE_OUTSIDE on escaping screenshot path.
 * @param {string} trajFile
 * @param {string} folderRoot
 */
export async function readTrajectory(trajFile, folderRoot) {
  let raw;
  try {
    raw = JSON.parse((await readFile(trajFile, 'utf8')).replace(/^\ufeff/, ''));
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') throw new Error('VLM_UNREADABLE');
    throw new Error('TRAJ_INVALID');
  }
  if (!isRecord(raw) || typeof raw.goal !== 'string' || raw.goal.length > MAX_TEXT) throw new Error('TRAJ_INVALID');
  if (!Array.isArray(raw.steps) || raw.steps.length === 0 || raw.steps.length > MAX_STEPS) throw new Error('TRAJ_INVALID');

  /** @type {Record<string, unknown>} */
  const extra = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k !== 'goal' && k !== 'steps') extra[k] = v;
  }

  /** @type {(TrajectoryStep & { imagePath: string })[]} */
  const steps = [];
  for (let i = 0; i < raw.steps.length; i++) {
    const s = raw.steps[i];
    if (!isRecord(s) || typeof s.image !== 'string') throw new Error('TRAJ_INVALID');
    const resolved = resolveStepImage(folderRoot, trajFile, s.image);
    if (s.thought !== undefined && s.thought !== null && (typeof s.thought !== 'string' || s.thought.length > MAX_TEXT)) {
      throw new Error('TRAJ_INVALID');
    }
    const action = normalizeAction(s.action);
    if (!action) throw new Error('TRAJ_INVALID');
    /** @type {Record<string, unknown>} */
    const stepExtra = {};
    for (const [k, v] of Object.entries(s)) {
      if (k !== 'image' && k !== 'thought' && k !== 'action') stepExtra[k] = v;
    }
    steps.push({
      stepIndex: i,
      image: resolved.rel,
      imagePath: resolved.absPath,
      thought: typeof s.thought === 'string' ? s.thought : '',
      action,
      ...(Object.keys(stepExtra).length > 0 ? { extra: stepExtra } : {}),
    });
  }

  return { goal: raw.goal, steps, extra };
}

/**
 * Normalizes a step review entry.
 * @param {unknown} raw
 * @param {number} stepCount
 * @returns {StepReview | null}
 */
function normalizeStepReview(raw, stepCount) {
  if (!isRecord(raw)) return null;
  const idx = raw.stepIndex;
  if (!Number.isInteger(idx) || Number(idx) < 0 || Number(idx) >= stepCount) return null;
  const { verdict = null, errorType = null, correctedAction = null, note = '', source, review, score } = raw;
  if (verdict !== null && (typeof verdict !== 'string' || !VERDICTS.includes(verdict))) return null;
  if (errorType !== null && (typeof errorType !== 'string' || !ERROR_TYPES.includes(errorType))) return null;
  let normAction = null;
  if (correctedAction !== null && correctedAction !== undefined) {
    normAction = normalizeAction(correctedAction);
    if (!normAction) return null;
  }
  if (typeof note !== 'string' || note.length > MAX_TEXT) return null;
  if (source !== undefined && source !== 'manual' && source !== 'auto') return null;
  if (review !== undefined && review !== 'accepted' && review !== 'pending') return null;
  if (score !== undefined && !(finite(score) && score >= 0 && score <= 1)) return null;

  return {
    stepIndex: Number(idx),
    verdict: /** @type {StepReview['verdict']} */ (verdict),
    errorType: /** @type {StepReview['errorType']} */ (errorType),
    correctedAction: normAction,
    note,
    ...(source ? { source } : {}),
    ...(review ? { review } : {}),
    ...(score !== undefined ? { score } : {}),
  };
}

/**
 * Reads `<trajectory>.review.json` sidecar aligned to a trajectory's steps.
 * @param {string} trajFile
 * @param {number} stepCount
 */
export async function readTrajectoryReview(trajFile, stepCount) {
  const { mtime, data } = await readSidecarCurrent(reviewLabelPath(trajFile), 'trajectory-review');
  /** @type {StepReview[]} */
  const defaults = Array.from({ length: stepCount }, (_, i) => ({
    stepIndex: i,
    verdict: null,
    errorType: null,
    correctedAction: null,
    note: '',
  }));
  if (!data) {
    return { stamp: null, steps: defaults, kept: 0 };
  }
  let kept = 0;
  const byIndex = new Map();
  for (const raw of /** @type {unknown[]} */ (data.steps)) {
    const rev = normalizeStepReview(raw, stepCount);
    if (!rev || byIndex.has(rev.stepIndex)) {
      kept++;
      continue;
    }
    byIndex.set(rev.stepIndex, rev);
  }
  const steps = defaults.map((d) => byIndex.get(d.stepIndex) ?? d);
  return { stamp: mtime, steps, kept };
}

/**
 * Validates a trajectory review save payload. Throws VLM_BAD_REQUEST.
 * @param {unknown} value
 * @param {number} stepCount
 * @returns {TrajectoryEdit}
 */
export function checkTrajectoryEdit(value, stepCount) {
  const bad = () => new Error('VLM_BAD_REQUEST');
  if (!isRecord(value)) throw bad();
  const { stamp, steps } = value;
  if (!(stamp === null || finite(stamp))) throw bad();
  if (!Array.isArray(steps) || steps.length !== stepCount) throw bad();
  const seen = new Set();
  const checked = Array.from(steps, (s, i) => {
    const rev = normalizeStepReview(s, stepCount);
    if (!rev || rev.stepIndex !== i || seen.has(rev.stepIndex)) throw bad();
    seen.add(rev.stepIndex);
    return rev;
  });
  return { stamp, steps: checked };
}

/** @param {StepReview[]} steps */
function computeTrajectoryVerdict(steps) {
  const reviewed = steps.filter((s) => s.verdict !== null && s.review !== 'pending');
  if (reviewed.length === 0) return 'unreviewed';
  if (reviewed.length === steps.length && reviewed.every((s) => s.verdict === 'correct')) return 'correct';
  if (reviewed.every((s) => s.verdict === 'incorrect' && !s.correctedAction)) return 'incorrect';
  return 'partial';
}

/**
 * Writes `<trajectory>.review.json` without ever touching the trajectory file itself.
 * Checks mtime conflict, preserves unknown fields on root and step objects, temp + rename.
 * Untouched trajectory creates no sidecar file.
 * @param {string} trajFile
 * @param {TrajectoryEdit} edit
 * @param {{ goal: string, steps: { stepIndex: number, image: string, width?: number, height?: number, thought: string, action: AgentAction }[] }} traj
 */
export async function writeTrajectoryReview(trajFile, edit, traj) {
  const file = reviewLabelPath(trajFile);
  const { mtime, data } = await readSidecarCurrent(file, 'trajectory-review').catch((err) => {
    throw err.message === 'LABEL_INVALID' ? err : new Error('LABEL_SAVE_FAILED');
  });
  if (mtime !== edit.stamp) throw new Error('LABEL_CONFLICT');

  const hasAny = edit.steps.some((s) => s.verdict !== null || s.errorType !== null || s.correctedAction !== null || s.note !== '');
  if (!data && !hasAny) return { stamp: null };

  /** @type {Map<number, Record<string, unknown>>} */
  const prevByIndex = new Map();
  /** @type {unknown[]} */
  const keptSteps = [];
  if (data) {
    for (const raw of /** @type {unknown[]} */ (data.steps)) {
      const idx = isRecord(raw) && Number.isInteger(raw.stepIndex) ? Number(raw.stepIndex) : -1;
      if (idx >= 0 && idx < traj.steps.length && !prevByIndex.has(idx)) {
        prevByIndex.set(idx, /** @type {Record<string, unknown>} */ (raw));
      } else {
        keptSteps.push(raw);
      }
    }
  }

  const outSteps = edit.steps.map((rev, i) => {
    const src = traj.steps[i];
    const prev = prevByIndex.get(i);
    const clampedCorr =
      rev.correctedAction && src.width && src.height
        ? normalizeAction(rev.correctedAction, { width: src.width, height: src.height }) ?? rev.correctedAction
        : rev.correctedAction;
    /** @type {Record<string, unknown>} */
    const stepOut = {
      ...prev,
      stepIndex: i,
      image: src.image,
      ...(src.width ? { width: src.width } : {}),
      ...(src.height ? { height: src.height } : {}),
      thought: src.thought,
      action: src.action,
      verdict: rev.verdict,
      errorType: rev.errorType,
      correctedAction: clampedCorr,
      note: rev.note,
    };
    if (rev.source) stepOut.source = rev.source;
    else delete stepOut.source;
    if (rev.review) stepOut.review = rev.review;
    else delete stepOut.review;
    if (rev.score !== undefined) stepOut.score = rev.score;
    else delete stepOut.score;
    return stepOut;
  });

  const out = {
    ...data,
    format: FORMAT,
    version: VERSION,
    kind: 'trajectory-review',
    trajectoryFile: path.basename(trajFile),
    goal: traj.goal,
    trajectoryVerdict: computeTrajectoryVerdict(edit.steps),
    steps: [...outSteps, ...keptSteps],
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

// ---------- Model hooks (Report 6.4) ----------

/**
 * Validates VLM hook /info reply: schemaVersion 1, modelId, modelVersion, optional runtime,
 * tasks non-empty unique subset of ['caption', 'vqa', 'grounding', 'trajectory-judge'].
 * @param {unknown} value
 */
export function validateVlmInfo(value) {
  if (isRecord(value) && value.schemaVersion === 1 && typeof value.error === 'string') {
    throw new Error(`HOOK_ERROR:${value.error.replace(/[\r\n]+/g, ' ').trim().slice(0, 300)}`);
  }
  const invalid = () => new Error('HOOK_INVALID_RESPONSE');
  if (!isRecord(value) || value.schemaVersion !== 1) throw invalid();
  if (typeof value.modelId !== 'string' || typeof value.modelVersion !== 'string') throw invalid();
  const modelId = value.modelId.trim();
  const modelVersion = value.modelVersion.trim();
  if (!modelId || modelId.length > MAX_MODEL_FIELD || !modelVersion || modelVersion.length > MAX_MODEL_FIELD) {
    throw invalid();
  }
  /** @type {string | undefined} */
  let runtime;
  if (value.runtime !== undefined && value.runtime !== null) {
    if (typeof value.runtime !== 'string' || value.runtime.trim().length > MAX_MODEL_FIELD) throw invalid();
    if (value.runtime.trim()) runtime = value.runtime.trim();
  }
  const { tasks } = value;
  if (
    !Array.isArray(tasks) ||
    tasks.length === 0 ||
    !tasks.every((t) => typeof t === 'string' && VLM_TASKS.includes(t)) ||
    new Set(tasks).size !== tasks.length
  ) {
    throw invalid();
  }
  return {
    schemaVersion: /** @type {const} */ (1),
    modelId,
    modelVersion,
    ...(runtime ? { runtime } : {}),
    tasks: /** @type {('caption' | 'vqa' | 'grounding' | 'trajectory-judge')[]} */ ([...tasks]),
  };
}

/**
 * Checks a VLM hook /predict reply. Regions are clamped to [0, width] x [0, height] and marked source 'auto',
 * review 'pending'. Invalid regions or stepVerdict are dropped and counted.
 * @param {unknown} reply
 * @param {{ modelId: string, modelVersion: string }} info
 * @param {{ width: number, height: number }} size
 */
export function checkVlmPrediction(reply, info, { width, height }) {
  if (isRecord(reply) && reply.schemaVersion === 1 && typeof reply.error === 'string') {
    throw new Error(`HOOK_ERROR:${reply.error.replace(/[\r\n]+/g, ' ').trim().slice(0, 300)}`);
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

  let dropped = 0;

  /** @type {string | null} */
  let caption = null;
  if (reply.caption !== undefined && reply.caption !== null) {
    if (typeof reply.caption === 'string' && reply.caption.trim() && reply.caption.length <= MAX_TEXT) {
      caption = reply.caption.trim();
    } else {
      dropped++;
    }
  }

  /** @type {string | null} */
  let answer = null;
  if (reply.answer !== undefined && reply.answer !== null) {
    if (typeof reply.answer === 'string' && reply.answer.trim() && reply.answer.length <= MAX_TEXT) {
      answer = reply.answer.trim();
    } else {
      dropped++;
    }
  }

  /** @type {Omit<VlmRegion, 'id'>[]} */
  const regions = [];
  if (reply.regions !== undefined && reply.regions !== null) {
    if (!Array.isArray(reply.regions) || reply.regions.length > MAX_REGIONS) {
      throw new Error('HOOK_INVALID_RESPONSE');
    }
    for (const raw of reply.regions) {
      const reg = normalizeRegion(isRecord(raw) ? { ...raw, source: 'auto', review: 'pending' } : raw, {
        width,
        height,
        id: 'tmp',
      });
      if (reg) {
        const { id: _id, ...rest } = reg;
        regions.push(rest);
      } else {
        dropped++;
      }
    }
  }

  /** @type {{ verdict: 'correct' | 'incorrect' | 'unsure', reason: string, score?: number } | null} */
  let stepVerdict = null;
  if (reply.stepVerdict !== undefined && reply.stepVerdict !== null) {
    const sv = reply.stepVerdict;
    if (
      isRecord(sv) &&
      typeof sv.verdict === 'string' &&
      VERDICTS.includes(sv.verdict) &&
      (sv.reason === undefined || sv.reason === null || (typeof sv.reason === 'string' && sv.reason.length <= MAX_TEXT)) &&
      (sv.score === undefined || (finite(sv.score) && sv.score >= 0 && sv.score <= 1))
    ) {
      stepVerdict = {
        verdict: /** @type {'correct' | 'incorrect' | 'unsure'} */ (sv.verdict),
        reason: typeof sv.reason === 'string' ? sv.reason.trim() : '',
        ...(sv.score !== undefined ? { score: sv.score } : {}),
      };
    } else {
      dropped++;
    }
  }

  return { caption, answer, regions, stepVerdict, dropped };
}

// ---------- Exports (Report section 5 & Decision 3, 4) ----------

/** @param {string} text */
const stripImageToken = (text) => text.replace(/<image>\s*/g, '').trim();

/**
 * Builds normalized conversation turns for an image-chat item (accepted data only).
 * Ensures the first human turn starts with `<image>\n` and no duplicate `<image>` tokens exist.
 * @param {{ caption: string, captionReview?: 'accepted' | 'pending', messages: VlmMessage[] }} item
 */
function acceptedTurns(item) {
  const acceptedMsgs = item.messages.filter((m) => m.review !== 'pending');
  if (acceptedMsgs.length > 0) {
    return acceptedMsgs.map((m) => ({ role: m.role, text: stripImageToken(m.text) }));
  }
  if (item.caption && item.captionReview !== 'pending') {
    return [
      { role: /** @type {const} */ ('user'), text: 'Describe the image.' },
      { role: /** @type {const} */ ('assistant'), text: stripImageToken(item.caption) },
    ];
  }
  return [];
}

/**
 * Exports image-chat items to `outDir`. Only accepted (non-pending) data is exported.
 * @param {{ rel: string, file: string, width: number, height: number, caption: string, captionReview?: 'accepted' | 'pending', regions: VlmRegion[], messages: VlmMessage[] }[]} items
 * @param {string} outDir
 * @param {{ formats?: string[], embedImages?: boolean }} [options]
 */
export async function exportImageChat(items, outDir, { formats = EXPORT_FORMATS, embedImages = true } = {}) {
  await mkdir(outDir, { recursive: true });
  const want = new Set(formats);

  /** @type {unknown[]} */
  const llava = [];
  /** @type {unknown[]} */
  const sharegpt = [];
  /** @type {string[]} */
  const openaiLines = [];
  /** @type {string[]} */
  const qwen25Lines = [];
  /** @type {string[]} */
  const qwen3Lines = [];
  /** @type {string[]} */
  const florenceLines = [];
  /** @type {unknown[]} */
  const osatlas = [];

  let exportedCount = 0;
  let skippedCount = 0;
  let pendingCount = 0;
  let openaiRelativePaths = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const acceptedRegions = item.regions.filter((r) => r.review !== 'pending');
    pendingCount += item.regions.length - acceptedRegions.length;
    const acceptedMsgs = item.messages.filter((m) => m.review !== 'pending');
    pendingCount += item.messages.length - acceptedMsgs.length;
    if (item.caption && item.captionReview === 'pending') pendingCount++;

    const turns = acceptedTurns(item);
    if (turns.length === 0 && acceptedRegions.length === 0) {
      skippedCount++;
      continue;
    }
    exportedCount++;

    if (turns.length > 0) {
      // LLaVA JSON: exactly one `<image>\n` in the first human turn
      if (want.has('llava')) {
        /** @type {{ from: 'human' | 'gpt', value: string }[]} */
        const conv = [];
        for (const t of turns) {
          if (t.role === 'user') conv.push({ from: 'human', value: t.text });
          else if (t.role === 'assistant') conv.push({ from: 'gpt', value: t.text });
          else if (t.role === 'tool') conv.push({ from: 'human', value: t.text });
        }
        if (conv.length > 0) {
          const firstHuman = conv.findIndex((c) => c.from === 'human');
          if (firstHuman === -1) {
            conv.unshift({ from: 'human', value: '<image>\n' });
          } else {
            conv[firstHuman].value = `<image>\n${conv[firstHuman].value}`;
          }
          llava.push({
            id: `img_${String(i + 1).padStart(4, '0')}`,
            image: item.rel,
            conversations: conv,
          });
        }
      }

      // ShareGPT JSON: `images` length === `<image>` token count
      if (want.has('sharegpt')) {
        /** @type {{ from: string, value: string }[]} */
        const conv = turns.map((t) => ({
          from: t.role === 'user' ? 'human' : t.role === 'assistant' ? 'gpt' : 'observation',
          value: t.text,
        }));
        const firstHuman = conv.findIndex((c) => c.from === 'human');
        if (firstHuman === -1) {
          conv.unshift({ from: 'human', value: '<image>\n' });
        } else {
          conv[firstHuman].value = `<image>\n${conv[firstHuman].value}`;
        }
        sharegpt.push({ conversations: conv, images: [item.rel] });
      }

      // OpenAI chat JSONL
      if (want.has('openai')) {
        let imageUrl = item.rel;
        if (embedImages) {
          const buf = await readFile(item.file);
          const mime = IMAGE_MIME[path.extname(item.file).toLowerCase()] ?? 'image/png';
          imageUrl = `data:${mime};base64,${buf.toString('base64')}`;
        } else {
          openaiRelativePaths++;
        }
        let attached = false;
        const msgs = turns.map((t) => {
          if (t.role === 'user' && !attached) {
            attached = true;
            return {
              role: 'user',
              content: [
                { type: 'text', text: t.text },
                { type: 'image_url', image_url: { url: imageUrl } },
              ],
            };
          }
          return { role: t.role, content: t.text };
        });
        if (!attached) {
          msgs.unshift({
            role: 'user',
            content: [{ type: 'image_url', image_url: { url: imageUrl } }],
          });
        }
        openaiLines.push(JSON.stringify({ messages: msgs }));
      }
    }

    // Grounding exports (Qwen2.5-VL, Qwen3-VL, Florence-2, OS-Atlas)
    if (acceptedRegions.length > 0 && item.width > 0 && item.height > 0) {
      if (want.has('qwen25vl')) {
        const annotations = acceptedRegions.map((r) =>
          r.type === 'bbox'
            ? {
                bbox_2d: [
                  toQwen25Coord(r.points[0][0], item.width),
                  toQwen25Coord(r.points[0][1], item.height),
                  toQwen25Coord(r.points[1][0], item.width),
                  toQwen25Coord(r.points[1][1], item.height),
                ],
                label: r.label,
              }
            : {
                point_2d: [toQwen25Coord(r.points[0][0], item.width), toQwen25Coord(r.points[0][1], item.height)],
                label: r.label,
              },
        );
        qwen25Lines.push(JSON.stringify({ image: item.rel, width: item.width, height: item.height, annotations }));
      }

      if (want.has('qwen3vl')) {
        const annotations = acceptedRegions.map((r) =>
          r.type === 'bbox'
            ? {
                bbox_2d: [
                  toQwen3Coord(r.points[0][0], item.width),
                  toQwen3Coord(r.points[0][1], item.height),
                  toQwen3Coord(r.points[1][0], item.width),
                  toQwen3Coord(r.points[1][1], item.height),
                ],
                label: r.label,
              }
            : {
                point_2d: [toQwen3Coord(r.points[0][0], item.width), toQwen3Coord(r.points[0][1], item.height)],
                label: r.label,
              },
        );
        qwen3Lines.push(JSON.stringify({ image: item.rel, width: item.width, height: item.height, annotations }));
      }

      if (want.has('florence2')) {
        for (const r of acceptedRegions) {
          if (r.type !== 'bbox') continue;
          const box = /** @type {[number, number, number, number]} */ ([
            r.points[0][0],
            r.points[0][1],
            r.points[1][0],
            r.points[1][1],
          ]);
          florenceLines.push(
            JSON.stringify({
              image: item.rel,
              prefix: `<CAPTION_TO_PHRASE_GROUNDING>${r.label}`,
              suffix: `${r.label}${toFlorenceBoxTokens(box, item.width, item.height)}`,
            }),
          );
        }
      }

      if (want.has('osatlas')) {
        for (const r of acceptedRegions) {
          if (r.type !== 'bbox') continue;
          const box = /** @type {[number, number, number, number]} */ ([
            r.points[0][0],
            r.points[0][1],
            r.points[1][0],
            r.points[1][1],
          ]);
          osatlas.push({
            img_filename: item.rel,
            instruction: r.label,
            bbox: toOsAtlasBbox(box, item.width, item.height),
          });
        }
      }
    }

    if (want.has('florence2') && item.caption && item.captionReview !== 'pending') {
      florenceLines.push(
        JSON.stringify({
          image: item.rel,
          prefix: '<CAPTION>',
          suffix: item.caption,
        }),
      );
    }
  }

  /** @type {string[]} */
  const written = [];
  if (llava.length > 0) {
    await writeFile(path.join(outDir, 'llava.json'), `${JSON.stringify(llava, null, 2)}\n`, 'utf8');
    written.push('llava.json');
  }
  if (sharegpt.length > 0) {
    await writeFile(path.join(outDir, 'sharegpt.json'), `${JSON.stringify(sharegpt, null, 2)}\n`, 'utf8');
    written.push('sharegpt.json');
  }
  if (openaiLines.length > 0) {
    await writeFile(path.join(outDir, 'openai_chat.jsonl'), `${openaiLines.join('\n')}\n`, 'utf8');
    written.push('openai_chat.jsonl');
  }
  if (qwen25Lines.length > 0) {
    await writeFile(path.join(outDir, 'qwen25vl_grounding.jsonl'), `${qwen25Lines.join('\n')}\n`, 'utf8');
    written.push('qwen25vl_grounding.jsonl');
  }
  if (qwen3Lines.length > 0) {
    await writeFile(path.join(outDir, 'qwen3vl_grounding.jsonl'), `${qwen3Lines.join('\n')}\n`, 'utf8');
    written.push('qwen3vl_grounding.jsonl');
  }
  if (florenceLines.length > 0) {
    await writeFile(path.join(outDir, 'florence2.jsonl'), `${florenceLines.join('\n')}\n`, 'utf8');
    written.push('florence2.jsonl');
  }
  if (osatlas.length > 0) {
    await writeFile(path.join(outDir, 'osatlas.json'), `${JSON.stringify(osatlas, null, 2)}\n`, 'utf8');
    written.push('osatlas.json');
  }

  /** @type {string[]} */
  const warnings = [];
  if (openaiRelativePaths > 0) warnings.push('OPENAI_RELATIVE_PATHS');

  return {
    outputDir: outDir,
    written,
    exportedCount,
    rejectedCount: 0,
    skippedCount,
    pendingCount,
    warnings,
  };
}

/**
 * Exports reviewed trajectories to `trajectories.jsonl` and `rejected.jsonl`.
 * Policy (Decision 4):
 *  - Every step accepted `correct` or (`incorrect` + `correctedAction`) -> `trajectories.jsonl` (correctedAction replaces action)
 *  - Any step accepted `incorrect` without `correctedAction` -> `rejected.jsonl` (with verdicts)
 *  - Any unreviewed, pending, or `unsure` step -> skipped and counted
 * @param {{ rel: string, goal: string, extra?: Record<string, unknown>, steps: TrajectoryStep[], reviewSteps: StepReview[] }[]} items
 * @param {string} outDir
 */
export async function exportTrajectories(items, outDir) {
  await mkdir(outDir, { recursive: true });
  /** @type {string[]} */
  const acceptedLines = [];
  /** @type {string[]} */
  const rejectedLines = [];
  let exportedCount = 0;
  let rejectedCount = 0;
  let skippedCount = 0;
  let pendingCount = 0;

  for (const item of items) {
    let hasUnfixedIncorrect = false;
    let hasUnreviewedOrUnsure = false;

    for (const rev of item.reviewSteps) {
      if (rev.review === 'pending') {
        pendingCount++;
        hasUnreviewedOrUnsure = true;
        continue;
      }
      if (rev.verdict === 'correct') continue;
      if (rev.verdict === 'incorrect') {
        if (!rev.correctedAction) hasUnfixedIncorrect = true;
        continue;
      }
      // null (unreviewed) or 'unsure'
      hasUnreviewedOrUnsure = true;
    }

    if (!hasUnfixedIncorrect && !hasUnreviewedOrUnsure) {
      const steps = item.steps.map((s, i) => {
        const rev = item.reviewSteps[i];
        const effectiveAction = rev.verdict === 'incorrect' && rev.correctedAction ? rev.correctedAction : s.action;
        return {
          ...s.extra,
          image: s.image,
          ...(s.thought ? { thought: s.thought } : {}),
          action: effectiveAction,
        };
      });
      acceptedLines.push(
        JSON.stringify({
          ...item.extra,
          trajectoryFile: item.rel,
          goal: item.goal,
          steps,
        }),
      );
      exportedCount++;
    } else if (hasUnfixedIncorrect) {
      const steps = item.steps.map((s, i) => {
        const rev = item.reviewSteps[i];
        return {
          stepIndex: i,
          image: s.image,
          thought: s.thought,
          action: s.action,
          verdict: rev.review === 'pending' ? null : rev.verdict,
          errorType: rev.errorType,
          correctedAction: rev.correctedAction,
          note: rev.note,
        };
      });
      rejectedLines.push(
        JSON.stringify({
          ...item.extra,
          trajectoryFile: item.rel,
          goal: item.goal,
          steps,
        }),
      );
      rejectedCount++;
    } else {
      skippedCount++;
    }
  }

  /** @type {string[]} */
  const written = [];
  if (acceptedLines.length > 0) {
    await writeFile(path.join(outDir, 'trajectories.jsonl'), `${acceptedLines.join('\n')}\n`, 'utf8');
    written.push('trajectories.jsonl');
  }
  if (rejectedLines.length > 0) {
    await writeFile(path.join(outDir, 'rejected.jsonl'), `${rejectedLines.join('\n')}\n`, 'utf8');
    written.push('rejected.jsonl');
  }

  return {
    outputDir: outDir,
    written,
    exportedCount,
    rejectedCount,
    skippedCount,
    pendingCount,
    warnings: /** @type {string[]} */ ([]),
  };
}

/** Helper to read image dimensions using convert.js imageSize. @param {string} file */
export async function probeImageSize(file) {
  return imageSize(file).catch(() => null);
}
