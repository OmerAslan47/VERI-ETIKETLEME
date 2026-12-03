// Video sidecar labels (<video file name>.video.json), pure track interpolation helpers, and model hook validation.
// Electron-free so Node tests and future renderer helpers can import it directly.
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const FORMAT = 'veri-etiketleme-video';
export const VERSION = 1;
export const VIDEO_TASKS = ['temporal-action', 'event', 'tracking', 'spatiotemporal', 'video-classification'];

export const LIMITS = {
  MAX_SEGMENTS: 100_000,
  MAX_EVENTS: 100_000,
  MAX_TRACKS: 10_000,
  MAX_KEYFRAMES: 1_000_000,
  MAX_ACTIONS: 100_000,
  MAX_VIDEO_LABELS: 256,
  MAX_LABEL: 256,
  MAX_NOTE: 20_000,
  MAX_ID: 64,
};

const DETAIL_MAX = 300;

/** @typedef {[number, number, number, number]} Box */
/** @typedef {{ name: string, frames: number, fps: number, width: number, height: number, durationSec: number, vfr: boolean }} VideoMeta */
/** @typedef {{
 *   id: string,
 *   label: string,
 *   start: number,
 *   end: number,
 *   note: string,
 *   source: 'manual' | 'auto',
 *   review: 'accepted' | 'pending',
 *   score?: number,
 * }} VideoSegment */
/** @typedef {{
 *   id: string,
 *   label: string,
 *   frame: number,
 *   note?: string,
 *   source: 'manual' | 'auto',
 *   review: 'accepted' | 'pending',
 *   score?: number,
 * }} VideoEvent */
/** @typedef {{
 *   frame: number,
 *   box: Box,
 *   outside: boolean,
 *   occluded: boolean,
 * }} TrackKeyframe */
/** @typedef {{
 *   id: string,
 *   label: string,
 *   start: number,
 *   end: number,
 *   source?: 'manual' | 'auto',
 *   review?: 'accepted' | 'pending',
 *   score?: number,
 * }} TrackAction */
/** @typedef {{
 *   id: number,
 *   label: string,
 *   source: 'manual' | 'auto',
 *   review: 'accepted' | 'pending',
 *   score?: number,
 *   keyframes: TrackKeyframe[],
 *   actions: TrackAction[],
 * }} VideoTrack */
/** @typedef {{
 *   stamp: string | null,
 *   video: VideoMeta,
 *   videoLabels: string[],
 *   segments: VideoSegment[],
 *   events: VideoEvent[],
 *   tracks: VideoTrack[],
 * }} VideoEdit */

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v @returns {v is number} */
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
/** @param {unknown} v @returns {v is number} */
const isFrame = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
/** @param {unknown} v @returns {v is number} */
const isTrackId = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= Number.MAX_SAFE_INTEGER;
/** @param {unknown} v @returns {v is string} */
const isId = (v) => typeof v === 'string' && v.length > 0 && v.length <= LIMITS.MAX_ID;
/** @param {unknown} v @returns {v is string} */
const isLabel = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= LIMITS.MAX_LABEL;
/** @param {string} s */
const cutDetail = (s) => s.replace(/[\r\n]+/g, ' ').trim().slice(0, DETAIL_MAX);

/** Sidecar path next to the video file: `<video full name>.video.json`. @param {string} videoFile */
export const videoLabelPath = (videoFile) => `${videoFile}.video.json`;

/** @param {{ mtimeMs: number, size: number }} st */
const makeStamp = (st) => `${st.mtimeMs}:${st.size}`;

// ---------- Pure track interpolation & visibility helpers ----------

/**
 * Evaluates a track at 0-based `frame`:
 * - Linearly interpolates between consecutive visible keyframes.
 * - An `outside` keyframe hides the track from that frame until the next visible keyframe.
 * - After the last keyframe, its box persists to the end unless it is `outside`.
 * - Before an `outside` keyframe, holds the preceding visible keyframe's box (never interpolates toward an invisible box).
 * Returns `{ box, occluded, keyframe }` or `null` when hidden.
 * @param {{ keyframes: readonly TrackKeyframe[] }} track
 * @param {number} frame
 * @returns {{ box: Box, occluded: boolean, keyframe: boolean } | null}
 */
export function trackStateAt(track, frame) {
  const kfs = track?.keyframes;
  if (!Array.isArray(kfs) || kfs.length === 0 || !Number.isFinite(frame)) return null;
  if (frame < kfs[0].frame) return null;

  // Binary search for largest index i with kfs[i].frame <= frame.
  let lo = 0;
  let hi = kfs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (kfs[mid].frame <= frame) lo = mid;
    else hi = mid - 1;
  }

  const prev = kfs[lo];
  if (prev.outside) return null;
  if (prev.frame === frame) {
    return {
      box: [prev.box[0], prev.box[1], prev.box[2], prev.box[3]],
      occluded: Boolean(prev.occluded),
      keyframe: true,
    };
  }

  const next = kfs[lo + 1];
  if (!next || next.outside) {
    return {
      box: [prev.box[0], prev.box[1], prev.box[2], prev.box[3]],
      occluded: Boolean(prev.occluded),
      keyframe: false,
    };
  }

  const span = next.frame - prev.frame;
  const t = span > 0 ? (frame - prev.frame) / span : 0;
  /** @type {Box} */
  const box = [
    prev.box[0] + (next.box[0] - prev.box[0]) * t,
    prev.box[1] + (next.box[1] - prev.box[1]) * t,
    prev.box[2] + (next.box[2] - prev.box[2]) * t,
    prev.box[3] + (next.box[3] - prev.box[3]) * t,
  ];
  return { box, occluded: Boolean(prev.occluded), keyframe: false };
}

/**
 * Returns the interpolated `[x1, y1, x2, y2]` box of `track` at `frame`, or `null` when hidden.
 * @param {{ keyframes: readonly TrackKeyframe[] }} track
 * @param {number} frame
 * @returns {Box | null}
 */
export function boxAt(track, frame) {
  const state = trackStateAt(track, frame);
  return state ? state.box : null;
}

/**
 * Computes all inclusive 0-based visible spans of `track` within `[0, totalFrames - 1]`.
 * Returns `null` if the track is never visible in range.
 * `openEnded` is true when the last visible keyframe persists past itself to the end of the video.
 * @param {{ keyframes: readonly TrackKeyframe[] }} track
 * @param {number} [totalFrames]
 * @returns {{ start: number, end: number, spans: { start: number, end: number }[], openEnded: boolean } | null}
 */
export function visibleRange(track, totalFrames) {
  const kfs = track?.keyframes;
  if (!Array.isArray(kfs) || kfs.length === 0) return null;
  if (totalFrames !== undefined && (!Number.isInteger(totalFrames) || totalFrames <= 0)) return null;
  const maxFrame = totalFrames !== undefined ? totalFrames - 1 : kfs[kfs.length - 1].frame;

  /** @type {{ start: number, end: number }[]} */
  const spans = [];
  let inSpan = false;
  let spanStart = 0;
  let lastInRangeKf = null;

  for (const kf of kfs) {
    if (kf.frame > maxFrame) break;
    lastInRangeKf = kf;
    if (!kf.outside) {
      if (!inSpan) {
        inSpan = true;
        spanStart = kf.frame;
      }
    } else if (inSpan) {
      if (kf.frame - 1 >= spanStart) spans.push({ start: spanStart, end: kf.frame - 1 });
      inSpan = false;
    }
  }

  let openEnded = false;
  if (inSpan && spanStart <= maxFrame) {
    spans.push({ start: spanStart, end: maxFrame });
    openEnded = Boolean(lastInRangeKf && !lastInRangeKf.outside && lastInRangeKf.frame < maxFrame);
  }

  if (spans.length === 0) return null;
  return {
    start: spans[0].start,
    end: spans[spans.length - 1].end,
    spans,
    openEnded,
  };
}

// ---------- Normalization & validation ----------

/**
 * Validates a `[x1, y1, x2, y2]` box with finite coordinates and `x1 < x2`, `y1 < y2`.
 * When `clamp` is provided (model hooks), clips coordinates into `[0, width] x [0, height]` before checking area.
 * @param {unknown} raw
 * @param {{ width: number, height: number }} [clamp]
 * @returns {Box | null}
 */
function normalizeBox(raw, clamp) {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  let [x1, y1, x2, y2] = raw;
  if (!finite(x1) || !finite(y1) || !finite(x2) || !finite(y2)) return null;
  if (clamp) {
    x1 = Math.max(0, Math.min(clamp.width, x1));
    y1 = Math.max(0, Math.min(clamp.height, y1));
    x2 = Math.max(0, Math.min(clamp.width, x2));
    y2 = Math.max(0, Math.min(clamp.height, y2));
  }
  if (!(x1 < x2 && y1 < y2)) return null;
  return [x1, y1, x2, y2];
}

/**
 * @param {unknown} raw
 * @param {{ frameCount?: number, id?: string, forcePending?: boolean }} [opts]
 * @returns {VideoSegment | null}
 */
function normalizeSegment(raw, { frameCount, id, forcePending = false } = {}) {
  if (!isRecord(raw)) return null;
  const sid = id ?? raw.id;
  if (!isId(sid)) return null;
  const { label, start, end, note = '', score } = raw;
  const source = forcePending ? 'auto' : (raw.source ?? 'manual');
  const review = forcePending ? 'pending' : (raw.review ?? 'accepted');
  if (!isLabel(label) || !isFrame(start) || !isFrame(end) || start > end) return null;
  if (frameCount !== undefined && end >= frameCount) return null;
  if (typeof note !== 'string' || note.length > LIMITS.MAX_NOTE) return null;
  if ((source !== 'manual' && source !== 'auto') || (review !== 'accepted' && review !== 'pending')) return null;
  if (score !== undefined && !(finite(score) && score >= 0 && score <= 1)) return null;
  return {
    id: sid,
    label: label.trim(),
    start,
    end,
    note,
    source,
    review,
    ...(score !== undefined ? { score } : {}),
  };
}

/**
 * @param {unknown} raw
 * @param {{ frameCount?: number, id?: string, forcePending?: boolean }} [opts]
 * @returns {VideoEvent | null}
 */
function normalizeEvent(raw, { frameCount, id, forcePending = false } = {}) {
  if (!isRecord(raw)) return null;
  const eid = id ?? raw.id;
  if (!isId(eid)) return null;
  const { label, frame, note, score } = raw;
  const source = forcePending ? 'auto' : (raw.source ?? 'manual');
  const review = forcePending ? 'pending' : (raw.review ?? 'accepted');
  if (!isLabel(label) || !isFrame(frame)) return null;
  if (frameCount !== undefined && frame >= frameCount) return null;
  if (note !== undefined && (typeof note !== 'string' || note.length > LIMITS.MAX_NOTE)) return null;
  if ((source !== 'manual' && source !== 'auto') || (review !== 'accepted' && review !== 'pending')) return null;
  if (score !== undefined && !(finite(score) && score >= 0 && score <= 1)) return null;
  return {
    id: eid,
    label: label.trim(),
    frame,
    ...(note !== undefined ? { note } : {}),
    source,
    review,
    ...(score !== undefined ? { score } : {}),
  };
}

/**
 * @param {unknown} raw
 * @param {{ frameCount?: number, clamp?: { width: number, height: number } }} [opts]
 * @returns {TrackKeyframe | null}
 */
function normalizeKeyframe(raw, { frameCount, clamp } = {}) {
  if (!isRecord(raw)) return null;
  const { frame, box, outside = false, occluded = false } = raw;
  if (!isFrame(frame)) return null;
  if (frameCount !== undefined && frame >= frameCount) return null;
  const normBox = normalizeBox(box, clamp);
  if (!normBox) return null;
  if (typeof outside !== 'boolean' || typeof occluded !== 'boolean') return null;
  return { frame, box: normBox, outside, occluded };
}

/**
 * @param {unknown} raw
 * @param {{ frameCount?: number, id?: string, forcePending?: boolean }} [opts]
 * @returns {TrackAction | null}
 */
function normalizeAction(raw, { frameCount, id, forcePending = false } = {}) {
  if (!isRecord(raw)) return null;
  const aid = id ?? raw.id;
  if (!isId(aid)) return null;
  const { label, start, end, score } = raw;
  const source = forcePending ? 'auto' : raw.source;
  const review = forcePending ? 'pending' : raw.review;
  if (!isLabel(label) || !isFrame(start) || !isFrame(end) || start > end) return null;
  if (frameCount !== undefined && end >= frameCount) return null;
  if (source !== undefined && source !== 'manual' && source !== 'auto') return null;
  if (review !== undefined && review !== 'accepted' && review !== 'pending') return null;
  if (score !== undefined && !(finite(score) && score >= 0 && score <= 1)) return null;
  return {
    id: aid,
    label: label.trim(),
    start,
    end,
    ...(source !== undefined ? { source } : {}),
    ...(review !== undefined ? { review } : {}),
    ...(score !== undefined ? { score } : {}),
  };
}

/**
 * @param {unknown} raw
 * @returns {VideoMeta | null}
 */
function parseStoredVideoMeta(raw) {
  if (!isRecord(raw)) return null;
  const { name, frames, fps, width, height, durationSec, vfr = false } = raw;
  if (typeof name !== 'string' || !name) return null;
  if (!isFrame(frames) || !finite(fps) || fps < 0) return null;
  if (!Number.isInteger(width) || Number(width) <= 0 || !Number.isInteger(height) || Number(height) <= 0) return null;
  if (!finite(durationSec) || durationSec < 0 || typeof vfr !== 'boolean') return null;
  return { name, frames, fps, width: Number(width), height: Number(height), durationSec, vfr };
}

/**
 * Splits stored segments, events, and tracks into editable items (in-range, valid, unique ids) and kept raw entries
 * (out-of-frame or unrepresentable) so writes preserve both unknown fields and out-of-range annotations verbatim.
 * @param {{ segments?: unknown[], events?: unknown[], tracks?: unknown[] }} data
 * @param {number | undefined} frameCount
 */
function splitStored(data, frameCount) {
  // Segments
  /** @type {VideoSegment[]} */
  const segments = [];
  /** @type {Map<string, Record<string, unknown>>} */
  const segById = new Map();
  /** @type {unknown[]} */
  const keptSegments = [];
  const usedSegIds = new Set();
  for (const raw of Array.isArray(data.segments) ? data.segments : []) {
    const seg = normalizeSegment(raw, { frameCount });
    if (!seg || usedSegIds.has(seg.id)) {
      keptSegments.push(raw);
      continue;
    }
    usedSegIds.add(seg.id);
    segments.push(seg);
    segById.set(seg.id, /** @type {Record<string, unknown>} */ (raw));
  }

  // Events
  /** @type {VideoEvent[]} */
  const events = [];
  /** @type {Map<string, Record<string, unknown>>} */
  const evtById = new Map();
  /** @type {unknown[]} */
  const keptEvents = [];
  const usedEvtIds = new Set();
  for (const raw of Array.isArray(data.events) ? data.events : []) {
    const evt = normalizeEvent(raw, { frameCount });
    if (!evt || usedEvtIds.has(evt.id)) {
      keptEvents.push(raw);
      continue;
    }
    usedEvtIds.add(evt.id);
    events.push(evt);
    evtById.set(evt.id, /** @type {Record<string, unknown>} */ (raw));
  }

  // Tracks (with per-track kept keyframes and kept actions when some fall outside frameCount)
  /** @type {VideoTrack[]} */
  const tracks = [];
  /** @type {Map<number, {
   *   raw: Record<string, unknown>,
   *   kfByFrame: Map<number, Record<string, unknown>>,
   *   keptKeyframes: unknown[],
   *   actById: Map<string, Record<string, unknown>>,
   *   keptActions: unknown[],
   * }>} */
  const trackMeta = new Map();
  /** @type {unknown[]} */
  const keptTracks = [];
  let keptKeyframeCount = 0;
  let keptActionCount = 0;
  const usedTrackIds = new Set();

  for (const raw of Array.isArray(data.tracks) ? data.tracks : []) {
    if (!isRecord(raw)) {
      keptTracks.push(raw);
      continue;
    }
    const { id, label, source = 'manual', review = 'accepted', score, keyframes, actions = [] } = raw;
    if (
      !isTrackId(id) ||
      usedTrackIds.has(id) ||
      !isLabel(label) ||
      (source !== 'manual' && source !== 'auto') ||
      (review !== 'accepted' && review !== 'pending') ||
      (score !== undefined && !(finite(score) && score >= 0 && score <= 1)) ||
      !Array.isArray(keyframes) ||
      !Array.isArray(actions)
    ) {
      keptTracks.push(raw);
      continue;
    }

    /** @type {TrackKeyframe[]} */
    const editKfs = [];
    /** @type {Map<number, Record<string, unknown>>} */
    const kfByFrame = new Map();
    /** @type {unknown[]} */
    const keptKfs = [];
    const seenKfFrames = new Set();
    let lastFrame = -1;
    let sortedOk = true;
    for (const rawKf of keyframes) {
      const kf = normalizeKeyframe(rawKf, { frameCount });
      if (!kf || seenKfFrames.has(kf.frame)) {
        keptKfs.push(rawKf);
        continue;
      }
      if (kf.frame <= lastFrame) sortedOk = false;
      lastFrame = kf.frame;
      seenKfFrames.add(kf.frame);
      editKfs.push(kf);
      kfByFrame.set(kf.frame, /** @type {Record<string, unknown>} */ (rawKf));
    }

    if (editKfs.length === 0) {
      keptTracks.push(raw);
      continue;
    }
    if (!sortedOk) editKfs.sort((a, b) => a.frame - b.frame);

    /** @type {TrackAction[]} */
    const editActs = [];
    /** @type {Map<string, Record<string, unknown>>} */
    const actById = new Map();
    /** @type {unknown[]} */
    const keptActs = [];
    const seenActIds = new Set();
    for (const rawAct of actions) {
      const act = normalizeAction(rawAct, { frameCount });
      if (!act || seenActIds.has(act.id)) {
        keptActs.push(rawAct);
        continue;
      }
      seenActIds.add(act.id);
      editActs.push(act);
      actById.set(act.id, /** @type {Record<string, unknown>} */ (rawAct));
    }

    usedTrackIds.add(id);
    keptKeyframeCount += keptKfs.length;
    keptActionCount += keptActs.length;
    tracks.push({
      id,
      label: label.trim(),
      source,
      review,
      ...(score !== undefined ? { score } : {}),
      keyframes: editKfs,
      actions: editActs,
    });
    trackMeta.set(id, { raw, kfByFrame, keptKeyframes: keptKfs, actById, keptActions: keptActs });
  }

  return {
    segments,
    segById,
    keptSegments,
    events,
    evtById,
    keptEvents,
    tracks,
    trackMeta,
    keptTracks,
    keptCounts: {
      segments: keptSegments.length,
      events: keptEvents.length,
      tracks: keptTracks.length,
      keyframes: keptKeyframeCount,
      actions: keptActionCount,
    },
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
  if (!isRecord(data) || data.format !== FORMAT || data.version !== VERSION) {
    throw new Error('LABEL_INVALID');
  }
  for (const key of ['videoLabels', 'segments', 'events', 'tracks']) {
    if (data[key] !== undefined && !Array.isArray(data[key])) throw new Error('LABEL_INVALID');
  }
  return /** @type {Record<string, unknown> & { videoLabels?: unknown[], segments?: unknown[], events?: unknown[], tracks?: unknown[] }} */ (data);
}

/** @param {string} file */
async function readCurrent(file) {
  try {
    // stat before reading so a concurrent write before save triggers LABEL_CONFLICT.
    const st = await stat(file);
    const rawText = await readFile(file, 'utf8');
    return { stamp: makeStamp(st), rawText, data: parseLabelFile(rawText) };
  } catch (err) {
    if (err instanceof Error && err.message === 'LABEL_INVALID') throw err;
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return { stamp: null, rawText: null, data: null };
    throw new Error('LABEL_UNREADABLE');
  }
}

/**
 * Reads a video's sidecar JSON (`<video>.video.json`).
 * Foreign or malformed JSON throws `LABEL_INVALID`; I/O errors throw `LABEL_UNREADABLE`.
 * Items outside `frameCount` (when provided) are kept untouched on disk and not returned for editing.
 * @param {string} videoFile
 * @param {number} [frameCount]
 */
export async function readVideoLabels(videoFile, frameCount) {
  const { stamp, data } = await readCurrent(videoLabelPath(videoFile));
  if (!data) {
    return {
      stamp: /** @type {string | null} */ (null),
      video: /** @type {VideoMeta | null} */ (null),
      videoLabels: /** @type {string[]} */ ([]),
      segments: /** @type {VideoSegment[]} */ ([]),
      events: /** @type {VideoEvent[]} */ ([]),
      tracks: /** @type {VideoTrack[]} */ ([]),
      kept: { segments: 0, events: 0, tracks: 0, keyframes: 0, actions: 0 },
    };
  }
  const storedVideo = parseStoredVideoMeta(data.video);
  const limitFrames = frameCount ?? storedVideo?.frames;
  const split = splitStored(data, limitFrames);
  const videoLabels = Array.isArray(data.videoLabels)
    ? [...new Set(data.videoLabels.filter(isLabel).map((s) => s.trim()))]
    : [];
  return {
    stamp,
    video: storedVideo,
    videoLabels,
    segments: split.segments,
    events: split.events,
    tracks: split.tracks,
    kept: split.keptCounts,
  };
}

/**
 * Strictly validates a save payload from the page against authoritative `video` metadata.
 * Throws `VIDEO_BAD_REQUEST` on any schema, uniqueness, ordering, box, range, or size-limit violation.
 * @param {unknown} value
 * @param {VideoMeta} video
 * @returns {VideoEdit}
 */
export function checkVideoEdit(value, video) {
  const bad = () => new Error('VIDEO_BAD_REQUEST');
  if (!isRecord(value)) throw bad();
  const { stamp, videoLabels = [], segments = [], events = [], tracks = [] } = value;
  if (!(stamp === null || (typeof stamp === 'string' && stamp.length > 0 && stamp.length <= 128))) throw bad();

  if (!Array.isArray(videoLabels) || videoLabels.length > LIMITS.MAX_VIDEO_LABELS) throw bad();
  const checkedVideoLabels = [
    ...new Set(
      Array.from(videoLabels, (l) => {
        if (!isLabel(l)) throw bad();
        return l.trim();
      }),
    ),
  ];

  const frameCount = video.frames > 0 ? video.frames : undefined;

  if (!Array.isArray(segments) || segments.length > LIMITS.MAX_SEGMENTS) throw bad();
  const segIds = new Set();
  const checkedSegments = Array.from(segments, (raw) => {
    const seg = normalizeSegment(raw, { frameCount });
    if (!seg || segIds.has(seg.id)) throw bad();
    segIds.add(seg.id);
    return seg;
  });

  if (!Array.isArray(events) || events.length > LIMITS.MAX_EVENTS) throw bad();
  const evtIds = new Set();
  const checkedEvents = Array.from(events, (raw) => {
    const evt = normalizeEvent(raw, { frameCount });
    if (!evt || evtIds.has(evt.id)) throw bad();
    evtIds.add(evt.id);
    return evt;
  });

  if (!Array.isArray(tracks) || tracks.length > LIMITS.MAX_TRACKS) throw bad();
  const trackIds = new Set();
  let totalKeyframes = 0;
  let totalActions = 0;
  const checkedTracks = Array.from(tracks, (raw) => {
    if (!isRecord(raw)) throw bad();
    const { id, label, source = 'manual', review = 'accepted', score, keyframes, actions = [] } = raw;
    if (!isTrackId(id) || trackIds.has(id) || !isLabel(label)) throw bad();
    if ((source !== 'manual' && source !== 'auto') || (review !== 'accepted' && review !== 'pending')) throw bad();
    if (score !== undefined && !(finite(score) && score >= 0 && score <= 1)) throw bad();
    if (!Array.isArray(keyframes) || keyframes.length === 0) throw bad();
    totalKeyframes += keyframes.length;
    if (totalKeyframes > LIMITS.MAX_KEYFRAMES) throw bad();
    if (!Array.isArray(actions)) throw bad();
    totalActions += actions.length;
    if (totalActions > LIMITS.MAX_ACTIONS) throw bad();

    let prevFrame = -1;
    const checkedKeyframes = Array.from(keyframes, (rawKf) => {
      const kf = normalizeKeyframe(rawKf, { frameCount });
      if (!kf || kf.frame <= prevFrame) throw bad();
      prevFrame = kf.frame;
      return kf;
    });

    const actIds = new Set();
    const checkedActions = Array.from(actions, (rawAct) => {
      const act = normalizeAction(rawAct, { frameCount });
      if (!act || actIds.has(act.id)) throw bad();
      actIds.add(act.id);
      return act;
    });

    trackIds.add(id);
    return {
      id,
      label: label.trim(),
      source: /** @type {'manual' | 'auto'} */ (source),
      review: /** @type {'accepted' | 'pending'} */ (review),
      ...(score !== undefined ? { score } : {}),
      keyframes: checkedKeyframes,
      actions: checkedActions,
    };
  });

  return {
    stamp,
    video: { ...video, name: path.basename(video.name) },
    videoLabels: checkedVideoLabels,
    segments: checkedSegments,
    events: checkedEvents,
    tracks: checkedTracks,
  };
}

/**
 * Atomically writes the video sidecar after re-reading and checking `mtimeMs:size` (`LABEL_CONFLICT`).
 * Preserves unknown top-level and item fields plus out-of-frame/unrepresentable entries.
 * Never creates a file for an unlabeled video and skips rewriting when the serialized output is unchanged.
 * @param {string} videoFile
 * @param {VideoEdit} edit validated by checkVideoEdit
 */
export async function writeVideoLabels(videoFile, edit) {
  const file = videoLabelPath(videoFile);
  const { stamp, rawText, data } = await readCurrent(file).catch((err) => {
    throw err instanceof Error && err.message === 'LABEL_INVALID' ? err : new Error('LABEL_SAVE_FAILED');
  });
  if (stamp !== edit.stamp) throw new Error('LABEL_CONFLICT');

  const frameCount = edit.video.frames > 0 ? edit.video.frames : undefined;
  const split = data ? splitStored(data, frameCount) : null;

  const mergedSegments = [
    ...edit.segments.map((s) => ({ ...split?.segById.get(s.id), ...s })),
    ...(split?.keptSegments ?? []),
  ];
  const mergedEvents = [
    ...edit.events.map((e) => ({ ...split?.evtById.get(e.id), ...e })),
    ...(split?.keptEvents ?? []),
  ];
  const mergedTracks = [
    ...edit.tracks.map((t) => {
      const meta = split?.trackMeta.get(t.id);
      const mergedKfs = [
        ...t.keyframes.map((kf) => ({ ...meta?.kfByFrame.get(kf.frame), ...kf })),
        ...(meta?.keptKeyframes ?? []),
      ];
      // Re-sort kept numeric keyframes by frame while leaving non-numeric raw objects at the end.
      mergedKfs.sort((a, b) => {
        const fa = isRecord(a) && finite(a.frame) ? a.frame : Number.POSITIVE_INFINITY;
        const fb = isRecord(b) && finite(b.frame) ? b.frame : Number.POSITIVE_INFINITY;
        return fa - fb;
      });
      const mergedActs = [
        ...t.actions.map((a) => ({ ...meta?.actById.get(a.id), ...a })),
        ...(meta?.keptActions ?? []),
      ];
      return {
        ...meta?.raw,
        ...t,
        keyframes: mergedKfs,
        actions: mergedActs,
      };
    }),
    ...(split?.keptTracks ?? []),
  ];

  if (
    !data &&
    edit.videoLabels.length === 0 &&
    mergedSegments.length === 0 &&
    mergedEvents.length === 0 &&
    mergedTracks.length === 0
  ) {
    return { stamp: null };
  }

  const out = {
    ...data,
    format: FORMAT,
    version: VERSION,
    video: {
      ...(isRecord(data?.video) ? data.video : null),
      name: path.basename(videoFile),
      frames: edit.video.frames,
      fps: edit.video.fps,
      width: edit.video.width,
      height: edit.video.height,
      durationSec: edit.video.durationSec,
      vfr: edit.video.vfr,
    },
    videoLabels: edit.videoLabels,
    segments: mergedSegments,
    events: mergedEvents,
    tracks: mergedTracks,
  };

  const text = `${JSON.stringify(out, null, 2)}\n`;
  // Avoid rewriting an untouched file so mtime and backups remain stable.
  if (rawText !== null && text === rawText) {
    return { stamp };
  }

  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, file);
    const st = await stat(file);
    return { stamp: makeStamp(st) };
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    throw new Error('LABEL_SAVE_FAILED');
  }
}

/**
 * Collects unique labels across a folder's labeled videos (up to `limit` labeled files).
 * @param {{ file: string, labeled: boolean }[]} files
 * @param {number} [limit]
 */
export async function folderVocabulary(files, limit = 5000) {
  const videoLabels = new Set();
  const segmentLabels = new Set();
  const eventLabels = new Set();
  const trackLabels = new Set();
  const actionLabels = new Set();
  for (const { file } of files.filter((f) => f.labeled).slice(0, limit)) {
    const read = await readVideoLabels(file).catch(() => null);
    if (!read) continue;
    read.videoLabels.forEach((l) => videoLabels.add(l));
    for (const s of read.segments) segmentLabels.add(s.label);
    for (const e of read.events) eventLabels.add(e.label);
    for (const t of read.tracks) {
      trackLabels.add(t.label);
      for (const a of t.actions) actionLabels.add(a.label);
    }
  }
  const sort = (/** @type {Set<string>} */ s) => [...s].sort((a, b) => a.localeCompare(b));
  return {
    videoLabels: sort(videoLabels),
    segmentLabels: sort(segmentLabels),
    eventLabels: sort(eventLabels),
    trackLabels: sort(trackLabels),
    actionLabels: sort(actionLabels),
  };
}

// ---------- Model hook contract (report 6.4) ----------

/**
 * Validates hook `/info` reply for video:
 * `{ schemaVersion: 1, modelId, modelVersion, runtime?, tasks ⊆ VIDEO_TASKS (non-empty, unique) }`.
 * @param {unknown} value
 */
export function validateVideoInfo(value) {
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
    !tasks.every((t) => typeof t === 'string' && VIDEO_TASKS.includes(t)) ||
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
    tasks: /** @type {('temporal-action' | 'event' | 'tracking' | 'spatiotemporal' | 'video-classification')[]} */ (tasks),
  };
}

/**
 * Validates a hook `/predict` reply for one video. Every accepted suggestion is marked `source: 'auto', review: 'pending'`.
 * Invalid items are dropped and counted in `dropped`.
 * @param {unknown} reply
 * @param {{ modelId: string, modelVersion: string }} info
 * @param {{ frameCount: number, width: number, height: number }} bounds
 */
export function checkVideoPrediction(reply, info, bounds) {
  if (isRecord(reply) && reply.schemaVersion === 1 && typeof reply.error === 'string') {
    throw new Error(`HOOK_ERROR:${cutDetail(reply.error)}`);
  }
  const same = (/** @type {unknown} */ v, /** @type {string} */ want) => typeof v === 'string' && v.trim() === want;
  if (!isRecord(reply) || reply.schemaVersion !== 1 || !same(reply.modelId, info.modelId) || !same(reply.modelVersion, info.modelVersion)) {
    throw new Error('HOOK_INVALID_RESPONSE');
  }
  const { videoLabels = [], segments = [], events = [], tracks = [] } = reply;
  if (
    !Array.isArray(videoLabels) ||
    !Array.isArray(segments) ||
    !Array.isArray(events) ||
    !Array.isArray(tracks) ||
    videoLabels.length > LIMITS.MAX_VIDEO_LABELS ||
    segments.length > LIMITS.MAX_SEGMENTS ||
    events.length > LIMITS.MAX_EVENTS ||
    tracks.length > LIMITS.MAX_TRACKS
  ) {
    throw new Error('HOOK_INVALID_RESPONSE');
  }

  let dropped = 0;

  /** @type {string[]} */
  const outVideoLabels = [];
  const seenVl = new Set();
  for (const l of videoLabels) {
    if (!isLabel(l)) {
      dropped++;
      continue;
    }
    const trimmed = l.trim();
    if (!seenVl.has(trimmed)) {
      seenVl.add(trimmed);
      outVideoLabels.push(trimmed);
    }
  }

  /** @type {Omit<VideoSegment, 'id'>[]} */
  const outSegments = [];
  for (const raw of segments) {
    const seg = normalizeSegment(raw, { frameCount: bounds.frameCount, id: 'p', forcePending: true });
    if (!seg) {
      dropped++;
      continue;
    }
    const { id: _id, ...rest } = seg;
    outSegments.push(rest);
  }

  /** @type {Omit<VideoEvent, 'id'>[]} */
  const outEvents = [];
  for (const raw of events) {
    const evt = normalizeEvent(raw, { frameCount: bounds.frameCount, id: 'p', forcePending: true });
    if (!evt) {
      dropped++;
      continue;
    }
    const { id: _id, ...rest } = evt;
    outEvents.push(rest);
  }

  /** @type {VideoTrack[]} */
  const outTracks = [];
  const usedTrackIds = new Set();
  let nextTrackId = 1;
  let totalKfs = 0;
  let totalActs = 0;
  const clamp = { width: bounds.width, height: bounds.height };

  for (const raw of tracks) {
    if (!isRecord(raw) || !isLabel(raw.label) || !Array.isArray(raw.keyframes) || raw.keyframes.length === 0) {
      dropped++;
      continue;
    }
    if (raw.score !== undefined && !(finite(raw.score) && raw.score >= 0 && raw.score <= 1)) {
      dropped++;
      continue;
    }
    const rawActions = raw.actions ?? [];
    if (!Array.isArray(rawActions)) {
      dropped++;
      continue;
    }

    /** @type {TrackKeyframe[]} */
    const kfs = [];
    const kfFrames = new Set();
    let kfInvalid = false;
    for (const rawKf of raw.keyframes) {
      if (totalKfs + kfs.length >= LIMITS.MAX_KEYFRAMES) {
        kfInvalid = true;
        break;
      }
      const kf = normalizeKeyframe(rawKf, { frameCount: bounds.frameCount, clamp });
      if (!kf || kfFrames.has(kf.frame)) {
        kfInvalid = true;
        break;
      }
      kfFrames.add(kf.frame);
      kfs.push(kf);
    }
    if (kfInvalid || kfs.length === 0) {
      dropped++;
      continue;
    }
    kfs.sort((a, b) => a.frame - b.frame);
    totalKfs += kfs.length;

    /** @type {TrackAction[]} */
    const acts = [];
    let actSeq = 1;
    for (const rawAct of rawActions) {
      if (totalActs >= LIMITS.MAX_ACTIONS) {
        dropped++;
        continue;
      }
      const act = normalizeAction(rawAct, {
        frameCount: bounds.frameCount,
        id: isRecord(rawAct) && isId(rawAct.id) ? rawAct.id : `pa${actSeq++}`,
        forcePending: true,
      });
      if (!act) {
        dropped++;
        continue;
      }
      totalActs++;
      acts.push(act);
    }

    let tid = isTrackId(raw.id) && !usedTrackIds.has(raw.id) ? raw.id : nextTrackId;
    while (usedTrackIds.has(tid)) tid++;
    usedTrackIds.add(tid);
    nextTrackId = Math.max(nextTrackId, tid + 1);

    outTracks.push({
      id: tid,
      label: raw.label.trim(),
      source: 'auto',
      review: 'pending',
      ...(raw.score !== undefined ? { score: raw.score } : {}),
      keyframes: kfs,
      actions: acts,
    });
  }

  return {
    videoLabels: outVideoLabels,
    segments: outSegments,
    events: outEvents,
    tracks: outTracks,
    dropped,
  };
}
