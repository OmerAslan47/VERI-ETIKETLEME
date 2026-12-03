// Pure helpers and types for the time-series timeline (no DOM; tests: ts-timeline.test.ts).
// Handles irregular time axes (epoch_ms, relative seconds, row index), calendar tick formatting with timezone
// offsets, view clamping/zooming, label rows, point+segment hit testing (shortest wins), and segment splitting.

export type TsRegionKind = 'segment' | 'point';
export type TsTimeMode = 'epoch_ms' | 'seconds' | 'index';
export type TsSourceFormat = 'wide' | 'trainset' | 'jsonl';
export type TsTool = 'segment' | 'point' | 'select';
export type TsYScaleMode = 'window' | 'file' | 'locked';
export type TsTimeDisplay = 'file' | 'utc' | 'relative';
export type TsTask = 'segment' | 'point' | 'anomaly' | 'classification';

export interface TsTimeAxis {
  column: string;
  mode: TsTimeMode;
  timezone: string;
  start: number;
  end: number;
  samples: number;
}

export interface TsChannelMeta {
  name: string;
  min: number;
  max: number;
  finiteCount: number;
  defaultVisible: boolean;
}

export interface TsWarnings {
  outOfOrder: number;
  naiveIsoUtc: number;
  badLines: number;
  hiddenChannels: number;
}

export interface TsRegion {
  id: string;
  kind: TsRegionKind;
  start: number;
  end: number;
  label: string;
  channels: string[];
  note: string;
  source: 'manual' | 'auto';
  review: 'accepted' | 'pending';
  score?: number;
}

export interface TsBucketSeries {
  min: Float32Array;
  max: Float32Array;
  first: Float32Array;
  last: Float32Array;
  count: Uint32Array;
  hasNaN: Uint8Array;
}

export type TsWindowData =
  | {
      mode: 'raw';
      start: number;
      end: number;
      widthPx: number;
      times: Float64Array;
      series: Record<string, Float32Array>;
      ranges: Record<string, [number, number]>;
    }
  | {
      mode: 'buckets';
      start: number;
      end: number;
      widthPx: number;
      buckets: Record<string, TsBucketSeries>;
      ranges: Record<string, [number, number]>;
    };

/** Viewport in time-axis units: `start` is the value at x=0, `pxPerUnit` is pixels per time unit. */
export interface TsView {
  start: number;
  pxPerUnit: number;
}

export interface TsHit {
  id: string;
  part: 'start' | 'end' | 'body' | 'point';
}

export const EDGE_PX = 5;
export const MAX_TRACK_PX = 30_000_000;

/** Minimum span so zero-length (1-sample) files remain drawable without division by zero. */
export const effectiveSpan = (rangeStart: number, rangeEnd: number, mode: TsTimeMode) => {
  const raw = rangeEnd - rangeStart;
  if (raw > 0) return raw;
  return mode === 'epoch_ms' ? 1000 : 1;
};

/** Maximum zoom in px per time unit, capped by MAX_TRACK_PX. */
export function maxPxPerUnitFor(rangeStart: number, rangeEnd: number, mode: TsTimeMode): number {
  const span = effectiveSpan(rangeStart, rangeEnd, mode);
  const byTrack = MAX_TRACK_PX / span;
  const byMode = mode === 'epoch_ms' ? 20 : mode === 'index' ? 200 : 4000;
  return Math.max(1e-9, Math.min(byMode, byTrack));
}

/** Fits the whole file across `width` pixels. */
export function fitTsView(rangeStart: number, rangeEnd: number, width: number, mode: TsTimeMode = 'seconds'): TsView {
  const span = effectiveSpan(rangeStart, rangeEnd, mode);
  const w = Math.max(1, width);
  const maxPx = maxPxPerUnitFor(rangeStart, rangeEnd, mode);
  return { start: rangeStart, pxPerUnit: Math.min(maxPx, w / span) };
}

/** Clamps view inside [rangeStart, rangeEnd] and zoom between fit and maxPx. */
export function clampTsView(
  view: TsView,
  rangeStart: number,
  rangeEnd: number,
  width: number,
  mode: TsTimeMode = 'seconds',
  maxPx = maxPxPerUnitFor(rangeStart, rangeEnd, mode),
): TsView {
  const span = effectiveSpan(rangeStart, rangeEnd, mode);
  const w = Math.max(1, width);
  const minPx = Math.min(maxPx, w / span);
  const pxPerUnit = Math.min(maxPx, Math.max(minPx, view.pxPerUnit));
  const visSpan = w / pxPerUnit;
  const maxStart = Math.max(rangeStart, rangeStart + span - visSpan);
  const start = Math.min(maxStart, Math.max(rangeStart, view.start));
  return { start, pxPerUnit };
}

/** Zooms around pixel `anchorX`, keeping the time value under the cursor fixed. */
export function zoomTsAround(
  view: TsView,
  factor: number,
  anchorX: number,
  rangeStart: number,
  rangeEnd: number,
  width: number,
  mode: TsTimeMode = 'seconds',
  maxPx = maxPxPerUnitFor(rangeStart, rangeEnd, mode),
): TsView {
  const span = effectiveSpan(rangeStart, rangeEnd, mode);
  const w = Math.max(1, width);
  const minPx = Math.min(maxPx, w / span);
  const anchorTime = view.start + anchorX / view.pxPerUnit;
  const pxPerUnit = Math.min(maxPx, Math.max(minPx, view.pxPerUnit * factor));
  return clampTsView({ start: anchorTime - anchorX / pxPerUnit, pxPerUnit }, rangeStart, rangeEnd, w, mode, maxPx);
}

/** Deterministic HSL color per label name (matches 2D/audio/NER editors). */
export function tsLabelColor(label: string, alpha = 1): string {
  let hue = 0;
  for (const ch of label) hue = (hue * 31 + ch.codePointAt(0)!) % 360;
  return `hsl(${hue} 75% 50% / ${alpha})`;
}

/** Parses an ISO timezone offset string ('Z', '+03:00', '-05:30') to minutes east of UTC. */
export function parseTzOffsetMin(tz: string): number {
  if (!tz || tz === 'Z' || tz === 'z') return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(tz.trim());
  if (!m) return 0;
  const sign = m[1] === '-' ? -1 : 1;
  return sign * (Number(m[2]) * 60 + Number(m[3]));
}

/** Nice ruler tick step in time-axis units leaving at least `minPx` between labels. */
export function tsTickStep(pxPerUnit: number, mode: TsTimeMode, minPx = 90): number {
  if (!(pxPerUnit > 0)) return 1;
  const raw = minPx / pxPerUnit;
  if (mode === 'epoch_ms') {
    const steps = [
      1, 2, 5, 10, 20, 50, 100, 200, 500,
      1000, 2000, 5000, 10_000, 15_000, 30_000,
      60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000,
      3_600_000, 7_200_000, 10_800_000, 21_600_000, 43_200_000,
      86_400_000, 172_800_000, 604_800_000, 2_592_000_000, 31_536_000_000,
    ];
    return steps.find((s) => s >= raw) ?? steps[steps.length - 1];
  }
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const mult of [1, 2, 5, 10]) {
    const s = mult * pow;
    if (mode === 'index' && s < 1) continue;
    if (s >= raw) return s;
  }
  return 10 * pow;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const pad3 = (n: number) => String(n).padStart(3, '0');

/**
 * Formats a time value for ruler ticks or inspector display.
 * - epoch_ms with display 'file' or 'utc': calendar YYYY-MM-DD HH:mm:ss(.SSS) shifted by tzOffsetMin (0 for UTC).
 * - epoch_ms with display 'relative': seconds relative to rangeStart (+1.250s).
 * - seconds: compact seconds.
 * - index: integer row index.
 */
export function fmtTsTime(
  value: number,
  mode: TsTimeMode,
  display: TsTimeDisplay,
  rangeStart: number,
  tzOffsetMin = 0,
  step = 1,
): string {
  if (!Number.isFinite(value)) return '';
  if (mode === 'index') return String(Math.round(value));
  if (mode === 'seconds') {
    if (display === 'relative') {
      const rel = value - rangeStart;
      return `${rel >= 0 ? '+' : ''}${Number(rel.toFixed(4))}s`;
    }
    if (step >= 1) return `${Number(value.toFixed(3))}s`;
    return `${Number(value.toFixed(4))}s`;
  }
  // epoch_ms
  if (display === 'relative') {
    const relSec = (value - rangeStart) / 1000;
    return `${relSec >= 0 ? '+' : ''}${Number(relSec.toFixed(3))}s`;
  }
  const offset = display === 'utc' ? 0 : tzOffsetMin;
  const d = new Date(value + offset * 60_000);
  const Y = d.getUTCFullYear();
  const M = pad2(d.getUTCMonth() + 1);
  const D = pad2(d.getUTCDate());
  const h = pad2(d.getUTCHours());
  const m = pad2(d.getUTCMinutes());
  const s = pad2(d.getUTCSeconds());
  const ms = pad3(d.getUTCMilliseconds());
  if (step >= 86_400_000) return `${Y}-${M}-${D}`;
  if (step >= 60_000) return `${M}-${D} ${h}:${m}`;
  if (step >= 1000) return `${h}:${m}:${s}`;
  return `${h}:${m}:${s}.${ms}`;
}

/** Full ISO-like display string for inspector / tooltips. */
export function fmtTsFull(value: number, mode: TsTimeMode, display: TsTimeDisplay, rangeStart: number, tz = 'Z'): string {
  if (!Number.isFinite(value)) return '';
  if (mode === 'index') return String(Math.round(value));
  if (mode === 'seconds') return display === 'relative' ? `${Number((value - rangeStart).toFixed(4))}s` : String(Number(value.toFixed(4)));
  if (display === 'relative') return `${Number(((value - rangeStart) / 1000).toFixed(3))}s`;
  const offsetMin = display === 'utc' ? 0 : parseTzOffsetMin(tz);
  const suffix = display === 'utc' || offsetMin === 0 ? 'Z' : tz;
  const d = new Date(value + offsetMin * 60_000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}.${pad3(d.getUTCMilliseconds())} ${suffix}`;
}

/** Label rows in palette order (active label always included; unknown labels sorted alphabetically at end). */
export function tsRowsFor(regions: readonly TsRegion[], activeLabel: string | null, palette: readonly string[]): string[] {
  const used = new Set<string>();
  for (const r of regions) used.add(r.label);
  if (activeLabel) used.add(activeLabel);
  const rank = (lbl: string) => {
    const i = palette.indexOf(lbl);
    return i < 0 ? Infinity : i;
  };
  return [...used].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/**
 * Hit-tests regions on a given label row at pixel `x`.
 * - Point events (`kind === 'point'`) match within `edgePx` (default 5 px) and have span 0, so they win over segments.
 * - Among overlapping segments, the shortest span wins (matches audio timeline behavior).
 */
export function hitTsRegion(
  regions: readonly TsRegion[],
  rowLabel: string | undefined,
  x: number,
  view: TsView,
  edgePx = EDGE_PX,
): TsHit | null {
  if (!rowLabel) return null;
  const toX = (t: number) => (t - view.start) * view.pxPerUnit;
  let best: TsRegion | null = null;
  let bestSpan = Infinity;

  for (const r of regions) {
    if (r.label !== rowLabel) continue;
    if (r.kind === 'point') {
      const px = toX(r.start);
      if (Math.abs(x - px) > edgePx) continue;
      if (!best || 0 < bestSpan) {
        best = r;
        bestSpan = 0;
      }
      continue;
    }
    const x0 = toX(r.start);
    const x1 = toX(r.end);
    if (x < x0 - edgePx || x > x1 + edgePx) continue;
    const span = r.end - r.start;
    if (!best || span < bestSpan) {
      best = r;
      bestSpan = span;
    }
  }

  if (!best) return null;
  if (best.kind === 'point') return { id: best.id, part: 'point' };
  const x0 = toX(best.start);
  const x1 = toX(best.end);
  const d0 = Math.abs(x - x0);
  const d1 = Math.abs(x - x1);
  const part = d0 <= edgePx && d0 <= d1 ? 'start' : d1 <= edgePx ? 'end' : 'body';
  return { id: best.id, part };
}

/** Splits a segment region at `at` into two segments (second receives `newId`). Returns null for points or out-of-bounds `at`. */
export function splitTsRegion(r: TsRegion, at: number, newId: string): [TsRegion, TsRegion] | null {
  if (r.kind !== 'segment') return null;
  if (!(at > r.start && at < r.end)) return null;
  return [
    { ...r, end: at },
    { ...r, id: newId, start: at, note: '' },
  ];
}

/** Allocates a unique region id `r<n>` skipping existing and reserved (kept) ids. */
export function nextTsRegionId(existing: readonly { id: string }[], reserved: Iterable<string> = []): string {
  const used = new Set(reserved);
  for (const r of existing) used.add(r.id);
  let n = 1;
  while (used.has(`r${n}`)) n++;
  return `r${n}`;
}

/** Compact Y-axis number formatting for channel strips. */
export function fmtYValue(v: number): string {
  if (!Number.isFinite(v)) return '';
  const abs = Math.abs(v);
  if (abs === 0) return '0';
  if (abs >= 1e5 || abs < 1e-3) return v.toExponential(2);
  if (abs >= 100) return v.toFixed(1);
  if (abs >= 1) return v.toFixed(2);
  return v.toFixed(3);
}

/**
 * Rounds a time to the axis grid (`steps` per unit: 1 for ms / sample index, 1e6 for seconds) without leaving
 * [lo, hi]. File bounds can carry sub-ms (ISO) or >6-decimal fractions, and the main process drops a point outside
 * them; when the range holds no grid point the value is only clamped.
 */
export function snapToGrid(v: number, lo: number, hi: number, steps: number): number {
  let r = Math.round(v * steps) / steps;
  if (r < lo) r = Math.ceil(lo * steps) / steps;
  if (r > hi) r = Math.floor(hi * steps) / steps;
  return r >= lo && r <= hi ? r : Math.min(hi, Math.max(lo, v));
}
