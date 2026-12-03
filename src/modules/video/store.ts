// State of the video labeling editor (module `video`). Lives outside components so switching slot tabs or
// modules preserves the open folder, PTS table, playback settings, undo history, hook connection, and pending autosave.
import {
  bridge,
  type VideoBox,
  type VideoEvent,
  type VideoExportFormat,
  type VideoExportResult,
  type VideoFolder,
  type VideoHookInfo,
  type VideoLabels,
  type VideoSegment,
  type VideoStreamInfo,
  type VideoTrack,
  type VideoVocabulary,
} from '../../bridge.ts';
import { registerCloseGuard } from '../../close-guard.ts';
import type { Key } from '../../i18n/index.ts';
import {
  addKeyframeAt,
  changeTrackId,
  changeTrackLabel,
  clampBox,
  clampFrame,
  clampSegment,
  mergeTracks,
  nextKeyframeFrame,
  nextTrackId,
  nextVideoId,
  prevKeyframeFrame,
  reactionFrames,
  removeKeyframeAt,
  setOutsideAt,
  setTrackActionAt,
  setTrackBoxAt,
  splitTrackAt,
  toggleLiveMark,
  toggleOccludedAt,
} from './video-core.ts';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error';
export type VideoTool = 'segment' | 'select' | 'box';
export type VideoSelection =
  | { kind: 'segment'; id: string }
  | { kind: 'event'; id: string }
  | { kind: 'track'; id: number };

type Snapshot = {
  videoLabels: string[];
  segments: VideoSegment[];
  events: VideoEvent[];
  tracks: VideoTrack[];
};

export interface PlayerHandle {
  seekToFrame: (frame: number) => void;
  stepFrame: (delta: number) => void;
  stepSample: (dir: -1 | 1) => void;
  togglePlay: () => void;
  pause: () => void;
  setRate: (rate: number) => void;
}

export type VideoState = {
  folder: VideoFolder | null;
  index: number;
  info: VideoStreamInfo | null;
  pts: Float64Array | null;
  mediaUrl: string | null;
  proxyUrl: string | null;
  useProxy: boolean;
  mediaError: boolean;
  displayedFrame: number;
  displayedMediaTime: number | null;
  playing: boolean;
  rate: number;
  loopSelected: boolean;
  tool: VideoTool;
  videoLabels: string[];
  segments: VideoSegment[];
  events: VideoEvent[];
  tracks: VideoTrack[];
  kept: VideoLabels['kept'] | null;
  stamp: string | null;
  selection: VideoSelection | null;
  liveMarks: Record<string, number>;
  reactionMs: number;
  stepSec: number;
  vocab: VideoVocabulary;
  activeLabel: string | null;
  activeTrackLabel: string | null;
  activeActionLabel: string | null;
  undo: Snapshot[];
  redo: Snapshot[];
  save: SaveState;
  readOnly: Key | null;
  error: Key | null;
  errorDetail: string;
  loading: boolean;
  progress: { kind: 'open' | 'proxy' | 'export'; done: number; total: number } | null;
  work: 'proxy' | 'connect' | 'predict' | 'export' | null;
  hook: VideoHookInfo | null;
  notice: { key: Key; values: Record<string, number | string> } | null;
  exported: VideoExportResult | null;
};

const ERRORS = [
  'VIDEO_BAD_REQUEST',
  'VIDEO_FOLDER_UNREADABLE',
  'VIDEO_NO_FILES',
  'VIDEO_UNREADABLE',
  'VIDEO_PROXY_FAILED',
  'FFMPEG_NOT_FOUND',
  'CANCELLED',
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
const REACTION_STORAGE_KEY = 'video.reactionMs';
const DEFAULT_REACTION_MS = 200;
const STEP_SEC_STORAGE_KEY = 'video.stepSec';
const DEFAULT_STEP_SEC = 1;
const SAVE_DELAY_MS = 500;
const UNDO_LIMIT = 100;

function readReactionMs(): number {
  try {
    const raw = localStorage.getItem(REACTION_STORAGE_KEY);
    if (raw === null) return DEFAULT_REACTION_MS;
    const n = Number(raw);
    if (Number.isFinite(n)) return Math.max(0, Math.min(1000, Math.round(n)));
  } catch {}
  return DEFAULT_REACTION_MS;
}

function clampStepSec(sec: number): number {
  const clamped = Math.max(0.25, Math.min(10, sec));
  return Math.round(clamped * 100) / 100;
}

function readStepSec(): number {
  try {
    const raw = localStorage.getItem(STEP_SEC_STORAGE_KEY);
    if (raw === null) return DEFAULT_STEP_SEC;
    const n = Number(raw);
    if (Number.isFinite(n)) return clampStepSec(n);
  } catch {}
  return DEFAULT_STEP_SEC;
}

export const videoErrorKey = (err: unknown, fallback = 'VIDEO_FAILED') =>
  `screen.video.error.${ERRORS.find((code) => String(err).includes(`Error: ${code}`)) ?? fallback}` as Key;

const isCancelledError = (err: unknown) => {
  const s = String(err);
  return s.includes('AbortError') || s.includes('Error: CANCELLED');
};

const fail = (err: unknown, fallback?: string) =>
  set({
    error: videoErrorKey(err, fallback),
    errorDetail: /Error: (?:HOOK_(?:ERROR|START_FAILED)|VIDEO_PROXY_FAILED):([\s\S]*)$/.exec(String(err))?.[1]?.trim() ?? '',
  });

const emptyVocab = (): VideoVocabulary => ({
  videoLabels: [],
  segmentLabels: [],
  eventLabels: [],
  trackLabels: [],
  actionLabels: [],
});

let state: VideoState = {
  folder: null,
  index: 0,
  info: null,
  pts: null,
  mediaUrl: null,
  proxyUrl: null,
  useProxy: false,
  mediaError: false,
  displayedFrame: 0,
  displayedMediaTime: null,
  playing: false,
  rate: 1,
  loopSelected: false,
  tool: 'segment',
  videoLabels: [],
  segments: [],
  events: [],
  tracks: [],
  kept: null,
  stamp: null,
  selection: null,
  liveMarks: {},
  reactionMs: readReactionMs(),
  stepSec: readStepSec(),
  vocab: emptyVocab(),
  activeLabel: null,
  activeTrackLabel: null,
  activeActionLabel: null,
  undo: [],
  redo: [],
  save: 'saved',
  readOnly: null,
  error: null,
  errorDetail: '',
  loading: false,
  progress: null,
  work: null,
  hook: null,
  notice: null,
  exported: null,
};

const listeners = new Set<() => void>();
const set = (patch: Partial<VideoState>) => {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
};
export const getState = () => state;
export const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

// ---------- Imperative player binding ----------

let player: PlayerHandle | null = null;
export function bindPlayer(handle: PlayerHandle | null) {
  player = handle;
}
export const seekToFrame = (frame: number) => player?.seekToFrame(frame);
export const stepFrame = (delta: number) => player?.stepFrame(delta);
export const stepSample = (dir: -1 | 1) => player?.stepSample(dir);
export const togglePlay = () => player?.togglePlay();
export const pausePlayback = () => player?.pause();

export function setRate(rate: number) {
  if (!Number.isFinite(rate)) return;
  const clamped = Math.max(0.25, Math.min(4, rate));
  set({ rate: clamped });
  player?.setRate(clamped);
}

export function setPlaying(playing: boolean) {
  if (state.playing !== playing) set({ playing });
}

export function setDisplayedFrame(frame: number, mediaTime: number) {
  if (state.displayedFrame !== frame || state.displayedMediaTime !== mediaTime) {
    set({ displayedFrame: frame, displayedMediaTime: mediaTime });
  }
}

export function setMediaError(mediaError: boolean) {
  if (state.mediaError !== mediaError) set({ mediaError });
}

export function setLoopSelected(loopSelected: boolean) {
  if (state.loopSelected !== loopSelected) set({ loopSelected });
}

export function setTool(tool: VideoTool) {
  if (state.tool !== tool) set({ tool });
}

export function setReactionMs(ms: number) {
  if (!Number.isFinite(ms)) return;
  const clamped = Math.max(0, Math.min(1000, Math.round(ms)));
  set({ reactionMs: clamped });
  try {
    localStorage.setItem(REACTION_STORAGE_KEY, String(clamped));
  } catch {}
}

export function setStepSec(sec: number) {
  if (!Number.isFinite(sec)) return;
  const clamped = clampStepSec(sec);
  set({ stepSec: clamped });
  try {
    localStorage.setItem(STEP_SEC_STORAGE_KEY, String(clamped));
  } catch {}
}

// Subscribe once to main-process progress events when bridge is available.
let progressBound = false;
function bindProgress() {
  if (progressBound || typeof bridge?.video?.onProgress !== 'function') return;
  progressBound = true;
  bridge.video.onProgress((progress) => {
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

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveNow(), SAVE_DELAY_MS);
}

async function writeOnce(): Promise<boolean> {
  const { folder, index, stamp, videoLabels, segments, events, tracks } = state;
  if (version === savedVersion || !folder) return true;
  const v = version;
  set({ save: 'saving' });
  try {
    const result = await bridge.video.save(folder.folderId, index, {
      stamp,
      videoLabels,
      segments,
      events,
      tracks,
    });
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
    const key = videoErrorKey(err, 'LABEL_SAVE_FAILED');
    const conflict = String(err).includes('Error: LABEL_CONFLICT');
    set({
      save: 'error',
      error: key,
      errorDetail: '',
      ...(conflict ? { readOnly: key } : {}),
    });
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
  pausePlayback();
  set({ loading: true, error: null, errorDetail: '', progress: null });
  try {
    const folder = await bridge.video.pickFolder();
    if (!folder) return set({ loading: false });
    const firstLabel = folder.vocab.segmentLabels[0] ?? folder.vocab.eventLabels[0] ?? null;
    const firstTrackLabel = folder.vocab.trackLabels[0] ?? null;
    const firstActionLabel = folder.vocab.actionLabels[0] ?? null;
    set({
      folder,
      vocab: folder.vocab,
      activeLabel: firstLabel,
      activeTrackLabel: firstTrackLabel,
      activeActionLabel: firstActionLabel,
      notice: null,
      exported: null,
    });
    await openAt(0, true);
  } catch (err) {
    set({ loading: false, error: videoErrorKey(err, 'VIDEO_FOLDER_UNREADABLE'), errorDetail: '' });
  }
}

export async function openAt(index: number, discard = false) {
  bindProgress();
  const { folder } = state;
  if (!folder || index < 0 || index >= folder.files.length) return;
  target = index;
  pausePlayback();
  set({ loading: true, progress: null, error: null, errorDetail: '', mediaError: false, liveMarks: {} });
  if (!discard && !(await saveNow())) {
    target = null;
    return set({ loading: false });
  }
  const folderId = folder.folderId;
  const token = ++nav;
  const reset = {
    index,
    selection: null,
    displayedFrame: 0,
    displayedMediaTime: null,
    playing: false,
    liveMarks: {},
    undo: [],
    redo: [],
    save: 'saved' as const,
    loading: false,
    progress: null,
    notice: null,
  };
  try {
    const opened = await bridge.video.open(folderId, index);
    // Stale-open guard: drop replies from superseded navigation or another folder.
    if (token !== nav || state.folder?.folderId !== folderId) return;
    const labels = 'error' in opened.labels ? null : opened.labels;
    const segments = labels?.segments ?? [];
    const events = labels?.events ?? [];
    const videoLabels = labels?.videoLabels ?? [];
    const tracks = labels?.tracks ?? [];
    target = null;
    version = savedVersion = 0;

    const vocab: VideoVocabulary = {
      ...state.vocab,
      videoLabels: merge(state.vocab.videoLabels, videoLabels),
      segmentLabels: merge(state.vocab.segmentLabels, [
        ...segments.map((s) => s.label),
        ...events.map((e) => e.label),
      ]),
      eventLabels: merge(state.vocab.eventLabels, events.map((e) => e.label)),
      trackLabels: merge(state.vocab.trackLabels, tracks.map((t) => t.label)),
      actionLabels: merge(
        state.vocab.actionLabels,
        tracks.flatMap((t) => (t.actions ?? []).map((a) => a.label)),
      ),
    };
    const useProxy = Boolean(opened.proxyUrl && !opened.info.playable);
    set({
      ...reset,
      info: opened.info,
      pts: opened.pts,
      mediaUrl: opened.mediaUrl,
      proxyUrl: opened.proxyUrl,
      useProxy,
      mediaError: false,
      stamp: labels?.stamp ?? null,
      videoLabels,
      segments,
      events,
      tracks,
      kept: labels?.kept ?? null,
      readOnly: 'error' in opened.labels ? videoErrorKey(`Error: ${opened.labels.error}`, 'LABEL_UNREADABLE') : null,
      error: null,
      errorDetail: '',
      vocab,
      activeLabel: state.activeLabel ?? vocab.segmentLabels[0] ?? null,
      activeTrackLabel: state.activeTrackLabel ?? vocab.trackLabels[0] ?? null,
      activeActionLabel: state.activeActionLabel ?? vocab.actionLabels[0] ?? null,
    });
  } catch (err) {
    if (token !== nav || state.folder?.folderId !== folderId) return;
    target = null;
    version = savedVersion = 0;
    if (isCancelledError(err)) {
      set({ loading: false, progress: null });
      return;
    }
    const error = videoErrorKey(err, 'VIDEO_UNREADABLE');
    set({
      ...reset,
      info: null,
      pts: null,
      mediaUrl: null,
      proxyUrl: null,
      useProxy: false,
      mediaError: false,
      stamp: null,
      videoLabels: [],
      segments: [],
      events: [],
      tracks: [],
      kept: null,
      readOnly: error,
      error,
      errorDetail: '',
    });
  }
}

export const stepFile = (delta: number) => openAt((target ?? state.index) + delta);

export async function reload() {
  while (saving) await saving;
  version = savedVersion;
  return openAt(state.index, true);
}

export async function cancelWork() {
  await bridge.video.cancel();
}

export async function makeProxy() {
  bindProgress();
  const { folder, index } = state;
  if (!folder || state.work) return;
  const folderId = folder.folderId;
  set({ work: 'proxy', progress: null, error: null, errorDetail: '', notice: null });
  try {
    const res = await bridge.video.makeProxy(folderId, index);
    if (state.folder?.folderId !== folderId || state.index !== index) return;
    set({
      proxyUrl: res.proxyUrl,
      useProxy: true,
      mediaError: false,
      error: null,
      errorDetail: '',
    });
  } catch (err) {
    if (state.folder?.folderId !== folderId || state.index !== index) return;
    if (!isCancelledError(err)) fail(err, 'VIDEO_PROXY_FAILED');
  } finally {
    set({ work: null, progress: null });
  }
}

// ---------- Editing ----------

export const editable = () => !state.readOnly && state.info !== null && state.pts !== null && !state.loading;

export const selectedSegment = (): VideoSegment | null =>
  state.selection?.kind === 'segment' ? state.segments.find((s) => s.id === state.selection!.id) ?? null : null;

export const selectedEvent = (): VideoEvent | null =>
  state.selection?.kind === 'event' ? state.events.find((e) => e.id === state.selection!.id) ?? null : null;

export const selectedTrack = (): VideoTrack | null =>
  state.selection?.kind === 'track' ? state.tracks.find((t) => t.id === state.selection!.id) ?? null : null;

function commit(
  next: { videoLabels?: string[]; segments?: VideoSegment[]; events?: VideoEvent[]; tracks?: VideoTrack[] },
  selection: VideoSelection | null = state.selection,
) {
  if (!editable()) return;
  const snap: Snapshot = {
    videoLabels: state.videoLabels,
    segments: state.segments,
    events: state.events,
    tracks: state.tracks,
  };
  const undo = [...state.undo, snap].slice(-UNDO_LIMIT);
  set({
    videoLabels: next.videoLabels ?? state.videoLabels,
    segments: next.segments ?? state.segments,
    events: next.events ?? state.events,
    tracks: next.tracks ?? state.tracks,
    selection,
    undo,
    redo: [],
    save: 'dirty',
    error: null,
    errorDetail: '',
    notice: null,
  });
  version++;
  scheduleSave();
}

function keepSelection(
  sel: VideoSelection | null,
  segs: VideoSegment[],
  evts: VideoEvent[],
  tracks: VideoTrack[],
): VideoSelection | null {
  if (!sel) return null;
  if (sel.kind === 'segment') return segs.some((s) => s.id === sel.id) ? sel : null;
  if (sel.kind === 'event') return evts.some((e) => e.id === sel.id) ? sel : null;
  return tracks.some((t) => t.id === sel.id) ? sel : null;
}

export function undo() {
  const prev = state.undo.at(-1);
  if (!prev || !editable()) return;
  const cur: Snapshot = {
    videoLabels: state.videoLabels,
    segments: state.segments,
    events: state.events,
    tracks: state.tracks,
  };
  set({
    ...prev,
    selection: keepSelection(state.selection, prev.segments, prev.events, prev.tracks),
    undo: state.undo.slice(0, -1),
    redo: [...state.redo, cur],
    save: 'dirty',
    error: null,
    errorDetail: '',
  });
  version++;
  scheduleSave();
}

export function redo() {
  const next = state.redo.at(-1);
  if (!next || !editable()) return;
  const cur: Snapshot = {
    videoLabels: state.videoLabels,
    segments: state.segments,
    events: state.events,
    tracks: state.tracks,
  };
  set({
    ...next,
    selection: keepSelection(state.selection, next.segments, next.events, next.tracks),
    redo: state.redo.slice(0, -1),
    undo: [...state.undo, cur],
    save: 'dirty',
    error: null,
    errorDetail: '',
  });
  version++;
  scheduleSave();
}

export function selectItem(selection: VideoSelection | null) {
  const cur = state.selection;
  if (cur?.kind === selection?.kind && cur?.id === selection?.id) return;
  set({ selection });
}

export function chooseLabel(label: string) {
  const clean = label.trim();
  if (!clean || clean.length > 256) return;
  set({
    activeLabel: clean,
    vocab: {
      ...state.vocab,
      segmentLabels: merge(state.vocab.segmentLabels, [clean]),
    },
  });
}

export function chooseTrackLabel(label: string) {
  const clean = label.trim();
  if (!clean || clean.length > 256) return;
  set({
    activeTrackLabel: clean,
    vocab: {
      ...state.vocab,
      trackLabels: merge(state.vocab.trackLabels, [clean]),
    },
  });
}

export function chooseActionLabel(label: string) {
  const clean = label.trim();
  if (!clean || clean.length > 256) return;
  set({
    activeActionLabel: clean,
    vocab: {
      ...state.vocab,
      actionLabels: merge(state.vocab.actionLabels, [clean]),
    },
  });
}

export function toggleVideoLabel(label: string) {
  if (!editable()) return;
  const clean = label.trim();
  if (!clean || clean.length > 256) return;
  const has = state.videoLabels.includes(clean);
  const next = has ? state.videoLabels.filter((l) => l !== clean) : [...state.videoLabels, clean];
  if (!has) {
    set({ vocab: { ...state.vocab, videoLabels: merge(state.vocab.videoLabels, [clean]) } });
  }
  commit({ videoLabels: next });
}

export function addSegment(start: number, end: number, label?: string) {
  if (!editable() || !state.info) return;
  const norm = clampSegment(start, end, state.info.frames);
  if (!norm) return;
  const lbl = (label ?? state.activeLabel ?? state.vocab.segmentLabels[0] ?? 'action').trim();
  if (!lbl || lbl.length > 256) return;
  chooseLabel(lbl);
  const id = nextVideoId('s', state.segments.map((s) => s.id));
  const seg: VideoSegment = {
    id,
    label: lbl,
    start: norm.start,
    end: norm.end,
    note: '',
    source: 'manual',
    review: 'accepted',
  };
  commit({ segments: [...state.segments, seg] }, { kind: 'segment', id });
}

export function updateSegment(id: string, patch: Partial<Omit<VideoSegment, 'id'>>) {
  if (!editable() || !state.info) return;
  const existing = state.segments.find((s) => s.id === id);
  if (!existing) return;
  const norm = clampSegment(patch.start ?? existing.start, patch.end ?? existing.end, state.info.frames);
  if (!norm) return;
  const lbl = (patch.label ?? existing.label).trim();
  if (!lbl || lbl.length > 256) return;
  if (lbl !== existing.label) chooseLabel(lbl);
  const next: VideoSegment = {
    ...existing,
    ...patch,
    label: lbl,
    start: norm.start,
    end: norm.end,
  };
  if (
    next.label === existing.label &&
    next.start === existing.start &&
    next.end === existing.end &&
    next.note === existing.note &&
    next.review === existing.review
  ) {
    return;
  }
  commit({ segments: state.segments.map((s) => (s.id === id ? next : s)) });
}

export function deleteSegment(id: string) {
  if (!editable()) return;
  if (!state.segments.some((s) => s.id === id)) return;
  const sel = state.selection?.kind === 'segment' && state.selection.id === id ? null : state.selection;
  commit({ segments: state.segments.filter((s) => s.id !== id) }, sel);
}

export function setSelectedStartToDisplayed() {
  const seg = selectedSegment();
  if (!seg || !editable()) return;
  const f = state.displayedFrame;
  if (f <= seg.end) updateSegment(seg.id, { start: f });
  else updateSegment(seg.id, { start: f, end: f });
}

export function setSelectedEndToDisplayed() {
  const seg = selectedSegment();
  if (!seg || !editable()) return;
  const f = state.displayedFrame;
  if (f >= seg.start) updateSegment(seg.id, { end: f });
  else updateSegment(seg.id, { start: f, end: f });
}

export function addEvent(frame?: number, label?: string) {
  if (!editable() || !state.info) return;
  const f = clampFrame(frame ?? state.displayedFrame, state.info.frames);
  const lbl = (label ?? state.activeLabel ?? state.vocab.segmentLabels[0] ?? 'event').trim();
  if (!lbl || lbl.length > 256) return;
  chooseLabel(lbl);
  const id = nextVideoId('e', state.events.map((e) => e.id));
  const evt: VideoEvent = {
    id,
    label: lbl,
    frame: f,
    note: '',
    source: 'manual',
    review: 'accepted',
  };
  commit({ events: [...state.events, evt] }, { kind: 'event', id });
}

export function updateEvent(id: string, patch: Partial<Omit<VideoEvent, 'id'>>) {
  if (!editable() || !state.info) return;
  const existing = state.events.find((e) => e.id === id);
  if (!existing) return;
  const f = clampFrame(patch.frame ?? existing.frame, state.info.frames);
  const lbl = (patch.label ?? existing.label).trim();
  if (!lbl || lbl.length > 256) return;
  if (lbl !== existing.label) chooseLabel(lbl);
  const next: VideoEvent = {
    ...existing,
    ...patch,
    label: lbl,
    frame: f,
  };
  if (
    next.label === existing.label &&
    next.frame === existing.frame &&
    (next.note ?? '') === (existing.note ?? '') &&
    next.review === existing.review
  ) {
    return;
  }
  commit({ events: state.events.map((e) => (e.id === id ? next : e)) });
}

export function deleteEvent(id: string) {
  if (!editable()) return;
  if (!state.events.some((e) => e.id === id)) return;
  const sel = state.selection?.kind === 'event' && state.selection.id === id ? null : state.selection;
  commit({ events: state.events.filter((e) => e.id !== id) }, sel);
}

export function deleteSelected() {
  const sel = state.selection;
  if (!sel) return;
  if (sel.kind === 'segment') deleteSegment(sel.id);
  else if (sel.kind === 'event') deleteEvent(sel.id);
  else deleteTrack(sel.id);
}

// ---------- Object tracking edits ----------

export function addTrack(box: VideoBox, frame?: number, label?: string): number | null {
  if (!editable() || !state.info) return null;
  const clamped = clampBox(box, state.info.width, state.info.height);
  if (!clamped) return null;
  const f = clampFrame(frame ?? state.displayedFrame, state.info.frames);
  const lbl = (label ?? state.activeTrackLabel ?? state.vocab.trackLabels[0] ?? 'object').trim();
  if (!lbl || lbl.length > 256) return null;
  chooseTrackLabel(lbl);
  const id = nextTrackId(state.tracks.map((t) => t.id));
  const track: VideoTrack = {
    id,
    label: lbl,
    source: 'manual',
    review: 'accepted',
    keyframes: [{ frame: f, box: clamped, outside: false, occluded: false }],
    actions: [],
  };
  commit({ tracks: [...state.tracks, track] }, { kind: 'track', id });
  return id;
}

export function setTrackBox(id: number, frame: number, box: VideoBox) {
  if (!editable() || !state.info) return;
  const existing = state.tracks.find((t) => t.id === id);
  if (!existing) return;
  const f = clampFrame(frame, state.info.frames);
  const updated = setTrackBoxAt(existing, f, box, state.info.width, state.info.height);
  if (!updated) return;
  commit({ tracks: state.tracks.map((t) => (t.id === id ? updated : t)) }, { kind: 'track', id });
}

export function toggleTrackKeyframe(id: number, frame?: number) {
  if (!editable() || !state.info) return;
  const existing = state.tracks.find((t) => t.id === id);
  if (!existing) return;
  const f = clampFrame(frame ?? state.displayedFrame, state.info.frames);
  const has = existing.keyframes.some((k) => k.frame === f);
  const updated = has ? removeKeyframeAt(existing, f) : addKeyframeAt(existing, f);
  if (!updated) return;
  commit({ tracks: state.tracks.map((t) => (t.id === id ? updated : t)) });
}

export function setTrackOutside(id: number, frame?: number) {
  if (!editable() || !state.info) return;
  const existing = state.tracks.find((t) => t.id === id);
  if (!existing) return;
  const f = clampFrame(frame ?? state.displayedFrame, state.info.frames);
  const curKf = existing.keyframes.find((k) => k.frame === f);
  const nextOutside = curKf?.outside ? false : true;
  const updated = setOutsideAt(existing, f, nextOutside);
  if (!updated) return;
  commit({ tracks: state.tracks.map((t) => (t.id === id ? updated : t)) });
}

export function toggleTrackOccluded(id: number, frame?: number) {
  if (!editable() || !state.info) return;
  const existing = state.tracks.find((t) => t.id === id);
  if (!existing) return;
  const f = clampFrame(frame ?? state.displayedFrame, state.info.frames);
  const updated = toggleOccludedAt(existing, f);
  if (!updated) return;
  commit({ tracks: state.tracks.map((t) => (t.id === id ? updated : t)) });
}

export function splitTrack(id: number, frame?: number): boolean {
  if (!editable() || !state.info) return false;
  const f = clampFrame(frame ?? state.displayedFrame, state.info.frames);
  const res = splitTrackAt(state.tracks, id, f, state.info.frames);
  if (!res) return false;
  commit({ tracks: res.tracks }, { kind: 'track', id: res.second.id });
  return true;
}

export function mergeTracksById(targetId: number, sourceId: number): boolean {
  if (!editable() || !state.info) return false;
  const res = mergeTracks(state.tracks, targetId, sourceId, state.info.frames);
  if (!res.ok) {
    if (res.error === 'TRACK_MERGE_OVERLAP') {
      set({ error: 'screen.video.error.TRACK_MERGE_OVERLAP', errorDetail: '' });
    }
    return false;
  }
  commit({ tracks: res.tracks }, { kind: 'track', id: targetId });
  return true;
}

export function setTrackId(oldId: number, newId: number): boolean {
  if (!editable()) return false;
  const res = changeTrackId(state.tracks, oldId, newId);
  if (!res.ok) {
    if (res.error === 'TRACK_DUPLICATE_ID') {
      set({ error: 'screen.video.error.TRACK_DUPLICATE_ID', errorDetail: '' });
    }
    return false;
  }
  if (oldId === newId) {
    if (state.error === 'screen.video.error.TRACK_DUPLICATE_ID') set({ error: null, errorDetail: '' });
    return true;
  }
  const sel: VideoSelection | null =
    state.selection?.kind === 'track' && state.selection.id === oldId ? { kind: 'track', id: newId } : state.selection;
  commit({ tracks: res.tracks }, sel);
  return true;
}

export function setTrackLabel(id: number, label: string) {
  if (!editable()) return;
  const nextTracks = changeTrackLabel(state.tracks, id, label);
  if (!nextTracks) return;
  chooseTrackLabel(label);
  commit({ tracks: nextTracks });
}

export function deleteTrack(id: number) {
  if (!editable()) return;
  if (!state.tracks.some((t) => t.id === id)) return;
  const sel = state.selection?.kind === 'track' && state.selection.id === id ? null : state.selection;
  commit({ tracks: state.tracks.filter((t) => t.id !== id) }, sel);
}

export function acceptTrack(id: number) {
  if (!editable()) return;
  const tr = state.tracks.find((t) => t.id === id);
  if (!tr) return;
  const hasPendingActions = (tr.actions ?? []).some((a) => a.review === 'pending');
  if (tr.review === 'pending' || hasPendingActions) {
    commit({
      tracks: state.tracks.map((t) =>
        t.id === id
          ? {
              ...t,
              review: 'accepted',
              actions: hasPendingActions
                ? t.actions.map((a) => (a.review === 'pending' ? { ...a, review: 'accepted' } : a))
                : t.actions,
            }
          : t,
      ),
    });
  }
}

export function setTrackAction(
  trackId: number,
  label: string,
  on: boolean,
  frame?: number,
  stepFrames?: number,
) {
  if (!editable() || !state.info) return;
  const existing = state.tracks.find((t) => t.id === trackId);
  if (!existing) return;
  const clean = label.trim();
  if (!clean || clean.length > 256) return;
  const f = clampFrame(frame ?? state.displayedFrame, state.info.frames);
  const fps = state.info.fps > 0 ? state.info.fps : 25;
  const sf = stepFrames ?? Math.max(1, Math.round(state.stepSec * fps));
  const updated = setTrackActionAt(existing, clean, f, on, sf, state.info.frames);
  if (updated === existing) return;
  if (on) {
    set({
      activeActionLabel: state.activeActionLabel ?? clean,
      vocab: {
        ...state.vocab,
        actionLabels: merge(state.vocab.actionLabels, [clean]),
      },
    });
  }
  commit({ tracks: state.tracks.map((t) => (t.id === trackId ? updated : t)) });
}

export function toggleTrackAction(trackId: number, label: string, frame?: number, stepFrames?: number) {
  if (!editable() || !state.info) return;
  const existing = state.tracks.find((t) => t.id === trackId);
  if (!existing) return;
  const clean = label.trim();
  if (!clean) return;
  const f = clampFrame(frame ?? state.displayedFrame, state.info.frames);
  const covered = (existing.actions ?? []).some((a) => a.label === clean && a.start <= f && f <= a.end);
  setTrackAction(trackId, clean, !covered, f, stepFrames);
}

export function jumpTrackKeyframe(id: number, dir: -1 | 1) {
  const tr = state.tracks.find((t) => t.id === id);
  if (!tr) return;
  const targetFrame = dir < 0 ? prevKeyframeFrame(tr, state.displayedFrame) : nextKeyframeFrame(tr, state.displayedFrame);
  if (targetFrame !== null) seekToFrame(targetFrame);
}

export function acceptItem(kind: 'segment' | 'event', id: string) {
  if (!editable()) return;
  if (kind === 'segment') {
    const seg = state.segments.find((s) => s.id === id);
    if (seg?.review === 'pending') {
      commit({ segments: state.segments.map((s) => (s.id === id ? { ...s, review: 'accepted' } : s)) });
    }
  } else {
    const evt = state.events.find((e) => e.id === id);
    if (evt?.review === 'pending') {
      commit({ events: state.events.map((e) => (e.id === id ? { ...e, review: 'accepted' } : e)) });
    }
  }
}

export function acceptAll() {
  if (!editable()) return;
  const hasSeg = state.segments.some((s) => s.review === 'pending');
  const hasEvt = state.events.some((e) => e.review === 'pending');
  const hasTrk = state.tracks.some((t) => t.review === 'pending' || (t.actions ?? []).some((a) => a.review === 'pending'));
  if (!hasSeg && !hasEvt && !hasTrk) return;
  commit({
    segments: hasSeg ? state.segments.map((s) => ({ ...s, review: 'accepted' })) : state.segments,
    events: hasEvt ? state.events.map((e) => ({ ...e, review: 'accepted' })) : state.events,
    tracks: hasTrk
      ? state.tracks.map((t) => ({
          ...t,
          review: 'accepted',
          actions: (t.actions ?? []).map((a) => (a.review === 'pending' ? { ...a, review: 'accepted' } : a)),
        }))
      : state.tracks,
  });
}

export function toggleLiveMarkKey(label: string) {
  if (!editable() || !state.info) return;
  const rf = reactionFrames(state.reactionMs, state.info.fps);
  const { next, completed } = toggleLiveMark(state.liveMarks, label, state.displayedFrame, state.info.frames, rf);
  set({ liveMarks: next });
  if (completed) {
    addSegment(completed.start, completed.end, completed.label);
  }
}

export function cancelLiveMarks() {
  if (Object.keys(state.liveMarks).length > 0) set({ liveMarks: {} });
}

// ---------- Model Hook & Export ----------

export async function connectHook(options: { transport: 'http'; url: string } | { transport: 'stdio' }) {
  if (state.work) return;
  set({ work: 'connect', error: null, errorDetail: '', hook: null });
  try {
    const info = await bridge.video.connect(options);
    set({ hook: info });
  } catch (err) {
    fail(err);
  } finally {
    set({ work: null });
  }
}

export async function disconnectHook() {
  await bridge.video.disconnect();
  set({ hook: null });
}

export async function predict() {
  const { folder, index } = state;
  if (!folder || !state.hook || !editable() || state.work) return;
  const folderId = folder.folderId;
  set({ work: 'predict', notice: null, error: null, errorDetail: '' });
  try {
    const reply = await bridge.video.predict(folderId, index);
    // Drop late reply if user switched folder or file while hook was running.
    if (state.folder?.folderId !== folderId || state.index !== index || !editable()) return;

    const nextSegments = [...state.segments];
    for (const seg of reply.segments) {
      const id = nextVideoId('s', nextSegments.map((s) => s.id));
      nextSegments.push({ ...seg, id, source: 'auto', review: 'pending' });
    }
    const nextEvents = [...state.events];
    for (const evt of reply.events) {
      const id = nextVideoId('e', nextEvents.map((e) => e.id));
      nextEvents.push({ ...evt, id, source: 'auto', review: 'pending' });
    }
    // Preserve any predicted tracks with unique numeric IDs (all already review: 'pending').
    const nextTracks = [...state.tracks];
    const usedTrackIds = new Set(nextTracks.map((t) => t.id));
    let nextTid = 1;
    for (const tr of reply.tracks) {
      let tid = tr.id;
      while (usedTrackIds.has(tid)) {
        while (usedTrackIds.has(nextTid)) nextTid++;
        tid = nextTid++;
      }
      usedTrackIds.add(tid);
      const actions = (tr.actions ?? []).map((a) => ({
        ...a,
        source: 'auto' as const,
        review: 'pending' as const,
      }));
      nextTracks.push({ ...tr, id: tid, source: 'auto', review: 'pending', actions });
    }

    const vocab: VideoVocabulary = {
      ...state.vocab,
      videoLabels: merge(state.vocab.videoLabels, reply.videoLabels),
      segmentLabels: merge(state.vocab.segmentLabels, [
        ...reply.segments.map((s) => s.label),
        ...reply.events.map((e) => e.label),
      ]),
      eventLabels: merge(state.vocab.eventLabels, reply.events.map((e) => e.label)),
      trackLabels: merge(state.vocab.trackLabels, reply.tracks.map((t) => t.label)),
      actionLabels: merge(
        state.vocab.actionLabels,
        reply.tracks.flatMap((t) => (t.actions ?? []).map((a) => a.label)),
      ),
    };
    set({
      vocab,
      activeTrackLabel: state.activeTrackLabel ?? vocab.trackLabels[0] ?? null,
      activeActionLabel: state.activeActionLabel ?? vocab.actionLabels[0] ?? null,
    });
    const added = reply.segments.length + reply.events.length;
    if (added > 0 || reply.tracks.length > 0) {
      commit({ segments: nextSegments, events: nextEvents, tracks: nextTracks });
    }
    set({
      notice: {
        key: 'screen.video.predicted',
        values: {
          segments: reply.segments.length,
          events: reply.events.length,
          tracks: reply.tracks.length,
          dropped: reply.dropped,
        },
      },
    });
  } catch (err) {
    if (FATAL_HOOK.some((code) => String(err).includes(`Error: ${code}`))) set({ hook: null });
    fail(err);
  } finally {
    set({ work: null });
  }
}

export async function exportAll(formats: VideoExportFormat[]) {
  bindProgress();
  if (!state.folder || state.work || formats.length === 0 || !(await saveNow())) return;
  set({ work: 'export', notice: null, error: null, errorDetail: '', progress: null });
  try {
    const result = await bridge.video.export(state.folder.folderId, formats);
    if (result) set({ exported: result });
  } catch (err) {
    if (!isCancelledError(err)) fail(err);
  } finally {
    set({ work: null, progress: null });
  }
}
