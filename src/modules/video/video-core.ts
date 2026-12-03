// Pure video-timeline math, PTS frame lookup, segment row packing, live-mark state machine,
// and CVAT-compatible object-tracking interpolation and editing operations.
// Electron- and DOM-free so Node tests (`video-core.test.ts`) run directly.

export type Box = [number, number, number, number];

export interface KeyframeLike {
  frame: number;
  box: Box;
  outside: boolean;
  occluded: boolean;
}

export interface TrackActionLike {
  id: string;
  label: string;
  start: number;
  end: number;
}

export interface TrackLike {
  id: number;
  label: string;
  keyframes: readonly KeyframeLike[];
  actions?: readonly TrackActionLike[];
}

export interface TrackFrameState {
  box: Box;
  occluded: boolean;
  keyframe: boolean;
}

export interface VisibleSpan {
  start: number;
  end: number;
}

export interface TrackVisibleRange {
  start: number;
  end: number;
  spans: VisibleSpan[];
  openEnded: boolean;
}

export interface LetterboxRect {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

export type BoxHandle = 'nw' | 'ne' | 'sw' | 'se';
export type BoxHitPart = BoxHandle | 'body';

export interface BoxHit {
  id: number;
  part: BoxHitPart;
}

export interface SegmentLike {
  id: string;
  label: string;
  start: number;
  end: number;
}

export interface EventLike {
  id: string;
  label: string;
  frame: number;
}

export interface LabelGroup<T extends SegmentLike = SegmentLike> {
  label: string;
  lanes: T[][];
}

export interface VideoView {
  /** Frame coordinate at x = 0 (frame `i` occupies `[i, i + 1)`). */
  start: number;
  pxPerFrame: number;
}

export interface VideoSegmentHit {
  id: string;
  part: 'start' | 'end' | 'body';
}

export type LiveMarkState = Readonly<Record<string, number>>;

export interface LiveMarkResult {
  next: Record<string, number>;
  completed: { label: string; start: number; end: number } | null;
}

export const EDGE_PX = 5;
export const MAX_TRACK_PX = 30_000_000;
export const MAX_PX_PER_FRAME = 60;

/** Clamps a frame index into `[0, frames - 1]` (or `0` when `frames <= 0`). */
export function clampFrame(frame: number, frames: number): number {
  if (!(frames > 0) || !Number.isFinite(frame)) return 0;
  return Math.max(0, Math.min(frames - 1, Math.round(frame)));
}

/**
 * Clamps and normalizes an inclusive `[start, end]` frame interval inside `[0, frames - 1]` with `start <= end`.
 * Returns `null` when `frames <= 0` or inputs are non-finite.
 */
export function clampSegment(start: number, end: number, frames: number): { start: number; end: number } | null {
  if (!(frames > 0) || !Number.isFinite(start) || !Number.isFinite(end)) return null;
  const s = clampFrame(Math.min(start, end), frames);
  const e = clampFrame(Math.max(start, end), frames);
  return { start: s, end: e };
}

/**
 * Largest frame index `i` with `pts[i] <= mediaTime - offset + 1e-6`, clamped to `[0, pts.length - 1]`.
 * Uses binary search so 600k-frame (3-hour) tables resolve in <20 steps.
 */
export function frameAt(pts: ArrayLike<number>, mediaTime: number, offset = 0): number {
  const n = pts.length;
  if (n === 0 || !Number.isFinite(mediaTime)) return 0;
  const off = Number.isFinite(offset) ? offset : 0;
  const target = mediaTime - off + 1e-6;
  if (target < pts[0]) return 0;
  if (target >= pts[n - 1]) return n - 1;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pts[mid] <= target) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Duration of frame `i` in seconds: `pts[i + 1] - pts[i]` when positive, otherwise `1 / fps`
 * (or the preceding delta / `1 / 25` fallback).
 */
export function frameDuration(pts: ArrayLike<number>, i: number, fps: number): number {
  const n = pts.length;
  const nominal = fps > 0 && Number.isFinite(fps) ? 1 / fps : 1 / 25;
  if (n === 0) return nominal;
  const idx = Math.max(0, Math.min(n - 1, Math.trunc(i)));
  if (idx + 1 < n) {
    const dt = pts[idx + 1] - pts[idx];
    if (Number.isFinite(dt) && dt > 0) return dt;
  }
  if (fps > 0 && Number.isFinite(fps)) return 1 / fps;
  if (idx > 0) {
    const prev = pts[idx] - pts[idx - 1];
    if (Number.isFinite(prev) && prev > 0) return prev;
  }
  return nominal;
}

/**
 * Target media time for seeking to frame `i`: midpoint of frame `i` and `i + 1`,
 * or `pts[i] + frameDuration / 2` for the last frame. Adds `offset` when calibrated.
 */
export function seekTimeFor(pts: ArrayLike<number>, i: number, fps: number, offset = 0): number {
  const n = pts.length;
  if (n === 0) return 0;
  const idx = Math.max(0, Math.min(n - 1, Math.trunc(i)));
  const off = Number.isFinite(offset) ? offset : 0;
  const base =
    idx + 1 < n && pts[idx + 1] > pts[idx]
      ? (pts[idx] + pts[idx + 1]) / 2
      : pts[idx] + frameDuration(pts, idx, fps) / 2;
  return base + off;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const pad3 = (n: number) => String(n).padStart(3, '0');

/** Formats seconds as `MM:SS.mmm` (or `HH:MM:SS.mmm` for >= 1 hour). */
export function timecode(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '00:00.000';
  const totalMs = Math.round(sec * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return h > 0 ? `${pad2(h)}:${pad2(m)}:${pad2(s)}.${pad3(ms)}` : `${pad2(m)}:${pad2(s)}.${pad3(ms)}`;
}

/**
 * Packs inclusive `[start, end]` segments into non-overlapping sub-rows per label.
 * Overlapping segments (`next.start <= laneEnd`) go into extra lanes. Each lane is sorted by `start` (and `end`),
 * enabling O(log N) visible-range lookup during rendering and hit testing.
 */
export function packSegmentsByLabel<T extends SegmentLike>(
  segments: readonly T[],
  labels: readonly string[] = [],
): LabelGroup<T>[] {
  const order: string[] = [];
  const seen = new Set<string>();
  const byLabel = new Map<string, T[]>();

  for (const lbl of labels) {
    if (lbl && !seen.has(lbl)) {
      seen.add(lbl);
      order.push(lbl);
      byLabel.set(lbl, []);
    }
  }
  for (const seg of segments) {
    if (!seen.has(seg.label)) {
      seen.add(seg.label);
      order.push(seg.label);
      byLabel.set(seg.label, []);
    }
    byLabel.get(seg.label)!.push(seg);
  }

  return order.map((label) => {
    const list = byLabel.get(label)!;
    if (list.length === 0) return { label, lanes: [[]] };
    const sorted = [...list].sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id));
    const lanes: T[][] = [];
    const laneEnds: number[] = [];
    for (const seg of sorted) {
      let placed = false;
      for (let r = 0; r < laneEnds.length; r++) {
        if (seg.start > laneEnds[r]) {
          lanes[r].push(seg);
          laneEnds[r] = seg.end;
          placed = true;
          break;
        }
      }
      if (!placed) {
        lanes.push([seg]);
        laneEnds.push(seg.end);
      }
    }
    return { label, lanes };
  });
}

/**
 * Returns the index range `[from, to)` of segments in a packed (non-overlapping, sorted) lane intersecting
 * `[visStart, visEnd]`. O(log N) so 100k-segment timelines draw only visible bars.
 */
export function visibleSliceInLane<T extends SegmentLike>(
  lane: readonly T[],
  visStart: number,
  visEnd: number,
): [number, number] {
  const n = lane.length;
  if (n === 0 || visEnd < visStart) return [0, 0];

  // Smallest index with lane[i].end >= visStart
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lane[mid].end < visStart) lo = mid + 1;
    else hi = mid;
  }
  const from = lo;

  // Smallest index >= from with lane[i].start > visEnd
  lo = from;
  hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lane[mid].start <= visEnd) lo = mid + 1;
    else hi = mid;
  }
  return [from, lo];
}

/** Returns the index range `[from, to)` of sorted events with `visStart <= frame <= visEnd`. */
export function visibleEventsSlice<T extends EventLike>(
  sortedEvents: readonly T[],
  visStart: number,
  visEnd: number,
): [number, number] {
  const n = sortedEvents.length;
  if (n === 0 || visEnd < visStart) return [0, 0];
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedEvents[mid].frame < visStart) lo = mid + 1;
    else hi = mid;
  }
  const from = lo;
  lo = from;
  hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedEvents[mid].frame <= visEnd) lo = mid + 1;
    else hi = mid;
  }
  return [from, lo];
}

/** Converts a reaction time setting (clamped 0–1000 ms) into whole frames at `fps`. */
export function reactionFrames(reactionMs: number, fps: number): number {
  if (!Number.isFinite(reactionMs) || !(fps > 0) || !Number.isFinite(fps)) return 0;
  const clamped = Math.max(0, Math.min(1000, reactionMs));
  return Math.round((clamped / 1000) * fps);
}

/**
 * Live-mark state machine for hotkey labeling during playback:
 * - First press of `label`: opens a live mark starting at `clampFrame(currentFrame - reactFrames, frames)`.
 * - Second press of the same `label`: closes it and returns the completed normalized segment.
 * - Pressing another label while one is open starts a parallel live mark without closing the first.
 */
export function toggleLiveMark(
  active: LiveMarkState,
  label: string,
  currentFrame: number,
  frames: number,
  reactFrames: number,
): LiveMarkResult {
  const clean = label.trim();
  if (!clean || !(frames > 0) || !Number.isFinite(currentFrame)) {
    return { next: { ...active }, completed: null };
  }
  const shift = Number.isFinite(reactFrames) ? Math.max(0, Math.round(reactFrames)) : 0;
  const adj = clampFrame(currentFrame - shift, frames);

  if (Object.prototype.hasOwnProperty.call(active, clean)) {
    const startFrame = active[clean];
    const next: Record<string, number> = { ...active };
    delete next[clean];
    const norm = clampSegment(startFrame, adj, frames);
    return {
      next,
      completed: norm ? { label: clean, start: norm.start, end: norm.end } : null,
    };
  }

  return {
    next: { ...active, [clean]: adj },
    completed: null,
  };
}

/** Maximum zoom in px/frame capped by browser scroll track limits. */
export function maxPxPerFrameFor(frames: number): number {
  const span = Math.max(1, frames);
  return Math.max(1e-6, Math.min(MAX_PX_PER_FRAME, MAX_TRACK_PX / span));
}

/** Fits the whole video (`frames` frames) across `width` pixels. */
export function fitVideoView(frames: number, width: number): VideoView {
  const span = Math.max(1, frames);
  const w = Math.max(1, width);
  return { start: 0, pxPerFrame: Math.min(maxPxPerFrameFor(frames), w / span) };
}

/** Clamps timeline viewport within `[0, frames]` and zoom between fit and max zoom. */
export function clampVideoView(view: VideoView, frames: number, width: number): VideoView {
  const span = Math.max(1, frames);
  const w = Math.max(1, width);
  const maxPx = maxPxPerFrameFor(frames);
  const minPx = Math.min(maxPx, w / span);
  const pxPerFrame = Math.min(maxPx, Math.max(minPx, view.pxPerFrame));
  const visFrames = w / pxPerFrame;
  const maxStart = Math.max(0, span - visFrames);
  const start = Math.min(maxStart, Math.max(0, view.start));
  return { start, pxPerFrame };
}

/** Zooms timeline around pixel `anchorX` (relative to plot area left), keeping the frame under pointer fixed. */
export function zoomVideoAround(
  view: VideoView,
  factor: number,
  anchorX: number,
  frames: number,
  width: number,
): VideoView {
  const span = Math.max(1, frames);
  const w = Math.max(1, width);
  const maxPx = maxPxPerFrameFor(frames);
  const minPx = Math.min(maxPx, w / span);
  const anchorFrame = view.start + anchorX / view.pxPerFrame;
  const pxPerFrame = Math.min(maxPx, Math.max(minPx, view.pxPerFrame * factor));
  return clampVideoView({ start: anchorFrame - anchorX / pxPerFrame, pxPerFrame }, frames, w);
}

/** Nice integer frame step for the timeline ruler leaving at least `minPx` pixels between labels. */
export function videoTickStep(pxPerFrame: number, minPx = 110): number {
  if (!(pxPerFrame > 0)) return 1;
  const raw = Math.max(1, minPx / pxPerFrame);
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const mult of [1, 2, 5, 10]) {
    const step = Math.round(mult * pow);
    if (step >= raw) return Math.max(1, step);
  }
  return Math.max(1, Math.round(10 * pow));
}

/** Deterministic HSL color per label name (consistent with audio/time-series/NER editors). */
export function videoLabelColor(label: string, alpha = 1): string {
  let hue = 0;
  for (const ch of label) hue = (hue * 31 + ch.codePointAt(0)!) % 360;
  return `hsl(${hue} 75% 48% / ${alpha})`;
}

/** Hit-tests a packed non-overlapping lane at pixel `relX` (relative to plot left). */
export function hitSegmentInLane<T extends SegmentLike>(
  lane: readonly T[],
  relX: number,
  view: VideoView,
): VideoSegmentHit | null {
  if (lane.length === 0 || !(view.pxPerFrame > 0)) return null;
  const padFrames = (EDGE_PX + 4) / view.pxPerFrame;
  const centerFrame = view.start + relX / view.pxPerFrame;
  const [from, to] = visibleSliceInLane(lane, Math.floor(centerFrame - padFrames) - 1, Math.ceil(centerFrame + padFrames) + 1);
  for (let i = from; i < to; i++) {
    const seg = lane[i];
    const x0 = (seg.start - view.start) * view.pxPerFrame;
    const x1 = Math.max(x0 + 4, (seg.end + 1 - view.start) * view.pxPerFrame);
    if (relX < x0 - EDGE_PX || relX > x1 + EDGE_PX) continue;
    const width = x1 - x0;
    const edge = Math.min(EDGE_PX, width / 3);
    if (width >= 10 && Math.abs(relX - x0) <= edge) return { id: seg.id, part: 'start' };
    if (width >= 10 && Math.abs(relX - x1) <= edge) return { id: seg.id, part: 'end' };
    if (relX >= x0 && relX <= x1) return { id: seg.id, part: 'body' };
  }
  return null;
}

/** Allocates the next unused id with prefix (`s1`, `e1`, `a1`, ...). */
export function nextVideoId(prefix: 's' | 'e' | 'a', existingIds: Iterable<string>): string {
  const used = new Set(existingIds);
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

// ---------- Object tracking: interpolation, visibility, geometry, and track ops ----------

export const MIN_BOX_PX = 2;
export const HANDLE_HIT_PX = 8;

/** Rounds a coordinate to 2 decimal places (matches sidecar/export/data-boxes precision). */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Evaluates a track at 0-based `frame` with exact CVAT / `electron/video-labels.js` semantics:
 * - Keyframes are sorted and unique by `frame`.
 * - Linearly interpolates between consecutive visible keyframes.
 * - An `outside` keyframe hides the track from that frame until the next visible keyframe.
 * - Before an `outside` keyframe, holds the preceding visible keyframe's box.
 * - After the last keyframe, holds its box unless it is `outside`.
 * - `occluded` is a per-keyframe flag that holds until the next keyframe.
 */
export function trackStateAt(
  track: { keyframes: readonly KeyframeLike[] } | null | undefined,
  frame: number,
): TrackFrameState | null {
  const kfs = track?.keyframes;
  if (!Array.isArray(kfs) || kfs.length === 0 || !Number.isFinite(frame)) return null;
  if (frame < kfs[0].frame) return null;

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
  const box: Box = [
    prev.box[0] + (next.box[0] - prev.box[0]) * t,
    prev.box[1] + (next.box[1] - prev.box[1]) * t,
    prev.box[2] + (next.box[2] - prev.box[2]) * t,
    prev.box[3] + (next.box[3] - prev.box[3]) * t,
  ];
  return { box, occluded: Boolean(prev.occluded), keyframe: false };
}

/** Returns the interpolated `[x1, y1, x2, y2]` box of `track` at `frame`, or `null` when hidden. */
export function boxAt(
  track: { keyframes: readonly KeyframeLike[] } | null | undefined,
  frame: number,
): Box | null {
  const st = trackStateAt(track, frame);
  return st ? st.box : null;
}

/**
 * Computes all inclusive 0-based visible spans of `track` within `[0, totalFrames - 1]`.
 * Exact TS twin of `electron/video-labels.js` `visibleRange`.
 */
export function visibleRange(
  track: { keyframes: readonly KeyframeLike[] } | null | undefined,
  totalFrames?: number,
): TrackVisibleRange | null {
  const kfs = track?.keyframes;
  if (!Array.isArray(kfs) || kfs.length === 0) return null;
  if (totalFrames !== undefined && (!Number.isInteger(totalFrames) || totalFrames <= 0)) return null;
  const maxFrame = totalFrames !== undefined ? totalFrames - 1 : kfs[kfs.length - 1].frame;

  const spans: VisibleSpan[] = [];
  let inSpan = false;
  let spanStart = 0;
  let lastInRangeKf: KeyframeLike | null = null;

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

/** Binary search for sorted keyframes with `visStart <= frame <= visEnd`, returning `[from, to)`. */
export function visibleKeyframesSlice<T extends { frame: number }>(
  sortedKeyframes: readonly T[],
  visStart: number,
  visEnd: number,
): [number, number] {
  const n = sortedKeyframes.length;
  if (n === 0 || visEnd < visStart) return [0, 0];
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedKeyframes[mid].frame < visStart) lo = mid + 1;
    else hi = mid;
  }
  const from = lo;
  lo = from;
  hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedKeyframes[mid].frame <= visEnd) lo = mid + 1;
    else hi = mid;
  }
  return [from, lo];
}

/** Allocates the smallest positive integer track id not in use. */
export function nextTrackId(existingIds: Iterable<number>): number {
  const used = new Set(existingIds);
  let id = 1;
  while (used.has(id)) id++;
  return id;
}

/** Distinct deterministic HSL color per numeric track id (golden-angle hue separation). */
export function trackColor(id: number, alpha = 1): string {
  const hue = ((((id - 1) * 137.508) % 360) + 360) % 360;
  return `hsl(${hue.toFixed(1)} 78% 48% / ${alpha})`;
}

/**
 * Clamps and normalizes `[x1, y1, x2, y2]` into `[0, width] x [0, height]` with minimum `minSize` px per side.
 * Returns `null` if invalid or smaller than `minSize` after clamping.
 */
export function clampBox(
  box: readonly [number, number, number, number],
  width: number,
  height: number,
  minSize = MIN_BOX_PX,
): Box | null {
  if (!(width >= minSize && height >= minSize) || !Number.isFinite(width) || !Number.isFinite(height)) return null;
  const [rx1, ry1, rx2, ry2] = box;
  if (!Number.isFinite(rx1) || !Number.isFinite(ry1) || !Number.isFinite(rx2) || !Number.isFinite(ry2)) return null;
  let x1 = Math.max(0, Math.min(width, Math.min(rx1, rx2)));
  let y1 = Math.max(0, Math.min(height, Math.min(ry1, ry2)));
  let x2 = Math.max(0, Math.min(width, Math.max(rx1, rx2)));
  let y2 = Math.max(0, Math.min(height, Math.max(ry1, ry2)));
  if (x2 - x1 < minSize || y2 - y1 < minSize) return null;
  x1 = round2(x1);
  y1 = round2(y1);
  x2 = round2(x2);
  y2 = round2(y2);
  if (x2 - x1 < minSize) {
    if (x1 + minSize <= width) x2 = round2(x1 + minSize);
    else x1 = round2(Math.max(0, x2 - minSize));
  }
  if (y2 - y1 < minSize) {
    if (y1 + minSize <= height) y2 = round2(y1 + minSize);
    else y1 = round2(Math.max(0, y2 - minSize));
  }
  if (x2 - x1 < minSize || y2 - y1 < minSize) return null;
  return [x1, y1, x2, y2];
}

/** Shifts `box` by `(dx, dy)` preserving its size while keeping it inside `[0, width] x [0, height]`. */
export function moveBox(box: Box, dx: number, dy: number, width: number, height: number): Box {
  const bw = Math.min(width, Math.max(MIN_BOX_PX, box[2] - box[0]));
  const bh = Math.min(height, Math.max(MIN_BOX_PX, box[3] - box[1]));
  const x1 = round2(Math.max(0, Math.min(width - bw, box[0] + dx)));
  const y1 = round2(Math.max(0, Math.min(height - bh, box[1] + dy)));
  return [x1, y1, round2(Math.min(width, x1 + bw)), round2(Math.min(height, y1 + bh))];
}

/** Resizes `box` by moving a corner handle to `(vx, vy)`, clamped to frame with minimum `minSize` px. */
export function resizeBox(
  box: Box,
  handle: BoxHandle,
  vx: number,
  vy: number,
  width: number,
  height: number,
  minSize = MIN_BOX_PX,
): Box {
  const cx = Math.max(0, Math.min(width, vx));
  const cy = Math.max(0, Math.min(height, vy));
  let [x1, y1, x2, y2] = box;
  if (handle === 'nw' || handle === 'sw') x1 = Math.min(cx, x2 - minSize);
  else x2 = Math.max(cx, x1 + minSize);
  if (handle === 'nw' || handle === 'ne') y1 = Math.min(cy, y2 - minSize);
  else y2 = Math.max(cy, y1 + minSize);
  return [round2(Math.max(0, x1)), round2(Math.max(0, y1)), round2(Math.min(width, x2)), round2(Math.min(height, y2))];
}

/** Exact `object-fit: contain` picture rectangle inside a container (in container CSS pixels). */
export function letterboxRect(
  containerW: number,
  containerH: number,
  videoW: number,
  videoH: number,
): LetterboxRect | null {
  if (!(containerW > 0 && containerH > 0 && videoW > 0 && videoH > 0)) return null;
  const scale = Math.min(containerW / videoW, containerH / videoH);
  const width = videoW * scale;
  const height = videoH * scale;
  return {
    x: (containerW - width) / 2,
    y: (containerH - height) / 2,
    width,
    height,
    scale,
  };
}

/** Hit-tests visible track boxes at video pixel `(vx, vy)`, preferring selected handles then handles then bodies. */
export function hitTrackBox(
  items: readonly { id: number; box: Box; selected: boolean }[],
  vx: number,
  vy: number,
  scale: number,
): BoxHit | null {
  if (items.length === 0 || !(scale > 0)) return null;
  const tol = HANDLE_HIT_PX / scale;
  const checkHandles = (item: { id: number; box: Box }): BoxHit | null => {
    const [x1, y1, x2, y2] = item.box;
    const corners: [BoxHandle, number, number][] = [
      ['nw', x1, y1],
      ['ne', x2, y1],
      ['sw', x1, y2],
      ['se', x2, y2],
    ];
    let best: BoxHandle | null = null;
    let bestD = tol;
    for (const [part, cx, cy] of corners) {
      const d = Math.hypot(vx - cx, vy - cy);
      if (d <= bestD) {
        bestD = d;
        best = part;
      }
    }
    return best ? { id: item.id, part: best } : null;
  };

  // 1. Selected box corner handles first
  const selected = items.find((it) => it.selected);
  if (selected) {
    const h = checkHandles(selected);
    if (h) return h;
  }
  // 2. Other boxes' corner handles
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.selected) continue;
    const h = checkHandles(it);
    if (h) return h;
  }
  // 3. Selected box body
  if (selected) {
    const [x1, y1, x2, y2] = selected.box;
    if (vx >= x1 && vx <= x2 && vy >= y1 && vy <= y2) return { id: selected.id, part: 'body' };
  }
  // 4. Smallest containing box body so nested boxes stay easy to pick
  let bestId: number | null = null;
  let bestArea = Infinity;
  for (const it of items) {
    const [x1, y1, x2, y2] = it.box;
    if (vx >= x1 && vx <= x2 && vy >= y1 && vy <= y2) {
      const area = (x2 - x1) * (y2 - y1);
      if (area < bestArea) {
        bestArea = area;
        bestId = it.id;
      }
    }
  }
  return bestId !== null ? { id: bestId, part: 'body' } : null;
}

function upsertKeyframe(kfs: readonly KeyframeLike[], kf: KeyframeLike): KeyframeLike[] {
  const out = kfs.filter((k) => k.frame !== kf.frame).map((k) => ({ ...k, box: [...k.box] as Box }));
  out.push({ ...kf, box: [...kf.box] as Box });
  out.sort((a, b) => a.frame - b.frame);
  return out;
}

function nearestKeyframeBox(kfs: readonly KeyframeLike[], frame: number): Box | null {
  if (kfs.length === 0) return null;
  let prev: KeyframeLike | null = null;
  for (const kf of kfs) {
    if (kf.frame <= frame) prev = kf;
    else break;
  }
  const src = prev ?? kfs[0];
  return [src.box[0], src.box[1], src.box[2], src.box[3]];
}

/**
 * Adds a visible keyframe at `frame` using the interpolated box/occluded state (or nearest keyframe box if hidden).
 * Returns `null` if `frame` is invalid or already has a keyframe.
 */
export function addKeyframeAt<T extends TrackLike>(track: T, frame: number): T | null {
  if (!Number.isInteger(frame) || frame < 0 || track.keyframes.length === 0) return null;
  if (track.keyframes.some((k) => k.frame === frame)) return null;
  const st = trackStateAt(track, frame);
  const box = st ? ([round2(st.box[0]), round2(st.box[1]), round2(st.box[2]), round2(st.box[3])] as Box) : nearestKeyframeBox(track.keyframes, frame);
  if (!box) return null;
  const kf: KeyframeLike = {
    frame,
    box,
    outside: false,
    occluded: st ? st.occluded : false,
  };
  return { ...track, keyframes: upsertKeyframe(track.keyframes, kf) };
}

/**
 * Removes the keyframe at `frame`. Refuses (returns `null`) if it is the track's only keyframe or does not exist.
 */
export function removeKeyframeAt<T extends TrackLike>(track: T, frame: number): T | null {
  if (track.keyframes.length <= 1) return null;
  const idx = track.keyframes.findIndex((k) => k.frame === frame);
  if (idx < 0) return null;
  const keyframes = track.keyframes.filter((k) => k.frame !== frame);
  return { ...track, keyframes };
}

/**
 * Sets `outside` at `frame` (default `true`). Creates a keyframe at `frame` using the current box if visible.
 * Returns `null` if already hidden with no keyframe at `frame` when setting `outside = true`.
 */
export function setOutsideAt<T extends TrackLike>(track: T, frame: number, outside = true): T | null {
  if (!Number.isInteger(frame) || frame < 0 || track.keyframes.length === 0) return null;
  const existing = track.keyframes.find((k) => k.frame === frame);
  if (existing) {
    if (existing.outside === outside) return null;
    const updated: KeyframeLike = {
      frame,
      box: [...existing.box] as Box,
      outside,
      occluded: outside ? false : existing.occluded,
    };
    return { ...track, keyframes: upsertKeyframe(track.keyframes, updated) };
  }
  const st = trackStateAt(track, frame);
  if (!st && outside) return null;
  const box = st
    ? ([round2(st.box[0]), round2(st.box[1]), round2(st.box[2]), round2(st.box[3])] as Box)
    : nearestKeyframeBox(track.keyframes, frame);
  if (!box) return null;
  const kf: KeyframeLike = { frame, box, outside, occluded: false };
  return { ...track, keyframes: upsertKeyframe(track.keyframes, kf) };
}

/**
 * Toggles `occluded` at `frame`, creating a keyframe with the interpolated box when needed.
 * Returns `null` when the track is hidden (`outside` or before first keyframe) at `frame`.
 */
export function toggleOccludedAt<T extends TrackLike>(track: T, frame: number): T | null {
  if (!Number.isInteger(frame) || frame < 0 || track.keyframes.length === 0) return null;
  const existing = track.keyframes.find((k) => k.frame === frame);
  if (existing) {
    if (existing.outside) return null;
    const updated: KeyframeLike = { ...existing, box: [...existing.box] as Box, occluded: !existing.occluded };
    return { ...track, keyframes: upsertKeyframe(track.keyframes, updated) };
  }
  const st = trackStateAt(track, frame);
  if (!st) return null;
  const kf: KeyframeLike = {
    frame,
    box: [round2(st.box[0]), round2(st.box[1]), round2(st.box[2]), round2(st.box[3])],
    outside: false,
    occluded: !st.occluded,
  };
  return { ...track, keyframes: upsertKeyframe(track.keyframes, kf) };
}

/**
 * Moves or resizes a track's box at `frame`, clamping to `[0, width] x [0, height]` (min 2 px)
 * and creating or updating that frame's keyframe.
 */
export function setTrackBoxAt<T extends TrackLike>(
  track: T,
  frame: number,
  box: readonly [number, number, number, number],
  width: number,
  height: number,
): T | null {
  if (!Number.isInteger(frame) || frame < 0) return null;
  const clamped = clampBox(box, width, height, MIN_BOX_PX);
  if (!clamped) return null;
  const existing = track.keyframes.find((k) => k.frame === frame);
  const st = existing ? null : trackStateAt(track, frame);
  const kf: KeyframeLike = {
    frame,
    box: clamped,
    outside: false,
    occluded: existing ? existing.occluded : (st?.occluded ?? false),
  };
  return { ...track, keyframes: upsertKeyframe(track.keyframes, kf) };
}

function boxesEqual(a: Box, b: Box): boolean {
  return (
    Math.abs(a[0] - b[0]) < 1e-6 &&
    Math.abs(a[1] - b[1]) < 1e-6 &&
    Math.abs(a[2] - b[2]) < 1e-6 &&
    Math.abs(a[3] - b[3]) < 1e-6
  );
}

/**
 * Splits track `trackId` at `frame`: the original track keeps visibility for `< frame`,
 * and a new track (smallest unused positive id) carries visibility from `>= frame` onward.
 * Both halves preserve exact interpolated boxes and `occluded` flags at every frame.
 */
export function splitTrackAt<T extends TrackLike>(
  tracks: readonly T[],
  trackId: number,
  frame: number,
  totalFrames?: number,
): { tracks: T[]; first: T; second: T } | null {
  if (!Number.isInteger(frame) || frame <= 0) return null;
  if (totalFrames !== undefined && frame >= totalFrames) return null;
  const idx = tracks.findIndex((t) => t.id === trackId);
  if (idx < 0) return null;
  const orig = tracks[idx];
  const vis = visibleRange(orig, totalFrames);
  if (!vis || frame <= vis.start || frame > vis.end) return null;

  // Build first half (< frame)
  const firstKfs: KeyframeLike[] = orig.keyframes
    .filter((k) => k.frame < frame)
    .map((k) => ({ ...k, box: [...k.box] as Box }));

  const stateBefore = trackStateAt(orig, frame - 1);
  if (stateBefore) {
    const beforeBox: Box = [
      round2(stateBefore.box[0]),
      round2(stateBefore.box[1]),
      round2(stateBefore.box[2]),
      round2(stateBefore.box[3]),
    ];
    const lastFirst = firstKfs[firstKfs.length - 1];
    // Preserve linear interpolation up to frame - 1 before inserting the outside marker at `frame`.
    if (!lastFirst || (lastFirst.frame < frame - 1 && (!boxesEqual(lastFirst.box, beforeBox) || lastFirst.occluded !== stateBefore.occluded))) {
      firstKfs.push({ frame: frame - 1, box: beforeBox, outside: false, occluded: stateBefore.occluded });
    }
    firstKfs.push({ frame, box: beforeBox, outside: true, occluded: false });
  }

  // Build second half (>= frame)
  const afterKfs = orig.keyframes
    .filter((k) => k.frame >= frame)
    .map((k) => ({ ...k, box: [...k.box] as Box }));

  let secondKfs: KeyframeLike[];
  const stateAt = trackStateAt(orig, frame);
  if (stateAt) {
    const atBox: Box = [
      round2(stateAt.box[0]),
      round2(stateAt.box[1]),
      round2(stateAt.box[2]),
      round2(stateAt.box[3]),
    ];
    if (afterKfs.length > 0 && afterKfs[0].frame === frame) {
      secondKfs = afterKfs;
    } else {
      secondKfs = [{ frame, box: atBox, outside: false, occluded: stateAt.occluded }, ...afterKfs];
    }
  } else {
    // Splitting inside an outside gap: strip leading outside keyframes on second half.
    const firstVisIdx = afterKfs.findIndex((k) => !k.outside);
    if (firstVisIdx < 0) return null;
    secondKfs = afterKfs.slice(firstVisIdx);
  }

  if (firstKfs.length === 0 || secondKfs.length === 0) return null;

  // Partition any track actions cleanly across the split boundary.
  let firstActions = orig.actions;
  let secondActions = orig.actions;
  if (Array.isArray(orig.actions)) {
    const fa: TrackActionLike[] = [];
    const sa: TrackActionLike[] = [];
    for (const a of orig.actions) {
      if (a.end < frame) fa.push({ ...a });
      else if (a.start >= frame) sa.push({ ...a });
      else {
        fa.push({ ...a, end: frame - 1 });
        sa.push({ ...a, start: frame });
      }
    }
    firstActions = fa;
    secondActions = sa;
  }

  const newId = nextTrackId(tracks.map((t) => t.id));
  const first: T = { ...orig, keyframes: firstKfs, ...(orig.actions !== undefined ? { actions: firstActions } : {}) };
  const second: T = {
    ...orig,
    id: newId,
    keyframes: secondKfs,
    ...(orig.actions !== undefined ? { actions: secondActions } : {}),
  };

  const nextTracks = [...tracks.slice(0, idx), first, second, ...tracks.slice(idx + 1)];
  return { tracks: nextTracks, first, second };
}

/** Returns true if any visible span of track A overlaps any visible span of track B. */
export function trackSpansOverlap(
  a: { keyframes: readonly KeyframeLike[] },
  b: { keyframes: readonly KeyframeLike[] },
  totalFrames?: number,
): boolean {
  const maxKf = Math.max(
    a.keyframes.length > 0 ? a.keyframes[a.keyframes.length - 1].frame : -1,
    b.keyframes.length > 0 ? b.keyframes[b.keyframes.length - 1].frame : -1,
  );
  const horizon = totalFrames ?? (maxKf >= 0 ? maxKf + 1 : 0);
  const va = visibleRange(a, horizon);
  const vb = visibleRange(b, horizon);
  if (!va || !vb) return false;
  for (const sa of va.spans) {
    for (const sb of vb.spans) {
      if (sa.start <= sb.end && sb.start <= sa.end) return true;
    }
  }
  return false;
}

export type MergeTracksError = 'TRACK_MERGE_OVERLAP' | 'TRACK_NOT_FOUND' | 'TRACK_SAME';

/**
 * Merges `sourceId` (B) into `targetId` (A), removing B and keeping A's id and label.
 * Refuses with `TRACK_MERGE_OVERLAP` when their visible ranges overlap.
 */
export function mergeTracks<T extends TrackLike>(
  tracks: readonly T[],
  targetId: number,
  sourceId: number,
  totalFrames?: number,
): { ok: true; tracks: T[]; merged: T } | { ok: false; error: MergeTracksError } {
  if (targetId === sourceId) return { ok: false, error: 'TRACK_SAME' };
  const target = tracks.find((t) => t.id === targetId);
  const source = tracks.find((t) => t.id === sourceId);
  if (!target || !source) return { ok: false, error: 'TRACK_NOT_FOUND' };
  if (trackSpansOverlap(target, source, totalFrames)) {
    return { ok: false, error: 'TRACK_MERGE_OVERLAP' };
  }

  // Combine keyframes while preserving the exact union of visible spans:
  // drop any `outside` keyframe that lands inside the other track's visible span; visible keyframe wins ties.
  const byFrame = new Map<number, KeyframeLike>();
  const addFrom = (src: T, other: T) => {
    for (const kf of src.keyframes) {
      if (kf.outside && trackStateAt(other, kf.frame) !== null) continue;
      const cur = byFrame.get(kf.frame);
      if (!cur || (cur.outside && !kf.outside)) {
        byFrame.set(kf.frame, { ...kf, box: [...kf.box] as Box });
      }
    }
  };
  addFrom(target, source);
  addFrom(source, target);

  const mergedKfs = [...byFrame.values()].sort((a, b) => a.frame - b.frame);
  if (mergedKfs.length === 0) return { ok: false, error: 'TRACK_NOT_FOUND' };

  let mergedActions = target.actions;
  if (Array.isArray(target.actions) || Array.isArray(source.actions)) {
    const usedIds = new Set<string>();
    const list: TrackActionLike[] = [];
    let seq = 1;
    for (const a of [...(target.actions ?? []), ...(source.actions ?? [])]) {
      let aid = a.id;
      while (usedIds.has(aid)) aid = `a${seq++}`;
      usedIds.add(aid);
      list.push({ ...a, id: aid });
    }
    mergedActions = list;
  }

  const merged: T = {
    ...target,
    keyframes: mergedKfs,
    ...(target.actions !== undefined ? { actions: mergedActions } : {}),
  };
  const nextTracks = tracks.filter((t) => t.id !== sourceId).map((t) => (t.id === targetId ? merged : t));
  return { ok: true, tracks: nextTracks, merged };
}

export type ChangeTrackIdError = 'TRACK_DUPLICATE_ID' | 'TRACK_INVALID_ID' | 'TRACK_NOT_FOUND';

/** Changes a track's numeric id, refusing invalid or duplicate ids. */
export function changeTrackId<T extends TrackLike>(
  tracks: readonly T[],
  oldId: number,
  newId: number,
): { ok: true; tracks: T[] } | { ok: false; error: ChangeTrackIdError } {
  if (!Number.isInteger(newId) || newId < 1 || newId > Number.MAX_SAFE_INTEGER) {
    return { ok: false, error: 'TRACK_INVALID_ID' };
  }
  if (!tracks.some((t) => t.id === oldId)) return { ok: false, error: 'TRACK_NOT_FOUND' };
  if (oldId === newId) return { ok: true, tracks: [...tracks] };
  if (tracks.some((t) => t.id === newId)) return { ok: false, error: 'TRACK_DUPLICATE_ID' };
  return {
    ok: true,
    tracks: tracks.map((t) => (t.id === oldId ? { ...t, id: newId } : t)),
  };
}

/** Updates a track's label (trimmed, 1..256 chars). Returns `null` if invalid or unchanged. */
export function changeTrackLabel<T extends TrackLike>(
  tracks: readonly T[],
  trackId: number,
  label: string,
): T[] | null {
  const clean = label.trim();
  if (!clean || clean.length > 256) return null;
  const target = tracks.find((t) => t.id === trackId);
  if (!target || target.label === clean) return null;
  return tracks.map((t) => (t.id === trackId ? { ...t, label: clean } : t));
}

/** Largest keyframe frame strictly less than `frame`, or `null` if none. */
export function prevKeyframeFrame(track: { keyframes: readonly { frame: number }[] }, frame: number): number | null {
  const kfs = track.keyframes;
  let best: number | null = null;
  for (const kf of kfs) {
    if (kf.frame < frame) best = kf.frame;
    else break;
  }
  return best;
}

/** Smallest keyframe frame strictly greater than `frame`, or `null` if none. */
export function nextKeyframeFrame(track: { keyframes: readonly { frame: number }[] }, frame: number): number | null {
  for (const kf of track.keyframes) {
    if (kf.frame > frame) return kf.frame;
  }
  return null;
}

// ---------- Spatiotemporal: AVA sample frames & per-track actions ----------

/**
 * Largest frame index `i` such that `pts[i] <= sec` (with 1 ns float tolerance), or -1 if none.
 * Exact TS twin of `electron/video-export.js` `frameAtOrBefore`.
 */
export function frameAtOrBefore(pts: ArrayLike<number>, sec: number): number {
  const n = pts.length;
  if (n === 0 || !Number.isFinite(sec) || pts[0] > sec + 1e-9) return -1;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pts[mid] <= sec + 1e-9) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Frame indices sampled at absolute timestamps `t = k * stepSec` from `ceil(pts[0] / stepSec)`
 * to `floor(pts[last] / stepSec)` (`k >= 0`) using `frameAtOrBefore(pts, t)`.
 * With `stepSec = 1`, matches the exact frames sampled by AVA export in `electron/video-export.js`.
 */
export function sampleFrames(pts: ArrayLike<number>, stepSec = 1): number[] {
  const n = pts.length;
  if (n === 0 || !Number.isFinite(stepSec) || stepSec <= 0) return [];
  const firstK = Math.max(0, Math.ceil(pts[0] / stepSec - 1e-9));
  const lastK = Math.floor(pts[n - 1] / stepSec + 1e-9);
  if (lastK < firstK) return [];
  const out: number[] = [];
  for (let k = firstK; k <= lastK; k++) {
    const f = frameAtOrBefore(pts, k * stepSec);
    if (f >= 0 && (out.length === 0 || out[out.length - 1] !== f)) out.push(f);
  }
  return out;
}

/**
 * Returns the next (`dir > 0`) or previous (`dir < 0`) sample frame strictly after/before `frame`,
 * clamped to `[0, pts.length - 1]`.
 */
export function nextSampleFrame(
  pts: ArrayLike<number>,
  frame: number,
  dir: number,
  stepSec = 1,
): number {
  const n = pts.length;
  if (n === 0) return 0;
  const cur = clampFrame(frame, n);
  if (!Number.isFinite(dir) || dir === 0) return cur;
  const samples = sampleFrames(pts, stepSec);
  if (dir > 0) {
    let lo = 0;
    let hi = samples.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (samples[mid] <= cur) lo = mid + 1;
      else hi = mid;
    }
    return lo < samples.length ? samples[lo] : n - 1;
  }
  let lo = 0;
  let hi = samples.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid] < cur) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? samples[lo - 1] : 0;
}

/** Returns deduplicated action labels covering 0-based `frame` on `track`. */
export function trackActionsAt(
  track: { actions?: readonly TrackActionLike[] } | null | undefined,
  frame: number,
): string[] {
  const acts = track?.actions;
  if (!Array.isArray(acts) || acts.length === 0 || !Number.isFinite(frame)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const a of acts) {
    if (a.start <= frame && frame <= a.end && !seen.has(a.label)) {
      seen.add(a.label);
      out.push(a.label);
    }
  }
  return out;
}

function sortTrackActions<A extends TrackActionLike>(actions: A[]): A[] {
  return actions.sort(
    (a, b) => a.start - b.start || a.end - b.end || a.label.localeCompare(b.label) || a.id.localeCompare(b.id),
  );
}

/**
 * Toggles action `label` on `track` at 0-based `frame`:
 * - `on = true`: no-op if a same-label action already covers `frame`; else extends a same-label action ending in
 *   `[frame - stepFrames, frame - 1]` or starting in `[frame + 1, frame + stepFrames]` (joining both into one
 *   when both exist); else adds `[frame, frame]` with a new id (`a1`, `a2`, ...).
 * - `on = false`: removes exactly `frame` from any covering same-label action (trims an end, splits into two with
 *   a new id, or drops it if empty).
 * Resulting actions keep `start <= end`, sorted, and inside `0..totalFrames - 1` when `totalFrames` is given.
 */
export function setTrackActionAt<T extends TrackLike>(
  track: T,
  label: string,
  frame: number,
  on: boolean,
  stepFrames: number,
  totalFrames?: number,
): T {
  const clean = label.trim();
  if (!clean || clean.length > 256 || !Number.isInteger(frame) || frame < 0) return track;
  if (totalFrames !== undefined && (!Number.isInteger(totalFrames) || totalFrames <= 0 || frame >= totalFrames)) {
    return track;
  }
  const rawActions = (track.actions ?? []) as TrackActionLike[];
  const step = Number.isFinite(stepFrames) ? Math.max(0, Math.round(stepFrames)) : 0;

  if (on) {
    if (rawActions.some((a) => a.label === clean && a.start <= frame && frame <= a.end)) {
      return track;
    }
    let leftIdx = -1;
    let rightIdx = -1;
    for (let i = 0; i < rawActions.length; i++) {
      const a = rawActions[i];
      if (a.label !== clean) continue;
      if (a.end >= frame - step && a.end <= frame - 1) {
        if (leftIdx < 0 || a.end > rawActions[leftIdx].end) leftIdx = i;
      }
      if (a.start >= frame + 1 && a.start <= frame + step) {
        if (rightIdx < 0 || a.start < rawActions[rightIdx].start) rightIdx = i;
      }
    }

    const next: TrackActionLike[] = [];
    if (leftIdx >= 0 && rightIdx >= 0 && leftIdx !== rightIdx) {
      const left = rawActions[leftIdx];
      const right = rawActions[rightIdx];
      for (let i = 0; i < rawActions.length; i++) {
        if (i === leftIdx) {
          next.push({ ...left, start: Math.min(left.start, right.start), end: Math.max(left.end, right.end) });
        } else if (i !== rightIdx) {
          next.push({ ...rawActions[i] });
        }
      }
    } else if (leftIdx >= 0) {
      for (let i = 0; i < rawActions.length; i++) {
        next.push(i === leftIdx ? { ...rawActions[i], end: frame } : { ...rawActions[i] });
      }
    } else if (rightIdx >= 0) {
      for (let i = 0; i < rawActions.length; i++) {
        next.push(i === rightIdx ? { ...rawActions[i], start: frame } : { ...rawActions[i] });
      }
    } else {
      for (const a of rawActions) next.push({ ...a });
      const id = nextVideoId('a', rawActions.map((a) => a.id));
      next.push({ id, label: clean, start: frame, end: frame });
    }

    const bounded =
      totalFrames !== undefined
        ? next
            .map((a) => ({ ...a, start: Math.max(0, a.start), end: Math.min(totalFrames - 1, a.end) }))
            .filter((a) => a.start <= a.end)
        : next;
    return { ...track, actions: sortTrackActions(bounded) };
  }

  if (!rawActions.some((a) => a.label === clean && a.start <= frame && frame <= a.end)) {
    return track;
  }
  const usedIds = new Set(rawActions.map((a) => a.id));
  const next: TrackActionLike[] = [];
  for (const a of rawActions) {
    if (a.label !== clean || frame < a.start || frame > a.end) {
      next.push({ ...a });
      continue;
    }
    if (a.start === frame && a.end === frame) {
      continue;
    }
    if (a.start === frame) {
      next.push({ ...a, start: frame + 1 });
    } else if (a.end === frame) {
      next.push({ ...a, end: frame - 1 });
    } else {
      next.push({ ...a, end: frame - 1 });
      const newId = nextVideoId('a', usedIds);
      usedIds.add(newId);
      next.push({ ...a, id: newId, start: frame + 1 });
    }
  }
  return { ...track, actions: sortTrackActions(next) };
}
