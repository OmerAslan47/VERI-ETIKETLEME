// State of the text NER & relation editor (slot `nlp`). Lives outside components so switching modules keeps
// the open folder, document, undo history, hook connection, and pending autosave intact.
import {
  bridge,
  type RelationDirection,
  type TextDirection,
  type TextExportFormat,
  type TextExportResult,
  type TextFolder,
  type TextHookInfo,
  type TextRelation,
  type TextSpan,
} from '../../bridge.ts';
import type { Key } from '../../i18n/index.ts';
import { registerCloseGuard } from '../../close-guard.ts';
import { nextId } from './ids.ts';
import { buildOffsetTable, cpSlice, type OffsetTable } from './offsets.ts';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error';
export type Vocab = TextFolder['vocab'];
type Snapshot = { direction: TextDirection; spans: TextSpan[]; relations: TextRelation[] };

export type LabelAsk =
  | { kind: 'span'; start: number; end: number; at: [number, number] }
  | { kind: 'relabel-span'; id: string; at: [number, number] }
  | { kind: 'relation'; from: string; to: string; at: [number, number] };

export type State = {
  folder: TextFolder | null;
  index: number;
  text: string | null;
  table: OffsetTable | null;
  charLength: number;
  stamp: number | null;
  direction: TextDirection;
  spans: TextSpan[];
  relations: TextRelation[];
  kept: number;
  reserved: { spans: string[]; relations: string[] };
  readOnly: Key | null;
  selectedSpanId: string | null;
  selectedRelId: string | null;
  hoveredSpanId: string | null;
  /** Span id when the user pressed R to start linking a relation. */
  relationFromId: string | null;
  ask: LabelAsk | null;
  save: SaveState;
  error: Key | null;
  errorDetail: string;
  loading: boolean;
  undo: Snapshot[];
  redo: Snapshot[];
  vocab: Vocab;
  activeLabel: string | null;
  activeRelLabel: string | null;
  wordSnap: boolean;
  hook: TextHookInfo | null;
  work: 'connect' | 'predict' | 'export' | null;
  notice: { key: Key; values: Record<string, number | string> } | null;
  exported: TextExportResult | null;
};

const ERRORS = [
  'TEXT_BAD_REQUEST',
  'TEXT_FOLDER_UNREADABLE',
  'TEXT_NO_FILES',
  'TEXT_UNREADABLE',
  'TEXT_TOO_LARGE',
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

export const errorKey = (err: unknown, fallback = 'TEXT_FAILED') =>
  `screen.text-multimodal.error.${ERRORS.find((code) => String(err).includes(`Error: ${code}`)) ?? fallback}` as Key;

const fail = (err: unknown, fallback?: string) =>
  set({
    error: errorKey(err, fallback),
    errorDetail: /Error: HOOK_(?:ERROR|START_FAILED):([\s\S]*)$/.exec(String(err))?.[1] ?? '',
  });

const readWordSnap = () => {
  try {
    return localStorage.getItem('text.wordSnap') === '1';
  } catch {
    return false;
  }
};

let state: State = {
  folder: null,
  index: 0,
  text: null,
  table: null,
  charLength: 0,
  stamp: null,
  direction: 'auto',
  spans: [],
  relations: [],
  kept: 0,
  reserved: { spans: [], relations: [] },
  readOnly: null,
  selectedSpanId: null,
  selectedRelId: null,
  hoveredSpanId: null,
  relationFromId: null,
  ask: null,
  save: 'saved',
  error: null,
  errorDetail: '',
  loading: false,
  undo: [],
  redo: [],
  vocab: { spans: [], relations: [] },
  activeLabel: null,
  activeRelLabel: null,
  wordSnap: readWordSnap(),
  hook: null,
  work: null,
  notice: null,
  exported: null,
};

const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
};
export const getState = () => state;
export const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

// ---------- Autosave & navigation ----------

let version = 0;
let savedVersion = 0;
let saving: Promise<boolean> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let nav = 0;
let target: number | null = null;
const SAVE_DELAY_MS = 500;
const UNDO_LIMIT = 100;

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveNow(), SAVE_DELAY_MS);
}

async function writeOnce(): Promise<boolean> {
  const { folder, index, stamp, direction, spans, relations } = state;
  if (version === savedVersion || !folder) return true;
  const v = version;
  set({ save: 'saving' });
  try {
    const result = await bridge.textlab.save(folder.folderId, index, { stamp, direction, spans, relations });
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
    set({ save: 'error', error: errorKey(err, 'LABEL_SAVE_FAILED'), errorDetail: '' });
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

const merge = (list: string[], names: string[]) => [...list, ...names.filter((n) => n && !list.includes(n))];

export async function openFolder() {
  if (!(await saveNow())) return;
  set({ loading: true, error: null, errorDetail: '' });
  try {
    const folder = await bridge.textlab.pickFolder();
    if (!folder) return set({ loading: false });
    set({
      folder,
      vocab: folder.vocab,
      activeLabel: folder.vocab.spans[0] ?? null,
      activeRelLabel: folder.vocab.relations[0] ?? null,
      notice: null,
      exported: null,
    });
    await openAt(0, true);
  } catch (err) {
    set({ loading: false, error: errorKey(err, 'TEXT_FOLDER_UNREADABLE'), errorDetail: '' });
  }
}

export async function openAt(index: number, discard = false) {
  const { folder } = state;
  if (!folder || index < 0 || index >= folder.files.length) return;
  target = index;
  set({ loading: true, ask: null, relationFromId: null });
  if (!discard && !(await saveNow())) {
    target = null;
    return set({ loading: false });
  }
  const token = ++nav;
  const reset = {
    index,
    selectedSpanId: null,
    selectedRelId: null,
    hoveredSpanId: null,
    relationFromId: null,
    ask: null,
    undo: [],
    redo: [],
    save: 'saved' as const,
    loading: false,
    notice: null,
  };
  try {
    const opened = await bridge.textlab.open(folder.folderId, index);
    if (token !== nav) return;
    const labels = 'error' in opened.labels ? null : opened.labels;
    const spans = labels?.spans ?? [];
    const relations = labels?.relations ?? [];
    const table = buildOffsetTable(opened.text);
    target = null;
    version = savedVersion = 0;
    const vocab = {
      spans: merge(state.vocab.spans, spans.map((s) => s.label)),
      relations: merge(state.vocab.relations, relations.map((r) => r.label)),
    };
    set({
      ...reset,
      text: opened.text,
      table,
      charLength: opened.charLength,
      stamp: labels?.stamp ?? null,
      direction: labels?.direction ?? 'auto',
      spans,
      relations,
      kept: labels?.kept ?? 0,
      reserved: labels?.reserved ?? { spans: [], relations: [] },
      readOnly: 'error' in opened.labels ? errorKey(`Error: ${opened.labels.error}`, 'LABEL_UNREADABLE') : null,
      error: null,
      errorDetail: '',
      vocab,
      activeLabel: state.activeLabel ?? vocab.spans[0] ?? null,
      activeRelLabel: state.activeRelLabel ?? vocab.relations[0] ?? null,
    });
  } catch (err) {
    if (token !== nav) return;
    const error = errorKey(err, 'TEXT_UNREADABLE');
    target = null;
    version = savedVersion = 0;
    set({
      ...reset,
      text: null,
      table: null,
      charLength: 0,
      stamp: null,
      direction: 'auto',
      spans: [],
      relations: [],
      kept: 0,
      reserved: { spans: [], relations: [] },
      readOnly: error,
      error,
      errorDetail: '',
    });
  }
}

export const step = (delta: number) => openAt((target ?? state.index) + delta);

export async function reload() {
  while (saving) await saving;
  version = savedVersion;
  return openAt(state.index, true);
}

// Save pending edits before closing the window (coordinated with the time-series editor).
registerCloseGuard({
  hasDirty: () => version !== savedVersion && state.save !== 'error',
  saveNow,
});

// ---------- Edits ----------

export const editable = () => !state.readOnly && state.text !== null && state.table !== null && !state.loading;

function commit(
  next: { direction?: TextDirection; spans?: TextSpan[]; relations?: TextRelation[] },
  selection?: { selectedSpanId?: string | null; selectedRelId?: string | null },
) {
  if (!editable()) return;
  const snap: Snapshot = { direction: state.direction, spans: state.spans, relations: state.relations };
  const undo = [...state.undo, snap].slice(-UNDO_LIMIT);
  set({
    direction: next.direction ?? state.direction,
    spans: next.spans ?? state.spans,
    relations: next.relations ?? state.relations,
    ...(selection ?? {}),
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
  const cur: Snapshot = { direction: state.direction, spans: state.spans, relations: state.relations };
  const spanIds = new Set(prev.spans.map((s) => s.id));
  const relIds = new Set(prev.relations.map((r) => r.id));
  set({
    ...prev,
    selectedSpanId: state.selectedSpanId && spanIds.has(state.selectedSpanId) ? state.selectedSpanId : null,
    selectedRelId: state.selectedRelId && relIds.has(state.selectedRelId) ? state.selectedRelId : null,
    relationFromId: null,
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
  const cur: Snapshot = { direction: state.direction, spans: state.spans, relations: state.relations };
  const spanIds = new Set(next.spans.map((s) => s.id));
  const relIds = new Set(next.relations.map((r) => r.id));
  set({
    ...next,
    selectedSpanId: state.selectedSpanId && spanIds.has(state.selectedSpanId) ? state.selectedSpanId : null,
    selectedRelId: state.selectedRelId && relIds.has(state.selectedRelId) ? state.selectedRelId : null,
    relationFromId: null,
    redo: state.redo.slice(0, -1),
    undo: [...state.undo, cur],
    save: 'dirty',
  });
  version++;
  scheduleSave();
}

export function setDirection(direction: TextDirection) {
  if (direction === state.direction || !editable()) return;
  commit({ direction });
}

export function toggleWordSnap() {
  const next = !state.wordSnap;
  try {
    localStorage.setItem('text.wordSnap', next ? '1' : '0');
  } catch {}
  set({ wordSnap: next });
}

export function chooseLabel(label: string) {
  const clean = label.trim();
  if (!clean || clean.length > 256) return;
  set({ activeLabel: clean, vocab: { ...state.vocab, spans: merge(state.vocab.spans, [clean]) } });
}

export function chooseRelLabel(label: string) {
  const clean = label.trim();
  if (!clean || clean.length > 256) return;
  set({ activeRelLabel: clean, vocab: { ...state.vocab, relations: merge(state.vocab.relations, [clean]) } });
}

export function selectSpan(id: string | null) {
  set({ selectedSpanId: id, selectedRelId: null });
}

export function selectRelation(id: string | null) {
  set({ selectedRelId: id, selectedSpanId: null, relationFromId: null });
}

export function setHoveredSpan(id: string | null) {
  if (state.hoveredSpanId !== id) set({ hoveredSpanId: id });
}

export function createSpan(start: number, end: number, label: string) {
  if (!editable() || !state.text || !state.table) return;
  const clean = label.trim();
  if (!clean || clean.length > 256 || end <= start || start < 0 || end > state.charLength) return;
  const id = nextId('s', state.spans, state.reserved.spans);
  const span: TextSpan = {
    id,
    start,
    end,
    label: clean,
    text: cpSlice(state.text, state.table, start, end),
    source: 'manual',
    review: 'accepted',
  };
  chooseLabel(clean);
  commit({ spans: [...state.spans, span] }, { selectedSpanId: id, selectedRelId: null });
}

export function relabelSpan(id: string, label: string) {
  if (!editable()) return;
  const clean = label.trim();
  if (!clean || clean.length > 256) return;
  const existing = state.spans.find((s) => s.id === id);
  if (!existing || existing.label === clean) return;
  chooseLabel(clean);
  commit({ spans: state.spans.map((s) => (s.id === id ? { ...s, label: clean } : s)) });
}

export function deleteSpan(id: string) {
  if (!editable()) return;
  if (!state.spans.some((s) => s.id === id)) return;
  // Deleting a span deletes all its relations in one undo step.
  const spans = state.spans.filter((s) => s.id !== id);
  const relations = state.relations.filter((r) => r.from !== id && r.to !== id);
  set({ relationFromId: state.relationFromId === id ? null : state.relationFromId });
  commit(
    { spans, relations },
    {
      selectedSpanId: state.selectedSpanId === id ? null : state.selectedSpanId,
      selectedRelId: state.selectedRelId && relations.some((r) => r.id === state.selectedRelId) ? state.selectedRelId : null,
    },
  );
}

export function startRelationMode(fromId = state.selectedSpanId) {
  if (!editable()) return;
  if (!fromId || !state.spans.some((s) => s.id === fromId)) return;
  set({ relationFromId: state.relationFromId === fromId ? null : fromId, selectedSpanId: fromId, selectedRelId: null });
}

export function cancelRelationMode() {
  if (state.relationFromId !== null) set({ relationFromId: null });
}

export function createRelation(from: string, to: string, label: string, direction: RelationDirection = 'right') {
  if (!editable()) return false;
  const clean = label.trim();
  if (!clean || clean.length > 256 || from === to) return false;
  if (!state.spans.some((s) => s.id === from) || !state.spans.some((s) => s.id === to)) return false;
  if (state.relations.some((r) => r.from === from && r.to === to && r.label === clean)) {
    set({ relationFromId: null, notice: { key: 'screen.text-multimodal.relDuplicate', values: { label: clean } } });
    return false;
  }
  const id = nextId('r', state.relations, state.reserved.relations);
  const rel: TextRelation = {
    id,
    from,
    to,
    label: clean,
    direction,
    source: 'manual',
    review: 'accepted',
  };
  chooseRelLabel(clean);
  set({ relationFromId: null });
  commit({ relations: [...state.relations, rel] }, { selectedSpanId: null, selectedRelId: id });
  return true;
}

const NEXT_DIR: Record<RelationDirection, RelationDirection> = { right: 'left', left: 'bi', bi: 'right' };

export function flipRelationDirection(id = state.selectedRelId) {
  if (!editable() || !id) return;
  const existing = state.relations.find((r) => r.id === id);
  if (!existing) return;
  const direction = NEXT_DIR[existing.direction];
  commit({ relations: state.relations.map((r) => (r.id === id ? { ...r, direction } : r)) });
}

export function relabelRelation(id: string, label: string) {
  if (!editable()) return;
  const clean = label.trim();
  if (!clean || clean.length > 256) return;
  const existing = state.relations.find((r) => r.id === id);
  if (!existing || existing.label === clean) return;
  if (state.relations.some((r) => r.id !== id && r.from === existing.from && r.to === existing.to && r.label === clean)) {
    set({ notice: { key: 'screen.text-multimodal.relDuplicate', values: { label: clean } } });
    return;
  }
  chooseRelLabel(clean);
  commit({ relations: state.relations.map((r) => (r.id === id ? { ...r, label: clean } : r)) });
}

export function deleteRelation(id: string) {
  if (!editable()) return;
  if (!state.relations.some((r) => r.id === id)) return;
  commit(
    { relations: state.relations.filter((r) => r.id !== id) },
    { selectedRelId: state.selectedRelId === id ? null : state.selectedRelId },
  );
}

export function deleteSelected() {
  if (state.selectedSpanId) deleteSpan(state.selectedSpanId);
  else if (state.selectedRelId) deleteRelation(state.selectedRelId);
}

export function acceptSelected() {
  if (!editable()) return;
  if (state.selectedSpanId) {
    const s = state.spans.find((x) => x.id === state.selectedSpanId);
    if (s?.review === 'pending') commit({ spans: state.spans.map((x) => (x.id === s.id ? { ...x, review: 'accepted' } : x)) });
    return;
  }
  if (state.selectedRelId) {
    const r = state.relations.find((x) => x.id === state.selectedRelId);
    if (r?.review === 'pending') commit({ relations: state.relations.map((x) => (x.id === r.id ? { ...x, review: 'accepted' } : x)) });
  }
}

export function acceptSpan(id: string) {
  if (!editable()) return;
  const s = state.spans.find((x) => x.id === id);
  if (s?.review === 'pending') commit({ spans: state.spans.map((x) => (x.id === id ? { ...x, review: 'accepted' } : x)) });
}

export function acceptRelation(id: string) {
  if (!editable()) return;
  const r = state.relations.find((x) => x.id === id);
  if (r?.review === 'pending') commit({ relations: state.relations.map((x) => (x.id === id ? { ...x, review: 'accepted' } : x)) });
}

export function acceptAll() {
  if (!editable()) return;
  const hasPendingSpan = state.spans.some((s) => s.review === 'pending');
  const hasPendingRel = state.relations.some((r) => r.review === 'pending');
  if (!hasPendingSpan && !hasPendingRel) return;
  commit({
    spans: state.spans.map((s) => ({ ...s, review: 'accepted' })),
    relations: state.relations.map((r) => ({ ...r, review: 'accepted' })),
  });
}

// ---------- Label dialog ----------

export function openAsk(ask: LabelAsk) {
  if (!editable()) return;
  set({ ask });
}

export function cancelAsk() {
  set({ ask: null, relationFromId: null });
}

export function answerAsk(label: string) {
  const ask = state.ask;
  set({ ask: null });
  if (!ask) return;
  if (ask.kind === 'span') createSpan(ask.start, ask.end, label);
  else if (ask.kind === 'relabel-span') relabelSpan(ask.id, label);
  else if (ask.kind === 'relation') createRelation(ask.from, ask.to, label);
}

// ---------- Model hook & export ----------

export async function connectHook(options: { transport: 'http'; url: string } | { transport: 'stdio' }) {
  if (state.work) return;
  set({ work: 'connect', error: null, errorDetail: '', hook: null });
  try {
    const info = await bridge.textlab.connect(options);
    const vocab = {
      spans: merge(state.vocab.spans, info.classes ?? []),
      relations: merge(state.vocab.relations, info.relationClasses ?? []),
    };
    set({
      hook: info,
      vocab,
      activeLabel: state.activeLabel ?? vocab.spans[0] ?? null,
      activeRelLabel: state.activeRelLabel ?? vocab.relations[0] ?? null,
    });
  } catch (err) {
    fail(err);
  } finally {
    set({ work: null });
  }
}

export async function disconnectHook() {
  await bridge.textlab.disconnect();
  set({ hook: null });
}

export async function predict() {
  const { folder, index } = state;
  if (!folder || !state.hook || !editable() || state.work) return;
  set({ work: 'predict', notice: null, error: null, errorDetail: '' });
  try {
    const reply = await bridge.textlab.predict(folder.folderId, index, {
      labels: state.vocab.spans,
      relationLabels: state.vocab.relations,
    });
    if (state.folder?.folderId !== folder.folderId || state.index !== index) return;

    // Remap incoming local hook ids to stable unique document ids s<n>/r<n>.
    const nextSpans = [...state.spans];
    const idMap = new Map<string, string>();
    for (const s of reply.spans) {
      const id = nextId('s', nextSpans, state.reserved.spans);
      idMap.set(s.id, id);
      nextSpans.push({ ...s, id, source: 'auto', review: 'pending' });
    }

    const nextRels = [...state.relations];
    const existingTriples = new Set(nextRels.map((r) => `${r.from}\0${r.to}\0${r.label}`));
    let addedRels = 0;
    for (const r of reply.relations) {
      const from = idMap.get(r.from);
      const to = idMap.get(r.to);
      if (!from || !to || from === to) continue;
      const key = `${from}\0${to}\0${r.label}`;
      if (existingTriples.has(key)) continue;
      existingTriples.add(key);
      const id = nextId('r', nextRels, state.reserved.relations);
      nextRels.push({ ...r, id, from, to, source: 'auto', review: 'pending' });
      addedRels++;
    }

    const vocab = {
      spans: merge(state.vocab.spans, reply.spans.map((s) => s.label)),
      relations: merge(state.vocab.relations, reply.relations.map((r) => r.label)),
    };
    set({ vocab });
    if (reply.spans.length > 0 || addedRels > 0) {
      commit({ spans: nextSpans, relations: nextRels });
    }
    set({
      notice: {
        key: 'screen.text-multimodal.predicted',
        values: { spans: reply.spans.length, relations: addedRels, dropped: reply.dropped },
      },
    });
  } catch (err) {
    // Backend tears down the handle on transport/protocol failures; clear connected state here too.
    if (FATAL_HOOK.some((code) => String(err).includes(`Error: ${code}`))) set({ hook: null });
    fail(err);
  } finally {
    set({ work: null });
  }
}

export async function exportAll(formats: TextExportFormat[]) {
  if (!state.folder || state.work || formats.length === 0 || !(await saveNow())) return;
  set({ work: 'export', notice: null, error: null, errorDetail: '' });
  try {
    const result = await bridge.textlab.export(state.folder.folderId, formats);
    if (result) set({ exported: result });
  } catch (err) {
    fail(err);
  } finally {
    set({ work: null });
  }
}
