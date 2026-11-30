// Pure helpers of the audio timeline (no DOM; tests: timeline.test.ts): time <-> pixels, zoom, rows, hit testing and
// the waveform columns drawn from the main process's peaks.
export type AudioLane = 'speech' | 'event';

/** A time region; speech: label = speaker, text = transcript; event: label = sound class. */
export interface AudioRegion {
  id: string;
  lane: AudioLane;
  start: number;
  end: number;
  label: string;
  text: string;
  emotion: string;
  tags: string[];
  source: 'manual' | 'auto';
  review: 'accepted' | 'pending';
  score?: number;
}

/** Per bucket of 1/rate seconds, the lowest and highest 16-bit sample of the mono mix. */
export interface AudioPeaks {
  rate: number;
  min: Int16Array;
  max: Int16Array;
}

/** Seconds at the left edge and pixels per second. */
export type View = { start: number; pxPerSec: number };
/** One timeline row per label: speakers first, then sound events (overlapping regions sit on separate rows). */
export type Row = { lane: AudioLane; label: string };
export type Hit = { id: string; part: 'start' | 'end' | 'body' };

export const MAX_PX_PER_SEC = 4000; // 0.25 ms per pixel
const EDGE_PX = 5; // grab distance of a region's edge

/** 1:02.345 (minutes may pass 59). */
export function fmtTime(sec: number) {
  const total = Math.max(0, Math.round(sec * 1000));
  const s = ((total % 60_000) / 1000).toFixed(3).padStart(6, '0');
  return `${Math.floor(total / 60_000)}:${s}`;
}

/** The whole file across the width. */
export const fitView = (duration: number, width: number): View => ({ start: 0, pxPerSec: Math.min(MAX_PX_PER_SEC, width / Math.max(duration, 0.001)) });

/** Keeps the view inside the file and the zoom between "whole file" and MAX_PX_PER_SEC. */
export function clampView(view: View, duration: number, width: number, max = MAX_PX_PER_SEC): View {
  const pxPerSec = Math.min(max, Math.max(fitView(duration, width).pxPerSec, view.pxPerSec));
  const start = Math.min(Math.max(0, duration - width / pxPerSec), Math.max(0, view.start));
  return { start, pxPerSec };
}

/** Zooms by `factor`, keeping the time under pixel `anchorX` in place. */
export function zoomAround(view: View, factor: number, anchorX: number, duration: number, width: number, max = MAX_PX_PER_SEC): View {
  const anchor = view.start + anchorX / view.pxPerSec;
  const pxPerSec = Math.min(max, Math.max(fitView(duration, width).pxPerSec, view.pxPerSec * factor));
  return clampView({ start: anchor - anchorX / pxPerSec, pxPerSec }, duration, width, max);
}

/** Rows for the labels used in the file and the active label, in palette order (unknown labels last, by name). */
export function rowsFor(regions: AudioRegion[], active: Row | null, palette: Record<AudioLane, string[]>): Row[] {
  const used = { speech: new Set<string>(), event: new Set<string>() };
  for (const r of regions) used[r.lane].add(r.label);
  if (active) used[active.lane].add(active.label);
  const rank = (lane: AudioLane, label: string) => {
    const i = palette[lane].indexOf(label);
    return i < 0 ? Infinity : i;
  };
  const sorted = (lane: AudioLane) =>
    [...used[lane]].sort((a, b) => rank(lane, a) - rank(lane, b) || a.localeCompare(b)).map((label) => ({ lane, label }));
  return [...sorted('speech'), ...sorted('event')];
}

/**
 * The region under (x, row): its edge within EDGE_PX, or its body. Among overlapping regions of the row the shortest
 * wins (it is drawn on top), so a short region inside a long one can still be grabbed.
 */
export function hitRegion(regions: AudioRegion[], row: Row | undefined, x: number, view: View): Hit | null {
  if (!row) return null;
  const toX = (t: number) => (t - view.start) * view.pxPerSec;
  let best: AudioRegion | null = null;
  for (const r of regions) {
    if (r.lane !== row.lane || r.label !== row.label) continue;
    if (x < toX(r.start) - EDGE_PX || x > toX(r.end) + EDGE_PX) continue;
    if (!best || r.end - r.start < best.end - best.start) best = r;
  }
  if (!best) return null;
  const [x0, x1] = [toX(best.start), toX(best.end)];
  // A region narrower than two grab zones: the nearer edge, so it can still be widened.
  const part = Math.abs(x - x0) <= EDGE_PX && Math.abs(x - x0) <= Math.abs(x - x1) ? 'start' : Math.abs(x - x1) <= EDGE_PX ? 'end' : 'body';
  return { id: best.id, part };
}

/**
 * For each pixel column of the view, the lowest and highest peak of the buckets it covers. `count`: columns that have
 * sound (the view can run past the end of the file).
 */
export function waveColumns(peaks: AudioPeaks, view: View, width: number) {
  const lo = new Int16Array(width);
  const hi = new Int16Array(width);
  const n = peaks.min.length;
  let count = 0;
  for (let x = 0; x < width; x++) {
    const t0 = view.start + x / view.pxPerSec;
    const b0 = Math.floor(t0 * peaks.rate);
    if (b0 >= n) break;
    const b1 = Math.min(n, Math.max(b0 + 1, Math.floor((t0 + 1 / view.pxPerSec) * peaks.rate)));
    let a = 32767, b = -32768;
    for (let i = Math.max(0, b0); i < b1; i++) {
      if (peaks.min[i] < a) a = peaks.min[i];
      if (peaks.max[i] > b) b = peaks.max[i];
    }
    lo[x] = a;
    hi[x] = b;
    count = x + 1;
  }
  return { lo, hi, count };
}

/** Ruler step in seconds: the smallest that leaves at least `minPx` between labels. */
export function tickStep(pxPerSec: number, minPx = 80) {
  const steps = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
  return steps.find((s) => s * pxPerSec >= minPx) ?? 7200;
}

/** Splits a region at time t into two (the second gets `newId`), or null when t is not inside it. */
export function splitRegion(r: AudioRegion, t: number, newId: string): [AudioRegion, AudioRegion] | null {
  const at = Math.round(t * 1000) / 1000;
  if (!(at > r.start && at < r.end)) return null;
  return [{ ...r, end: at }, { ...r, id: newId, start: at, text: '' }];
}

/** Sound segments (from silence detection) that do not overlap a speech region already in the file. */
export function freeSegments(segments: { start: number; end: number }[], regions: AudioRegion[]) {
  const speech = regions.filter((r) => r.lane === 'speech');
  return segments.filter((s) => !speech.some((r) => r.start < s.end && s.start < r.end));
}
