// State of the time-series & sensor editor (slot `time-series`). Lives outside components so switching tabs or
// modules preserves the open folder, indexed file, undo history, hook connection, and pending autosave.
import {
  bridge,
  type TsChannelMeta,
  type TsExportResult,
  type TsFolder,
  type TsHookInfo,
  type TsRegion,
  type TsSourceFormat,
  type TsTimeAxis,
  type TsWarnings,
  type TsWindowData,
} from '../../bridge.ts';
import type { Key } from '../../i18n/index.ts';
import { registerCloseGuard } from '../../close-guard.ts';
import {
  nextTsRegionId,
  splitTsRegion,
  type TsTimeDisplay,
  type TsTool,
  type TsYScaleMode,
  snapToGrid,
} from './ts-timeline.ts';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error';
export type TsVocab = TsFolder['vocab'];
type Snapshot = { seriesLabel: string | null; regions: TsRegion[] };

export type TsState = {
  folder: TsFolder | null;
  index: number;
  format: TsSourceFormat | null;
  columns: string[];
  timeColumnOverride: string | undefined;
  timeAxis: TsTimeAxis | null;
  channels: TsChannelMeta[];
  visibleChannels: string[];
  warnings: TsWarnings | null;
  overview: TsWindowData | null;
  windowData: TsWindowData | null;
  stamp: number | null;
  seriesLabel: string | null;
  regions: TsRegion[];
  kept: number;
  reserved: string[];
  readOnly: Key | null;
  selectedId: string | null;
  tool: TsTool;
  yScaleMode: TsYScaleMode;
  lockedYRanges: Record<string, [number, number]>;
  timeDisplay: TsTimeDisplay;
  cursorTime: number | null;
  save: SaveState;
  error: Key | null;
  errorDetail: string;
  loading: boolean;
  progress: { kind: 'open' | 'export'; done: number; total: number } | null;
  undo: Snapshot[];
  redo: Snapshot[];
  vocab: TsVocab;
  activeLabel: string | null;
  hook: TsHookInfo | null;
  work: 'connect' | 'predict' | 'export' | null;
  notice: { key: Key; values: Record<string, number | string> } | null;
  exported: TsExportResult | null;
};

const ERRORS = [
  'TS_BAD_REQUEST',
  'TS_FOLDER_UNREADABLE',
  'TS_NO_FILES',
  'TS_UNREADABLE',
  'TS_INVALID',
  'TS_TOO_LARGE',
  'CANCELLED',
  'SOURCE_LOST',
  'LABEL_INVALID',
  'LABEL_UNREADABLE',
  'LABEL_CONFLICT',
  'LABEL_SAVE_FAILED',
  'HOOK_UNREACHABLE',
  'HOOK_INVALID_RESPONSE',
  'HOOK_ERROR',
  'HOOK_START_FAILED',
  'HOOK_URL_INVALID',
];

const FATAL_HOOK = ['HOOK_UNREACHABLE', 'HOOK_START_FAILED', 'HOOK_INVALID_RESPONSE'];

export const tsErrorKey = (err: unknown, fallback = 'TS_FAILED') =>
  `screen.text-multimodal.ts.error.${ERRORS.find((code) => String(err).includes(`Error: ${code}`)) ?? fallback}` as Key;

const fail = (err: unknown, fallback?: string) =>
  set({
    error: tsErrorKey(err, fallback),
    errorDetail: /Error: HOOK_(?:ERROR|START_FAILED):([\s\S]*)$/.exec(String(err))?.[1] ?? '',
  });

let state: TsState = {
  folder: null,
  index: 0,
  format: null,
  columns: [],
  timeColumnOverride: undefined,
  timeAxis: null,
  channels: [],
  visibleChannels: [],
  warnings: null,
  overview: null,
  windowData: null,
  stamp: null,
  seriesLabel: null,
  regions: [],
  kept: 0,
  reserved: [],
  readOnly: null,
  selectedId: null,
  tool: 'segment',
  yScaleMode: 'window',
  lockedYRanges: {},
  timeDisplay: 'file',
  cursorTime: null,
  save: 'saved',
  error: null,
  errorDetail: '',
  loading: false,
  progress: null,
  undo: [],
  redo: [],
  vocab: { labels: [], seriesLabels: [] },
  activeLabel: null,
  hook: null,
  work: null,
  notice: null,
  exported: null,
};

const listeners = new Set<() => void>();
const set = (patch: Partial<TsState>) => {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
};
export const getState = () => state;
export const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

// Subscribe once to main-process progress events when bridge is available.
let progressBound = false;
function bindProgress() {
  if (progressBound || typeof bridge?.tslab?.onProgress !== 'function') return;
  progressBound = true;
  bridge.tslab.onProgress((progress) => {
    set({ progress });
  });
}

// ---------- Autosave & navigation ----------

let version = 0;
let savedVersion = 0;
let saving: Promise<boolean> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let nav = 0;
let target: number | null = null;
let winReqSeq = 0;
const SAVE_DELAY_MS = 500;
const UNDO_LIMIT = 100;

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveNow(), SAVE_DELAY_MS);
}

async function writeOnce(): Promise<boolean> {
  const { folder, index, stamp, seriesLabel, regions } = state;
  if (version === savedVersion || !folder) return true;
  const v = version;
  set({ save: 'saving' });
  try {
    const result = await bridge.tslab.save(folder.folderId, index, { stamp, seriesLabel, regions });
    savedVersion = v;
    const files = folder.files.map((f, i) => (i === index ? { ...f, labeled: result.stamp !== null } : f));
    set({
      stamp: result.stamp,
      folder: { ...folder, files },
      save: version === v ? 'saved' : 'dirty',
      error: null,
      errorDetail: '',
    });
    return true;
  } catch (err) {
    set({ save: 'error', error: tsErrorKey(err, 'LABEL_SAVE_FAILED'), errorDetail: '' });
    return false;
  }
}

export async function saveNow(): Promise<boolean> {
  clearTimeout(saveTimer);
  while (saving) await saving;
  saving = (async () => {
    while (version !== savedVersion && state.folder) {
      if (!(await writeOnce())) return false;
    }
    return true;
  })();
  try {
    return await saving;
  } finally {
    saving = null;
  }
}

registerCloseGuard({
  hasDirty: () => version !== savedVersion && state.save !== 'error',
  saveNow,
});

const merge = (list: string[], names: string[]) => [...list, ...names.filter((n) => n && !list.includes(n))];

export async function openFolder() {
  bindProgress();
  if (!(await saveNow())) return;
  set({ loading: true, error: null, errorDetail: '', progress: null });
  try {
    const folder = await bridge.tslab.pickFolder();
    if (!folder) return set({ loading: false });
    set({
      folder,
      vocab: folder.vocab,
      activeLabel: folder.vocab.labels[0] ?? null,
      notice: null,
      exported: null,
    });
    await openAt(0, true);
  } catch (err) {
    set({ loading: false, error: tsErrorKey(err, 'TS_FOLDER_UNREADABLE'), errorDetail: '' });
  }
}

export async function openAt(index: number, discard = false, timeColumn?: string) {
  bindProgress();
  const { folder } = state;
  if (!folder || index < 0 || index >= folder.files.length) return;
  target = index;
  set({ loading: true, progress: null, error: null, errorDetail: '' });
  if (!discard && !(await saveNow())) {
    target = null;
    return set({ loading: false });
  }
  const token = ++nav;
  const reset = {
    index,
    selectedId: null,
    cursorTime: null,
    windowData: null,
    undo: [],
    redo: [],
    save: 'saved' as const,
    loading: false,
    progress: null,
    notice: null,
    timeColumnOverride: timeColumn,
  };
  try {
    const opened = await bridge.tslab.open(folder.folderId, index, timeColumn ? { timeColumn } : undefined);
    if (token !== nav) return;
    const labels = 'error' in opened.labels ? null : opened.labels;
    const regions = labels?.regions ?? [];
    target = null;
    version = savedVersion = 0;
    const vocab = {
      labels: merge(state.vocab.labels, regions.map((r) => r.label)),
      seriesLabels: merge(state.vocab.seriesLabels, labels?.seriesLabel ? [labels.seriesLabel] : []),
    };
    const visibleChannels = opened.channels.filter((c) => c.defaultVisible).map((c) => c.name);
    const lockedYRanges: Record<string, [number, number]> = {};
    for (const ch of opened.channels) {
      lockedYRanges[ch.name] = [ch.min, ch.max === ch.min ? ch.min + 1 : ch.max];
    }
    set({
      ...reset,
      format: opened.format,
      columns: opened.columns,
      timeAxis: opened.timeAxis,
      channels: opened.channels,
      visibleChannels,
      lockedYRanges,
      warnings: opened.warnings,
      overview: opened.overview,
      stamp: labels?.stamp ?? null,
      seriesLabel: labels?.seriesLabel ?? null,
      regions,
      kept: labels?.kept ?? 0,
      reserved: labels?.reserved ?? [],
      readOnly: 'error' in opened.labels ? tsErrorKey(`Error: ${opened.labels.error}`, 'LABEL_UNREADABLE') : null,
      error: null,
      errorDetail: '',
      vocab,
      activeLabel: state.activeLabel ?? vocab.labels[0] ?? null,
    });
  } catch (err) {
    if (token !== nav) return;
    const error = tsErrorKey(err, 'TS_UNREADABLE');
    target = null;
    version = savedVersion = 0;
    set({
      ...reset,
      format: null,
      columns: [],
      timeAxis: null,
      channels: [],
      visibleChannels: [],
      warnings: null,
      overview: null,
      stamp: null,
      seriesLabel: null,
      regions: [],
      kept: 0,
      reserved: [],
      readOnly: error,
      error,
      errorDetail: '',
    });
  }
}

export async function changeTimeColumn(column: string) {
  if (!state.folder) return;
  await openAt(state.index, false, column);
}

export const step = (delta: number) => openAt((target ?? state.index) + delta);

export async function reload() {
  while (saving) await saving;
  version = savedVersion;
  return openAt(state.index, true, state.timeColumnOverride);
}

export async function cancelWork() {
  await bridge.tslab.cancel();
}

export async function requestWindow(start: number, end: number, widthPx: number) {
  const { folder, index, timeAxis, visibleChannels } = state;
  if (!folder || !timeAxis || visibleChannels.length === 0 || widthPx < 1) return;
  const seq = ++winReqSeq;
  try {
    const data = await bridge.tslab.window(folder.folderId, index, {
      start,
      end,
      widthPx: Math.max(1, Math.min(8192, Math.round(widthPx))),
      channels: visibleChannels,
    });
    if (seq !== winReqSeq || state.folder?.folderId !== folder.folderId || state.index !== index) return;
    set({ windowData: data });
  } catch (err) {
    // AbortError is expected when superseded by a newer viewport query.
    if (String(err).includes('AbortError')) return;
    if (seq !== winReqSeq) return;
    if (String(err).includes('SOURCE_LOST')) fail(err);
  }
}

// ---------- View controls & channels ----------

export const setTool = (tool: TsTool) => set({ tool });
export const setYScaleMode = (yScaleMode: TsYScaleMode) => set({ yScaleMode });
export const setTimeDisplay = (timeDisplay: TsTimeDisplay) => set({ timeDisplay });
export const setCursorTime = (cursorTime: number | null) => {
  if (state.cursorTime !== cursorTime) set({ cursorTime });
};

export function toggleChannel(name: string) {
  const exists = state.visibleChannels.includes(name);
  if (exists) {
    set({ visibleChannels: state.visibleChannels.filter((c) => c !== name) });
  } else {
    if (state.visibleChannels.length >= 64) return;
    const order = new Map(state.channels.map((c, i) => [c.name, i]));
    const next = [...state.visibleChannels, name].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    set({ visibleChannels: next });
  }
}

export function setLockedYRange(channel: string, min: number, max: number) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return;
  set({ lockedYRanges: { ...state.lockedYRanges, [channel]: [min, max] } });
}

// ---------- Edits ----------

export const editable = () => !state.readOnly && state.timeAxis !== null && !state.loading;
export const selectedRegion = () => state.regions.find((r) => r.id === state.selectedId) ?? null;

function commit(next: { seriesLabel?: string | null; regions?: TsRegion[] }, selectedId = state.selectedId) {
  if (!editable()) return;
  const snap: Snapshot = { seriesLabel: state.seriesLabel, regions: state.regions };
  const undo = [...state.undo, snap].slice(-UNDO_LIMIT);
  set({
    seriesLabel: next.seriesLabel !== undefined ? next.seriesLabel : state.seriesLabel,
    regions: next.regions ?? state.regions,
    selectedId,
    undo,
    redo: [],
    save: 'dirty',
    notice: null,
  });
  version++;
  scheduleSave();
}

export function undo() {
  const prev = state.undo.at(-1);
  if (!prev || !editable()) return;
  const cur: Snapshot = { seriesLabel: state.seriesLabel, regions: state.regions };
  const ids = new Set(prev.regions.map((r) => r.id));
  set({
    ...prev,
    selectedId: state.selectedId && ids.has(state.selectedId) ? state.selectedId : null,
    undo: state.undo.slice(0, -1),
    redo: [...state.redo, cur],
    save: 'dirty',
  });
  version++;
  scheduleSave();
}

export function redo() {
  const next = state.redo.at(-1);
  if (!next || !editable()) return;
  const cur: Snapshot = { seriesLabel: state.seriesLabel, regions: state.regions };
  const ids = new Set(next.regions.map((r) => r.id));
  set({
    ...next,
    selectedId: state.selectedId && ids.has(state.selectedId) ? state.selectedId : null,
    redo: state.redo.slice(0, -1),
    undo: [...state.undo, cur],
    save: 'dirty',
  });
  version++;
  scheduleSave();
}

export function selectRegion(id: string | null) {
  if (state.selectedId !== id) set({ selectedId: id });
}

export function chooseLabel(label: string) {
  const clean = label.trim();
  if (!clean || clean.length > 256) return;
  set({ activeLabel: clean, vocab: { ...state.vocab, labels: merge(state.vocab.labels, [clean]) } });
}

export function setSeriesLabel(label: string | null) {
  if (!editable()) return;
  const clean = label ? label.trim() : null;
  if (clean && clean.length > 256) return;
  if (clean === state.seriesLabel) return;
  if (clean) set({ vocab: { ...state.vocab, seriesLabels: merge(state.vocab.seriesLabels, [clean]) } });
  commit({ seriesLabel: clean });
}

// Pointer positions are fractional pixels: store whole milliseconds / sample indices, and seconds to 1 µs,
// so the sidecar and exports do not carry float noise such as 1764583712345.6787.
function snapTime(v: number, lo: number, hi: number): number {
  return snapToGrid(v, lo, hi, gridSteps());
}

// Grid steps per axis unit: whole ms / sample indices, 1 µs on a seconds axis.
function gridSteps(): number {
  const mode = state.timeAxis?.mode;
  return mode === 'epoch_ms' || mode === 'index' ? 1 : 1e6;
}

export function addSegment(start: number, end: number, label?: string) {
  if (!editable() || !state.timeAxis) return;
  const { start: lo, end: hi } = state.timeAxis;
  const s = snapTime(Math.max(lo, Math.min(start, end)), lo, hi);
  const e = snapTime(Math.min(hi, Math.max(start, end)), lo, hi);
  if (!(e > s)) return;
  const lbl = (label ?? state.activeLabel ?? state.vocab.labels[0] ?? 'event').trim();
  if (!lbl || lbl.length > 256) return;
  chooseLabel(lbl);
  const id = nextTsRegionId(state.regions, state.reserved);
  const region: TsRegion = {
    id,
    kind: 'segment',
    start: s,
    end: e,
    label: lbl,
    channels: [],
    note: '',
    source: 'manual',
    review: 'accepted',
  };
  commit({ regions: [...state.regions, region] }, id);
}

export function addPoint(at: number, label?: string) {
  if (!editable() || !state.timeAxis) return;
  const { start: lo, end: hi } = state.timeAxis;
  const t = snapTime(Math.min(hi, Math.max(lo, at)), lo, hi);
  const lbl = (label ?? state.activeLabel ?? state.vocab.labels[0] ?? 'event').trim();
  if (!lbl || lbl.length > 256) return;
  chooseLabel(lbl);
  const id = nextTsRegionId(state.regions, state.reserved);
  const region: TsRegion = {
    id,
    kind: 'point',
    start: t,
    end: t,
    label: lbl,
    channels: [],
    note: '',
    source: 'manual',
    review: 'accepted',
  };
  commit({ regions: [...state.regions, region] }, id);
}

export function updateRegion(id: string, patch: Partial<Omit<TsRegion, 'id'>>) {
  if (!editable() || !state.timeAxis) return;
  const existing = state.regions.find((r) => r.id === id);
  if (!existing) return;
  const { start: lo, end: hi } = state.timeAxis;
  const nextKind = patch.kind ?? existing.kind;
  let s = patch.start ?? existing.start;
  let e = patch.end ?? existing.end;
  s = snapTime(Math.min(hi, Math.max(lo, s)), lo, hi);
  if (nextKind === 'point') {
    e = s;
  } else {
    e = snapTime(Math.min(hi, Math.max(lo, e)), lo, hi);
    if (!(e > s)) {
      // Converting point -> segment: give a small positive width inside file bounds (one grid step at least)
      const delta = Math.max((hi - lo) * 0.01, 1 / gridSteps());
      e = snapTime(Math.min(hi, s + delta), lo, hi);
      if (!(e > s)) s = snapTime(Math.max(lo, e - delta), lo, hi);
      if (!(e > s)) return;
    }
  }
  const lbl = (patch.label ?? existing.label).trim();
  if (!lbl || lbl.length > 256) return;
  if (lbl !== existing.label) chooseLabel(lbl);
  const next: TsRegion = {
    ...existing,
    ...patch,
    kind: nextKind,
    start: s,
    end: e,
    label: lbl,
  };
  commit({ regions: state.regions.map((r) => (r.id === id ? next : r)) });
}

export function splitSelected(at?: number) {
  const r = selectedRegion();
  if (!editable() || !r || r.kind !== 'segment') return;
  const splitAt = snapTime(at !== undefined && at > r.start && at < r.end ? at : (r.start + r.end) / 2, r.start, r.end);
  if (!(splitAt > r.start && splitAt < r.end)) return;
  const newId = nextTsRegionId(state.regions, state.reserved);
  const parts = splitTsRegion(r, splitAt, newId);
  if (!parts) return;
  const next = state.regions.flatMap((x) => (x.id === r.id ? parts : [x]));
  commit({ regions: next }, parts[0].id);
}

export function deleteRegion(id: string) {
  if (!editable()) return;
  if (!state.regions.some((r) => r.id === id)) return;
  commit(
    { regions: state.regions.filter((r) => r.id !== id) },
    state.selectedId === id ? null : state.selectedId,
  );
}

export function deleteSelected() {
  if (state.selectedId) deleteRegion(state.selectedId);
}

export function acceptRegion(id: string) {
  if (!editable()) return;
  const r = state.regions.find((x) => x.id === id);
  if (r?.review === 'pending') {
    commit({ regions: state.regions.map((x) => (x.id === id ? { ...x, review: 'accepted' } : x)) });
  }
}

export function acceptSelected() {
  if (state.selectedId) acceptRegion(state.selectedId);
}

export function acceptAll() {
  if (!editable()) return;
  if (!state.regions.some((r) => r.review === 'pending')) return;
  commit({ regions: state.regions.map((r) => ({ ...r, review: 'accepted' })) });
}

// ---------- Model Hook & Export ----------

export async function connectHook(options: { transport: 'http'; url: string } | { transport: 'stdio' }) {
  if (state.work) return;
  set({ work: 'connect', error: null, errorDetail: '', hook: null });
  try {
    const info = await bridge.tslab.connect(options);
    set({ hook: info });
  } catch (err) {
    fail(err);
  } finally {
    set({ work: null });
  }
}

export async function disconnectHook() {
  await bridge.tslab.disconnect();
  set({ hook: null });
}

export async function predict() {
  const { folder, index } = state;
  if (!folder || !state.hook || !editable() || state.work) return;
  set({ work: 'predict', notice: null, error: null, errorDetail: '' });
  try {
    const reply = await bridge.tslab.predict(folder.folderId, index);
    if (state.folder?.folderId !== folder.folderId || state.index !== index) return;

    const nextRegions = [...state.regions];
    for (const r of reply.regions) {
      const id = nextTsRegionId(nextRegions, state.reserved);
      nextRegions.push({ ...r, id, source: 'auto', review: 'pending' });
    }
    const nextSeriesLabel = !state.seriesLabel && reply.seriesLabel ? reply.seriesLabel : state.seriesLabel;
    const vocab = {
      labels: merge(state.vocab.labels, reply.regions.map((r) => r.label)),
      seriesLabels: merge(state.vocab.seriesLabels, reply.seriesLabel ? [reply.seriesLabel] : []),
    };
    set({ vocab });
    if (reply.regions.length > 0 || nextSeriesLabel !== state.seriesLabel) {
      commit({ regions: nextRegions, seriesLabel: nextSeriesLabel });
    }
    set({
      notice: {
        key: 'screen.text-multimodal.ts.predicted',
        values: { added: reply.regions.length, dropped: reply.dropped },
      },
    });
  } catch (err) {
    if (FATAL_HOOK.some((code) => String(err).includes(`Error: ${code}`))) set({ hook: null });
    fail(err);
  } finally {
    set({ work: null });
  }
}

export async function exportAll() {
  bindProgress();
  if (!state.folder || state.work || !(await saveNow())) return;
  set({ work: 'export', notice: null, error: null, errorDetail: '', progress: null });
  try {
    const result = await bridge.tslab.export(state.folder.folderId);
    if (result) set({ exported: result });
  } catch (err) {
    fail(err);
  } finally {
    set({ work: null, progress: null });
  }
}
