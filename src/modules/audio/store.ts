// State of the audio editor. It lives outside the components, so leaving the screen keeps the open folder, the file,
// the undo history and a pending save (which still runs). The <audio> element is the only clock: the timeline draws
// the playhead from its currentTime.
import {
  bridge, type AudioExportResult, type AudioFolder, type AudioHookInfo, type AudioLane, type AudioPeaks, type AudioRegion,
  type OpenedAudio,
} from '../../bridge.ts';
import type { Key } from '../../i18n/index.ts';
import { freeSegments, splitRegion, type Row } from './timeline.ts';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error';
export type Vocab = AudioFolder['vocab'];
type Snapshot = { regions: AudioRegion[]; scene: string };

export type State = {
  folder: AudioFolder | null;
  index: number;
  media: OpenedAudio['media'] | null;
  /** Label file modification time when read (null: no file); a save is refused if the file changed since. */
  stamp: number | null;
  scene: string;
  regions: AudioRegion[];
  kept: number;
  /** Why the file cannot be edited (unreadable label file or sound). */
  readOnly: Key | null;
  selected: string | null;
  save: SaveState;
  error: Key | null;
  /** The hook's own message after HOOK_ERROR or HOOK_START_FAILED. */
  errorDetail: string;
  loading: boolean;
  undo: Snapshot[];
  redo: Snapshot[];
  /** Pick lists: the folder's labels plus the ones added here. */
  vocab: Vocab;
  /** The label a new region gets. */
  active: Row | null;
  peaks: AudioPeaks | null;
  peaksFailed: boolean;
  hook: AudioHookInfo | null;
  work: 'segment' | 'predict' | 'export' | 'connect' | null;
  /** Result of the last segment, pre-label or export run. */
  notice: { key: Key; values: Record<string, number | string> } | null;
  exported: AudioExportResult | null;
};

const ERRORS = [
  'AUDIO_BAD_REQUEST', 'AUDIO_FOLDER_UNREADABLE', 'AUDIO_NO_FILES', 'AUDIO_UNREADABLE', 'FFMPEG_NOT_FOUND', 'LABEL_INVALID',
  'LABEL_UNREADABLE', 'LABEL_CONFLICT', 'LABEL_SAVE_FAILED', 'HOOK_UNREACHABLE', 'HOOK_INVALID_RESPONSE', 'HOOK_ERROR',
  'HOOK_START_FAILED', 'HOOK_URL_INVALID',
];
// IPC errors arrive as "Error invoking remote method …: Error: CODE".
export const errorKey = (err: unknown, fallback = 'AUDIO_FAILED') =>
  `screen.audio.error.${ERRORS.find((code) => String(err).includes(`Error: ${code}`)) ?? fallback}` as Key;
const isAbort = (err: unknown) => String(err).includes('AbortError');
/** Shows an error with the hook's message, if it sent one. */
const fail = (err: unknown, fallback?: string) =>
  set({ error: errorKey(err, fallback), errorDetail: /Error: HOOK_(?:ERROR|START_FAILED):([\s\S]*)$/.exec(String(err))?.[1] ?? '' });

const emptyVocab = (): Vocab => ({ speech: [], event: [], scene: [], emotion: [], tags: [] });
let state: State = {
  folder: null, index: 0, media: null, stamp: null, scene: '', regions: [], kept: 0, readOnly: null, selected: null,
  save: 'saved', error: null, errorDetail: '', loading: false, undo: [], redo: [], vocab: emptyVocab(), active: null, peaks: null,
  peaksFailed: false, hook: null, work: null, notice: null, exported: null,
};
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
};
export const getState = () => state;
export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

// ---------- Player ----------

/** Plays the open file from veri-media: (byte ranges); pitch is kept at every speed. */
export const player = new Audio();
player.preload = 'auto';
player.preservesPitch = true;
let stopAt: number | null = null; // end of the region being played
let rewindSec = Number(localStorage.getItem('audio.rewind') ?? '0') || 0;
export const getRewind = () => rewindSec;
export function setRewind(sec: number) {
  rewindSec = sec;
  localStorage.setItem('audio.rewind', String(sec));
}
/** Called every frame while playing (by the timeline): stops at the end of a played region. */
export function tick() {
  if (stopAt !== null && player.currentTime >= stopAt) {
    player.pause();
    player.currentTime = stopAt;
    stopAt = null;
  }
}
export function togglePlay() {
  if (!state.media) return;
  if (!player.paused) return player.pause();
  stopAt = null;
  // Transcription players step back a little on resume so the last words are heard again.
  if (rewindSec > 0) player.currentTime = Math.max(0, player.currentTime - rewindSec);
  void player.play().catch(() => {});
}
export function playRange(start: number, end: number) {
  if (!state.media) return;
  player.currentTime = start;
  stopAt = end;
  void player.play().catch(() => {});
}
export function seek(t: number) {
  if (!state.media) return;
  stopAt = null;
  player.currentTime = Math.min(Math.max(0, t), state.media.durationSec);
}
export const playSelected = () => {
  const r = selectedRegion();
  if (r) playRange(r.start, r.end);
};

// ---------- Open and save ----------

let version = 0; // bumped by every edit
let savedVersion = 0;
let saving: Promise<boolean> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let nav = 0; // the latest file request; older answers are dropped
let target: number | null = null; // the file being opened, so A/D pressed again moves on from it
const SAVE_DELAY_MS = 500;
const UNDO_LIMIT = 100;

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveNow(), SAVE_DELAY_MS);
}

async function writeOnce(): Promise<boolean> {
  const { folder, index, stamp, scene, regions } = state;
  if (version === savedVersion || !folder) return true;
  const v = version;
  set({ save: 'saving' });
  try {
    const result = await bridge.saveAudioLabels(folder.id, index, { stamp, scene, regions });
    savedVersion = v;
    const files = folder.files.map((f, i) => (i === index ? { ...f, labeled: result.stamp !== null } : f));
    set({ stamp: result.stamp, folder: { ...folder, files }, save: version === v ? 'saved' : 'dirty', error: null });
    return true;
  } catch (err) {
    set({ save: 'error', error: errorKey(err, 'LABEL_SAVE_FAILED') });
    return false;
  }
}

/** Saves pending edits now, one save at a time, until none are left. False when a save failed. */
export async function saveNow(): Promise<boolean> {
  clearTimeout(saveTimer);
  while (saving) await saving;
  saving = (async () => {
    while (version !== savedVersion && state.folder) if (!(await writeOnce())) return false;
    return true;
  })();
  try {
    return await saving;
  } finally {
    saving = null;
  }
}

/** Adds names to a pick list, keeping its order. */
const merge = (list: string[], names: string[]) => [...list, ...names.filter((n) => n && !list.includes(n))];

export async function openFolder() {
  if (!(await saveNow())) return;
  set({ loading: true, error: null });
  try {
    const folder = await bridge.pickAudioFolder();
    if (!folder) return set({ loading: false });
    set({ folder, vocab: folder.vocab, active: null, notice: null, exported: null });
    await openAt(0, true);
  } catch (err) {
    set({ loading: false, error: errorKey(err, 'AUDIO_FOLDER_UNREADABLE') });
  }
}

/** Opens file `index` after saving the current one; `discard` skips that save (reload, new folder). */
export async function openAt(index: number, discard = false) {
  const { folder } = state;
  if (!folder || index < 0 || index >= folder.files.length) return;
  target = index;
  set({ loading: true });
  if (!discard && !(await saveNow())) {
    target = null;
    return set({ loading: false });
  }
  const token = ++nav;
  player.pause();
  stopAt = null;
  const reset = { index, selected: null, undo: [], redo: [], save: 'saved' as const, loading: false, peaks: null, peaksFailed: false, notice: null };
  try {
    const opened = await bridge.openAudio(folder.id, index);
    if (token !== nav) return;
    const labels = 'error' in opened.labels ? null : opened.labels;
    const regions = labels?.regions ?? [];
    target = null;
    version = savedVersion = 0;
    player.src = opened.url;
    const vocab = { ...state.vocab };
    for (const lane of ['speech', 'event'] as const) vocab[lane] = merge(vocab[lane], regions.filter((r) => r.lane === lane).map((r) => r.label));
    set({
      ...reset, media: opened.media, stamp: labels?.stamp ?? null, scene: labels?.scene ?? '', regions, kept: labels?.kept ?? 0,
      readOnly: 'error' in opened.labels ? errorKey(`Error: ${opened.labels.error}`, 'LABEL_UNREADABLE') : null, error: null,
      vocab: { ...vocab, scene: merge(vocab.scene, labels?.scene ? [labels.scene] : []) },
    });
    void loadPeaks(token);
  } catch (err) {
    if (token !== nav) return;
    // The file stays selected (so A/D can skip it) but cannot be played or edited.
    const error = errorKey(err, 'AUDIO_UNREADABLE');
    target = null;
    version = savedVersion = 0;
    player.removeAttribute('src');
    set({ ...reset, media: null, stamp: null, scene: '', regions: [], kept: 0, readOnly: error, error });
  }
}

async function loadPeaks(token: number) {
  const { folder, index } = state;
  if (!folder) return;
  try {
    const peaks = await bridge.audioPeaks(folder.id, index);
    if (token === nav) set({ peaks });
  } catch (err) {
    if (token === nav && !isAbort(err)) set({ peaksFailed: true });
  }
}

/** The previous (-1) or next (+1) file, counted from the one being opened if a load is still running. */
export const step = (delta: number) => openAt((target ?? state.index) + delta);

/** Drops unsaved edits and reads the file again (after a save still running). */
export async function reload() {
  while (saving) await saving;
  version = savedVersion;
  return openAt(state.index, true);
}

// Closing the window saves pending edits first, then closes it. After a failed save the next close discards them.
addEventListener('beforeunload', (e) => {
  if (version === savedVersion || state.save === 'error') return;
  e.preventDefault();
  e.returnValue = false; // Electron cancels the close without asking
  void saveNow().then((ok) => ok && close());
});

// ---------- Edits ----------

export const editable = () => !state.readOnly && !!state.media && !state.loading;
export const selectedRegion = () => state.regions.find((r) => r.id === state.selected) ?? null;

/** Replaces regions and scene as one undoable step. */
export function commit(regions: AudioRegion[], scene = state.scene, selected = state.selected) {
  if (!editable()) return;
  const undo = [...state.undo, { regions: state.regions, scene: state.scene }].slice(-UNDO_LIMIT);
  set({ regions, scene, selected, undo, redo: [], save: 'dirty' });
  version++;
  scheduleSave();
}

export function undo() {
  const prev = state.undo.at(-1);
  if (!prev || !editable()) return;
  set({ ...prev, undo: state.undo.slice(0, -1), redo: [...state.redo, { regions: state.regions, scene: state.scene }], save: 'dirty' });
  version++;
  scheduleSave();
}

export function redo() {
  const next = state.redo.at(-1);
  if (!next || !editable()) return;
  set({ ...next, redo: state.redo.slice(0, -1), undo: [...state.undo, { regions: state.regions, scene: state.scene }], save: 'dirty' });
  version++;
  scheduleSave();
}

function newId() {
  const used = new Set(state.regions.map((r) => r.id));
  let id = '';
  do id = crypto.randomUUID().slice(0, 8);
  while (used.has(id));
  return id;
}

const blank = { text: '', emotion: '', tags: [] as string[], source: 'manual' as const, review: 'accepted' as const };

/** A new region on `row` (default: the active label; with none, the first speaker or SPEAKER_00). */
export function addRegion(start: number, end: number, row = state.active) {
  const media = state.media;
  if (!media || end - start < 0.01) return;
  const use = row ?? (state.vocab.speech[0] ? { lane: 'speech' as const, label: state.vocab.speech[0] } : { lane: 'speech' as const, label: 'SPEAKER_00' });
  const r: AudioRegion = { id: newId(), lane: use.lane, label: use.label, start: round(start), end: round(Math.min(end, media.durationSec)), ...blank };
  chooseLabel(use.lane, use.label);
  commit([...state.regions, r], state.scene, r.id);
}

const round = (t: number) => Math.round(Math.max(0, t) * 1000) / 1000;

/** Changes one region (times are kept inside the file and at least 10 ms long). */
export function updateRegion(id: string, patch: Partial<AudioRegion>) {
  const media = state.media;
  if (!media) return;
  const regions = state.regions.map((r) => {
    if (r.id !== id) return r;
    const next = { ...r, ...patch };
    next.start = round(Math.min(next.start, media.durationSec - 0.01));
    next.end = round(Math.min(Math.max(next.end, next.start + 0.01), media.durationSec));
    return next;
  });
  commit(regions);
}

export function deleteSelected() {
  if (state.selected) commit(state.regions.filter((r) => r.id !== state.selected), state.scene, null);
}

/** S: splits the selected region (or the one under the playhead on the active row) at the playhead. */
export function splitAtPlayhead() {
  const t = player.currentTime;
  const r = selectedRegion() ?? state.regions.find((x) => x.lane === state.active?.lane && x.label === state.active.label && x.start < t && t < x.end);
  const parts = r && splitRegion(r, t, newId());
  if (!r || !parts) return;
  commit(state.regions.flatMap((x) => (x.id === r.id ? parts : [x])), state.scene, parts[1].id);
}

export const select = (selected: string | null) => set({ selected });

export function accept(id: string) {
  updateRegion(id, { review: 'accepted' });
}

export function acceptAll() {
  if (state.regions.some((r) => r.review === 'pending')) commit(state.regions.map((r) => ({ ...r, review: 'accepted' as const })));
}

export const setScene = (scene: string) => {
  const name = scene.trim();
  if (name !== state.scene) commit(state.regions, name);
  if (name) set({ vocab: { ...state.vocab, scene: merge(state.vocab.scene, [name]) } });
};

/** Makes a label active; with a region selected on the same lane, relabels it too (1–9 keys). */
export function chooseLabel(lane: AudioLane, label: string) {
  set({ active: { lane, label }, vocab: { ...state.vocab, [lane]: merge(state.vocab[lane], [label]) } });
}

export function relabelSelected(label: string) {
  const r = selectedRegion();
  if (r && r.label !== label) updateRegion(r.id, { label });
}

/** Renames a label in this file; renaming onto an existing label merges the two (speaker merge). */
export function renameLabel(lane: AudioLane, from: string, to: string) {
  const name = to.trim();
  if (!name || name === from) return;
  commit(state.regions.map((r) => (r.lane === lane && r.label === from ? { ...r, label: name } : r)));
  set({ vocab: { ...state.vocab, [lane]: merge(state.vocab[lane], [name]) }, active: { lane, label: name } });
}

export function addVocab(kind: 'emotion' | 'tags', names: string[]) {
  set({ vocab: { ...state.vocab, [kind]: merge(state.vocab[kind], names) } });
}

// ---------- Pre-segmentation, model hook, export ----------

/** Sound between silences becomes pending speech regions on the active speaker (not where speech is already marked). */
export async function segment(noiseDb: number, minSilenceSec: number) {
  const { folder, index, media } = state;
  if (!folder || !media || !editable() || state.work) return;
  set({ work: 'segment', notice: null });
  try {
    const found = await bridge.segmentAudio(folder.id, index, { noiseDb, minSilenceSec });
    if (state.folder?.id !== folder.id || state.index !== index) return;
    const free = freeSegments(found, state.regions);
    const label = state.active?.lane === 'speech' ? state.active.label : (state.vocab.speech[0] ?? 'SPEAKER_00');
    const added = free.map((s) => ({ id: newId(), lane: 'speech' as const, label, start: s.start, end: s.end, ...blank, source: 'auto' as const, review: 'pending' as const }));
    if (added.length) {
      chooseLabel('speech', label);
      commit([...state.regions, ...added]);
    }
    set({ notice: { key: 'screen.audio.segmented', values: { found: found.length, added: added.length } } });
  } catch (err) {
    fail(err);
  } finally {
    set({ work: null });
  }
}

export async function connectHook(options: { transport: 'http'; url: string } | { transport: 'stdio' }) {
  if (state.work) return;
  set({ work: 'connect', error: null, errorDetail: '', hook: null });
  try {
    set({ hook: await bridge.connectAudioHook(options) });
  } catch (err) {
    fail(err);
  } finally {
    set({ work: null });
  }
}

export async function disconnectHook() {
  await bridge.disconnectAudioHook();
  set({ hook: null });
}

/** Runs the connected model hook on this file; its regions arrive as pending pre-labels. */
export async function predict() {
  const { folder, index } = state;
  if (!folder || !state.hook || !editable() || state.work) return;
  set({ work: 'predict', notice: null, error: null, errorDetail: '' });
  try {
    const reply = await bridge.predictAudio(folder.id, index);
    if (state.folder?.id !== folder.id || state.index !== index) return;
    const added = reply.regions.map((r) => ({ ...r, id: newId() }));
    const vocab = { ...state.vocab };
    for (const lane of ['speech', 'event'] as const) vocab[lane] = merge(vocab[lane], added.filter((r) => r.lane === lane).map((r) => r.label));
    set({ vocab: { ...vocab, scene: merge(vocab.scene, reply.scene ? [reply.scene] : []) } });
    // A scene from the model fills an empty scene only; one the annotator chose stays.
    commit([...state.regions, ...added], state.scene || reply.scene);
    set({ notice: { key: 'screen.audio.predicted', values: { added: added.length, dropped: reply.dropped } } });
  } catch (err) {
    fail(err);
  } finally {
    set({ work: null });
  }
}

export async function exportAll() {
  if (!state.folder || state.work || !(await saveNow())) return;
  set({ work: 'export', notice: null, error: null });
  try {
    const result = await bridge.exportAudioLabels();
    if (result) set({ exported: result });
  } catch (err) {
    fail(err);
  } finally {
    set({ work: null });
  }
}
