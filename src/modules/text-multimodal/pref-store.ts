// State of the Preference / RLHF data editor (slot `preference`). Lives outside components so switching tabs or
// modules preserves the open dataset, current item, undo history, hook connection, and pending autosave.
import {
  bridge,
  type OpenedPrefItem,
  type PrefCandidate,
  type PrefChatMessage,
  type PrefExportFormat,
  type PrefExportResult,
  type PrefHookInfo,
  type PrefItemLabel,
  type PrefItemSummary,
  type PrefRankEntry,
  type PrefSession,
  type PrefSuggestion,
} from '../../bridge.ts';
import type { Key } from '../../i18n/index.ts';
import { registerCloseGuard } from '../../close-guard.ts';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error';
export type SidePanelTab = 'items' | 'hook' | 'export';

export const SUGGESTED_TAGS = [
  'hallucination',
  'incomplete',
  'instruction_violation',
  'formatting',
  'safety',
  'verbosity',
  'off_topic',
] as const;

export const ALL_EXPORT_FORMATS: PrefExportFormat[] = [
  'trl-dpo',
  'trl-dpo-chat',
  'trl-kto',
  'trl-reward',
  'openai-dpo',
  'helpsteer2',
  'sft',
];

const AUTOSAVE_MS = 500;
const MAX_UNDO = 100;
const TYPING_COALESCE_MS = 1000;
const LS_RAW_KEY = 'pref.rawMode';

type Snapshot = {
  decision: string | null;
  winnerId: string | null;
  strength: number | null;
  ranking: PrefRankEntry[];
  ratings: Record<string, Record<string, number>>;
  tags: string[];
  rationale: string;
  editedResponse: string | null;
  source: 'manual' | 'auto';
  review: 'accepted' | 'pending';
  blindRevealed: boolean;
  suggestion: PrefSuggestion | null;
};

export interface PrefState {
  session: PrefSession | null;
  items: PrefItemSummary[];
  labeledCount: number;
  index: number;
  loadingItem: boolean;
  itemId: string;
  prompt: string | PrefChatMessage[];
  candidates: PrefCandidate[];
  canonicalIds: string[];
  displayOrder: string[];
  // Current item editable fields
  decision: string | null;
  winnerId: string | null;
  strength: number | null;
  ranking: PrefRankEntry[];
  ratings: Record<string, Record<string, number>>;
  tags: string[];
  rationale: string;
  editedResponse: string | null;
  source: 'manual' | 'auto';
  review: 'accepted' | 'pending';
  blindRevealed: boolean;
  suggestion: PrefSuggestion | null;
  // Persistence & safety
  stamp: string | null;
  save: SaveState;
  saveError: Key | null;
  readOnly: Key | null;
  conflict: boolean;
  banner: { key: Key; detail?: string } | null;
  // UI toggles
  rawMode: boolean;
  showAspects: boolean;
  showRubric: boolean;
  showEditDrawer: boolean;
  editPreview: boolean;
  showSidePanel: boolean;
  sideTab: SidePanelTab;
  // Rubric & aspects
  aspects: string[];
  rubricName: string | null;
  rubricText: string | null;
  // Undo / Redo
  canUndo: boolean;
  canRedo: boolean;
  // Hook
  hookTransport: 'http' | 'stdio';
  hookUrl: string;
  hookScriptName: string;
  hookPythonName: string;
  hookInfo: PrefHookInfo | null;
  hookBusy: boolean;
  hookError: { key: Key; detail?: string } | null;
  // Export
  exportFormats: PrefExportFormat[];
  exportBusy: boolean;
  exportResult: PrefExportResult | null;
  exportError: { key: Key; detail?: string } | null;
}

const KNOWN_ERRORS = new Set<string>([
  'PREF_BAD_REQUEST',
  'PREF_UNREADABLE',
  'PREF_INVALID',
  'PREF_NO_RECORDS',
  'RUBRIC_TOO_LARGE',
  'RUBRIC_UNREADABLE',
  'LABEL_INVALID',
  'LABEL_UNREADABLE',
  'LABEL_CONFLICT',
  'LABEL_SAVE_FAILED',
  'HOOK_UNREACHABLE',
  'HOOK_INVALID_RESPONSE',
  'HOOK_ERROR',
  'HOOK_START_FAILED',
  'HOOK_URL_INVALID',
  'PREF_FAILED',
]);

const FATAL_HOOK_CODES = new Set(['HOOK_UNREACHABLE', 'HOOK_START_FAILED', 'HOOK_INVALID_RESPONSE']);

function parseError(err: unknown): { code: string; key: Key; detail?: string } {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const m = /Error:\s*([A-Z0-9_]+)(?::(.*))?$/.exec(msg) ?? /^([A-Z0-9_]+)(?::(.*))?$/.exec(msg);
  const code = m && KNOWN_ERRORS.has(m[1]) ? m[1] : 'PREF_FAILED';
  const detail = m?.[2]?.trim() || undefined;
  return {
    code,
    key: `screen.text-multimodal.pref.error.${code}` as Key,
    detail,
  };
}

function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === '1' || raw === 'true';
  } catch {
    return fallback;
  }
}

function writeStoredBool(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {}
}

function cloneSnapshot(s: Snapshot): Snapshot {
  return {
    decision: s.decision,
    winnerId: s.winnerId,
    strength: s.strength,
    ranking: s.ranking.map((r) => ({ ...r })),
    ratings: Object.fromEntries(Object.entries(s.ratings).map(([k, v]) => [k, { ...v }])),
    tags: [...s.tags],
    rationale: s.rationale,
    editedResponse: s.editedResponse,
    source: s.source,
    review: s.review,
    blindRevealed: s.blindRevealed,
    suggestion: s.suggestion ? { ...s.suggestion } : null,
  };
}

function takeSnapshot(st: PrefState): Snapshot {
  return cloneSnapshot({
    decision: st.decision,
    winnerId: st.winnerId,
    strength: st.strength,
    ranking: st.ranking,
    ratings: st.ratings,
    tags: st.tags,
    rationale: st.rationale,
    editedResponse: st.editedResponse,
    source: st.source,
    review: st.review,
    blindRevealed: st.blindRevealed,
    suggestion: st.suggestion,
  });
}

function isDecidedFields(decision: string | null, ranking: PrefRankEntry[]): boolean {
  return decision !== null || ranking.length > 0;
}

function isNonEmptyFields(st: PrefState): boolean {
  return (
    st.decision !== null ||
    st.winnerId !== null ||
    st.ranking.length > 0 ||
    Object.keys(st.ratings).length > 0 ||
    st.tags.length > 0 ||
    st.rationale.trim() !== '' ||
    (st.editedResponse !== null && st.editedResponse.trim() !== '') ||
    st.suggestion !== null
  );
}

function buildPatch(st: PrefState): PrefItemLabel | null {
  if (!isNonEmptyFields(st)) return null;
  return {
    displayOrder: [...st.displayOrder],
    blindRevealed: st.blindRevealed || isDecidedFields(st.decision, st.ranking),
    decision: st.decision,
    winnerId: st.winnerId,
    strength: st.strength,
    ranking: st.ranking.map((r) => ({ ...r })),
    ratings: Object.fromEntries(Object.entries(st.ratings).map(([k, v]) => [k, { ...v }])),
    tags: [...st.tags],
    rationale: st.rationale,
    editedResponse: st.editedResponse,
    source: st.source,
    review: st.review,
    updatedAt: new Date().toISOString(),
    ...(st.suggestion ? { suggestion: st.suggestion } : {}),
  };
}

/** Recomputes compact 1-based ranks preserving ties and updates decision/winnerId for 3+ candidate rankings. */
function deriveRankingOutcome(ranking: PrefRankEntry[]): {
  ranking: PrefRankEntry[];
  decision: string | null;
  winnerId: string | null;
} {
  if (ranking.length === 0) return { ranking: [], decision: null, winnerId: null };
  // Compact ranks while preserving tie groups in list order
  const out: PrefRankEntry[] = [];
  let prevOrigRank: number | null = null;
  let compact = 0;
  for (const r of ranking) {
    if (prevOrigRank === null || r.rank !== prevOrigRank) compact++;
    prevOrigRank = r.rank;
    out.push({ id: r.id, rank: compact, bad: r.bad });
  }
  if (out.every((r) => r.bad)) {
    return { ranking: out, decision: 'both_bad', winnerId: null };
  }
  const nonBad = out.filter((r) => !r.bad);
  const minRank = Math.min(...nonBad.map((r) => r.rank));
  const winners = nonBad.filter((r) => r.rank === minRank);
  if (winners.length === 1) {
    return { ranking: out, decision: winners[0].id, winnerId: winners[0].id };
  }
  return { ranking: out, decision: 'tie', winnerId: null };
}

let state: PrefState = {
  session: null,
  items: [],
  labeledCount: 0,
  index: 0,
  loadingItem: false,
  itemId: '',
  prompt: '',
  candidates: [],
  canonicalIds: [],
  displayOrder: [],
  decision: null,
  winnerId: null,
  strength: null,
  ranking: [],
  ratings: {},
  tags: [],
  rationale: '',
  editedResponse: null,
  source: 'manual',
  review: 'accepted',
  blindRevealed: false,
  suggestion: null,
  stamp: null,
  save: 'saved',
  saveError: null,
  readOnly: null,
  conflict: false,
  banner: null,
  rawMode: readStoredBool(LS_RAW_KEY, false),
  showAspects: false,
  showRubric: false,
  showEditDrawer: false,
  editPreview: false,
  showSidePanel: false,
  sideTab: 'items',
  aspects: ['helpfulness', 'correctness', 'coherence', 'complexity', 'verbosity'],
  rubricName: null,
  rubricText: null,
  canUndo: false,
  canRedo: false,
  hookTransport: 'http',
  hookUrl: 'http://127.0.0.1:8765',
  hookScriptName: '',
  hookPythonName: '',
  hookInfo: null,
  hookBusy: false,
  hookError: null,
  exportFormats: [...ALL_EXPORT_FORMATS],
  exportBusy: false,
  exportResult: null,
  exportError: null,
};

let undoStack: Snapshot[] = [];
let redoStack: Snapshot[] = [];
let lastTypingAt = 0;
let lastTypingField: 'rationale' | 'editedResponse' | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let activeSave: Promise<boolean> | null = null;
let needSaveAgain = false;
let openSeq = 0;

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

function setState(patch: Partial<PrefState>) {
  state = { ...state, ...patch };
  emit();
}

export function getPrefState(): PrefState {
  return state;
}

export function subscribePref(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function clearSaveTimer() {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
}

function scheduleSave() {
  if (state.readOnly || !state.session) return;
  clearSaveTimer();
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void saveNow();
  }, AUTOSAVE_MS);
}

function applySnapshot(snap: Snapshot) {
  setState({
    decision: snap.decision,
    winnerId: snap.winnerId,
    strength: snap.strength,
    ranking: snap.ranking.map((r) => ({ ...r })),
    ratings: Object.fromEntries(Object.entries(snap.ratings).map(([k, v]) => [k, { ...v }])),
    tags: [...snap.tags],
    rationale: snap.rationale,
    editedResponse: snap.editedResponse,
    source: snap.source,
    review: snap.review,
    blindRevealed: snap.blindRevealed,
    suggestion: snap.suggestion ? { ...snap.suggestion } : null,
    save: state.readOnly ? 'saved' : 'dirty',
    saveError: null,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
  });
  scheduleSave();
}

function pushUndo(coalesceField: 'rationale' | 'editedResponse' | null = null) {
  const now = Date.now();
  if (coalesceField && coalesceField === lastTypingField && now - lastTypingAt < TYPING_COALESCE_MS && undoStack.length > 0) {
    lastTypingAt = now;
    return;
  }
  lastTypingField = coalesceField;
  lastTypingAt = now;
  undoStack.push(takeSnapshot(state));
  if (undoStack.length > MAX_UNDO) undoStack.shift();
  redoStack = [];
}

function mutate(patch: Partial<PrefState>, coalesceField: 'rationale' | 'editedResponse' | null = null) {
  if (state.readOnly || !state.session || state.loadingItem) return;
  pushUndo(coalesceField);
  const nextDecision = patch.decision !== undefined ? patch.decision : state.decision;
  const nextRanking = patch.ranking !== undefined ? patch.ranking : state.ranking;
  const revealed = state.blindRevealed || isDecidedFields(nextDecision, nextRanking);
  setState({
    ...patch,
    blindRevealed: patch.blindRevealed !== undefined ? patch.blindRevealed : revealed,
    save: 'dirty',
    saveError: null,
    conflict: false,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
  });
  scheduleSave();
}

export async function saveNow(): Promise<boolean> {
  clearSaveTimer();
  if (!state.session || state.readOnly) return true;
  if (state.save === 'saved') return true;
  if (activeSave) {
    needSaveAgain = true;
    return activeSave;
  }

  const run = async (): Promise<boolean> => {
    const sess = state.session;
    if (!sess || state.readOnly) return true;
    const itemIndex = state.index;
    const itemId = state.itemId;
    const stamp = state.stamp;
    const patch = buildPatch(state);
    setState({ save: 'saving', saveError: null });
    try {
      const res = await bridge.pref.save(sess.sessionId, itemIndex, itemId, stamp, patch);
      // Update summary item status in sidebar without rebuilding unchanged entries
      const nextItems = state.items.slice();
      const prevSummary = nextItems[itemIndex];
      let nextLabeledCount = state.labeledCount;
      if (prevSummary && prevSummary.itemId === itemId) {
        const wasCounted = prevSummary.labeled && !prevSummary.pending;
        const nowCounted = res.labeled && !res.pending;
        if (wasCounted !== nowCounted) nextLabeledCount += nowCounted ? 1 : -1;
        nextItems[itemIndex] = { ...prevSummary, labeled: res.labeled, pending: res.pending };
      }
      setState({
        stamp: res.stamp,
        items: nextItems,
        labeledCount: nextLabeledCount,
        save: needSaveAgain ? 'dirty' : 'saved',
        saveError: null,
        conflict: false,
      });
      return true;
    } catch (err) {
      const parsed = parseError(err);
      needSaveAgain = false;
      setState({
        save: 'error',
        saveError: parsed.key,
        conflict: parsed.code === 'LABEL_CONFLICT',
        readOnly: parsed.code === 'LABEL_INVALID' ? parsed.key : state.readOnly,
      });
      return false;
    } finally {
      activeSave = null;
      if (needSaveAgain && state.session && !state.readOnly) {
        needSaveAgain = false;
        void saveNow();
      }
    }
  };

  activeSave = run();
  return activeSave;
}

registerCloseGuard({
  hasDirty: () => Boolean(state.session && !state.readOnly && (state.save === 'dirty' || state.save === 'saving')),
  saveNow,
});

function loadOpenedItem(opened: OpenedPrefItem) {
  const lbl = opened.label;
  undoStack = [];
  redoStack = [];
  lastTypingField = null;
  const decision = lbl?.decision ?? null;
  const ranking = lbl?.ranking ? lbl.ranking.map((r) => ({ ...r })) : [];
  setState({
    index: opened.index,
    loadingItem: false,
    itemId: opened.itemId,
    prompt: opened.prompt,
    candidates: opened.candidates,
    canonicalIds: opened.canonicalIds,
    displayOrder: opened.displayOrder,
    decision,
    winnerId: lbl?.winnerId ?? null,
    strength: lbl?.strength ?? null,
    ranking,
    ratings: lbl?.ratings ? Object.fromEntries(Object.entries(lbl.ratings).map(([k, v]) => [k, { ...v }])) : {},
    tags: lbl?.tags ? [...lbl.tags] : [],
    rationale: lbl?.rationale ?? '',
    editedResponse: lbl?.editedResponse ?? null,
    source: lbl?.source ?? 'manual',
    review: lbl?.review ?? 'accepted',
    blindRevealed: lbl?.blindRevealed ?? isDecidedFields(decision, ranking),
    suggestion: lbl?.suggestion ?? null,
    stamp: opened.stamp,
    save: 'saved',
    saveError: null,
    conflict: false,
    canUndo: false,
    canRedo: false,
  });
}

export async function openItem(index: number): Promise<boolean> {
  const sess = state.session;
  if (!sess) return false;
  const clamped = Math.max(0, Math.min(sess.count - 1, index));
  if (state.save === 'dirty' || state.save === 'saving') {
    const ok = await saveNow();
    if (!ok) return false;
  }
  const seq = ++openSeq;
  setState({ loadingItem: true, banner: null });
  try {
    const opened = await bridge.pref.openItem(sess.sessionId, clamped);
    if (seq !== openSeq || state.session?.sessionId !== sess.sessionId) return false;
    loadOpenedItem(opened);
    return true;
  } catch (err) {
    if (seq !== openSeq) return false;
    const parsed = parseError(err);
    setState({ loadingItem: false, banner: { key: parsed.key, detail: parsed.detail } });
    return false;
  }
}

export async function pickDataset(filterName?: string): Promise<void> {
  if (state.save === 'dirty' || state.save === 'saving') {
    const ok = await saveNow();
    if (!ok) return;
  }
  setState({ banner: null });
  try {
    const sess = await bridge.pref.pickDataset({ filterName });
    if (!sess) return;
    undoStack = [];
    redoStack = [];
    setState({
      session: sess,
      items: sess.items,
      labeledCount: sess.labeledCount,
      index: 0,
      aspects: sess.aspects,
      rubricName: sess.rubricName,
      rubricText: sess.rubricText,
      stamp: sess.stamp,
      readOnly: sess.readOnly ? (`screen.text-multimodal.pref.error.${sess.readOnlyError ?? 'LABEL_INVALID'}` as Key) : null,
      conflict: false,
      save: 'saved',
      saveError: null,
      exportResult: null,
      exportError: null,
      showEditDrawer: false,
      canUndo: false,
      canRedo: false,
    });
    await openItem(0);
  } catch (err) {
    const parsed = parseError(err);
    setState({ banner: { key: parsed.key, detail: parsed.detail } });
  }
}

export async function pickRubric(filterName?: string): Promise<void> {
  const sess = state.session;
  if (!sess) return;
  try {
    const res = await bridge.pref.pickRubric(sess.sessionId, filterName);
    if (!res) return;
    setState({
      rubricName: res.name,
      rubricText: res.text,
      aspects: res.aspects,
      showRubric: true,
      banner: null,
    });
  } catch (err) {
    const parsed = parseError(err);
    setState({ banner: { key: parsed.key, detail: parsed.detail } });
  }
}

export async function reloadFromDisk(): Promise<void> {
  const sess = state.session;
  if (!sess) return;
  clearSaveTimer();
  try {
    const res = await bridge.pref.reload(sess.sessionId);
    const byId = new Map(res.items.map((x) => [x.itemId, x]));
    const nextItems = state.items.map((it) => {
      const u = byId.get(it.itemId);
      return u ? { ...it, labeled: u.labeled, pending: u.pending } : it;
    });
    setState({
      items: nextItems,
      labeledCount: res.labeledCount,
      aspects: res.aspects,
      stamp: res.stamp,
      readOnly: res.readOnly ? (`screen.text-multimodal.pref.error.${res.readOnlyError ?? 'LABEL_INVALID'}` as Key) : null,
      conflict: false,
      save: 'saved',
      saveError: null,
      banner: null,
    });
    const opened = await bridge.pref.openItem(sess.sessionId, state.index);
    loadOpenedItem(opened);
  } catch (err) {
    const parsed = parseError(err);
    setState({ banner: { key: parsed.key, detail: parsed.detail } });
  }
}

// ---------- Decisions, strength, ranking, Likert ratings, tags, rationale, edited response ----------

export function choosePairwise(choice: 'A' | 'B' | 'tie' | 'both_bad' | 'skip') {
  if (state.candidates.length === 0) return;
  if (choice === 'tie' || choice === 'both_bad' || choice === 'skip') {
    const nextStrength = choice === 'tie' ? 0 : null;
    const nextRanking =
      state.candidates.length >= 3 && choice === 'both_bad'
        ? state.displayOrder.map((id, i) => ({ id, rank: i + 1, bad: true }))
        : state.candidates.length >= 3 && choice === 'tie'
          ? state.displayOrder.map((id) => ({ id, rank: 1, bad: false }))
          : [];
    mutate({
      decision: choice,
      winnerId: null,
      strength: nextStrength,
      ranking: nextRanking,
      source: 'manual',
      review: 'accepted',
      blindRevealed: true,
    });
    return;
  }

  const slotIdx = choice === 'A' ? 0 : 1;
  const cand = state.candidates[slotIdx];
  if (!cand) return;

  if (state.candidates.length >= 3) {
    // Move selected candidate to rank 1, keep remaining in current order below it
    const rest = state.candidates.filter((c) => c.id !== cand.id);
    const ranking: PrefRankEntry[] = [
      { id: cand.id, rank: 1, bad: false },
      ...rest.map((c, idx) => ({ id: c.id, rank: idx + 2, bad: false })),
    ];
    mutate({
      decision: cand.id,
      winnerId: cand.id,
      strength: null,
      ranking,
      source: 'manual',
      review: 'accepted',
      blindRevealed: true,
    });
    return;
  }

  // Pairwise (2 candidates): keep strength sign consistent if already set
  let nextStrength = state.strength;
  if (nextStrength !== null) {
    const mag = Math.abs(nextStrength) || 1;
    const isCanonicalFirst = state.canonicalIds[0] === cand.id;
    nextStrength = isCanonicalFirst ? -mag : mag;
  }
  mutate({
    decision: cand.id,
    winnerId: cand.id,
    strength: nextStrength,
    ranking: [],
    source: 'manual',
    review: 'accepted',
    blindRevealed: true,
  });
}

/**
 * Sets pairwise strength from display-oriented value (-3..-1 favors Left/A, 0 = tie, +1..+3 favors Right/B).
 * Stored in canonical candidate order (`canonicalIds[0]` negative, `canonicalIds[1]` positive).
 */
export function setDisplayStrength(displayVal: number) {
  if (state.candidates.length !== 2) return;
  const swapped = state.displayOrder[0] === state.canonicalIds[1];
  const canonicalVal = swapped ? -displayVal : displayVal;
  if (state.strength === canonicalVal) {
    mutate({ strength: null, source: 'manual', review: 'accepted' });
    return;
  }
  if (displayVal === 0) {
    mutate({
      decision: 'tie',
      winnerId: null,
      strength: 0,
      source: 'manual',
      review: 'accepted',
      blindRevealed: true,
    });
    return;
  }
  const winner = displayVal < 0 ? state.candidates[0] : state.candidates[1];
  mutate({
    decision: winner.id,
    winnerId: winner.id,
    strength: canonicalVal,
    source: 'manual',
    review: 'accepted',
    blindRevealed: true,
  });
}

/** Converts canonical stored strength back to display-oriented (-3..+3) for the UI. */
export function getDisplayStrength(st: PrefState): number | null {
  if (st.strength === null || st.candidates.length !== 2) return null;
  const swapped = st.displayOrder[0] === st.canonicalIds[1];
  return swapped ? -st.strength : st.strength;
}

function ensureRanking(): PrefRankEntry[] {
  if (state.ranking.length === state.candidates.length) {
    return state.ranking.map((r) => ({ ...r }));
  }
  return state.displayOrder.map((id, i) => ({ id, rank: i + 1, bad: false }));
}

export function confirmCurrentOrderRanking() {
  if (state.candidates.length < 3) return;
  const base = ensureRanking();
  const res = deriveRankingOutcome(base);
  mutate({ ...res, source: 'manual', review: 'accepted', blindRevealed: true });
}

export function moveCandidateRank(candId: string, delta: -1 | 1) {
  if (state.candidates.length < 2) return;
  const list = ensureRanking();
  const idx = list.findIndex((r) => r.id === candId);
  const target = idx + delta;
  if (idx === -1 || target < 0 || target >= list.length) return;
  const tmp = list[idx];
  list[idx] = list[target];
  list[target] = tmp;
  // Reassign sequential ranks after swapping order (preserving existing bad flags)
  const renumbered = list.map((r, i) => ({ id: r.id, rank: i + 1, bad: r.bad }));
  const res = deriveRankingOutcome(renumbered);
  mutate({ ...res, source: 'manual', review: 'accepted', blindRevealed: true });
}

export function toggleCandidateTieWithPrev(candId: string) {
  if (state.candidates.length < 2) return;
  const list = ensureRanking();
  const idx = list.findIndex((r) => r.id === candId);
  if (idx <= 0) return;
  const prevRank = list[idx - 1].rank;
  if (list[idx].rank === prevRank) {
    // Untie: bump this and subsequent items by +1
    for (let k = idx; k < list.length; k++) list[k].rank += 1;
  } else {
    // Tie with previous item
    const oldRank = list[idx].rank;
    list[idx].rank = prevRank;
    for (let k = idx + 1; k < list.length; k++) {
      if (list[k].rank === oldRank) list[k].rank = prevRank;
    }
  }
  const res = deriveRankingOutcome(list);
  mutate({ ...res, source: 'manual', review: 'accepted', blindRevealed: true });
}

export function toggleCandidateBad(candId: string) {
  if (state.candidates.length < 2) return;
  const list = ensureRanking();
  const item = list.find((r) => r.id === candId);
  if (!item) return;
  item.bad = !item.bad;
  const res = deriveRankingOutcome(list);
  mutate({ ...res, source: 'manual', review: 'accepted', blindRevealed: true });
}

export function setCandidateRating(candId: string, aspect: string, value: number) {
  const nextRatings: Record<string, Record<string, number>> = Object.fromEntries(
    Object.entries(state.ratings).map(([k, v]) => [k, { ...v }]),
  );
  const curr = nextRatings[candId] ?? {};
  if (curr[aspect] === value) {
    delete curr[aspect];
    if (Object.keys(curr).length === 0) delete nextRatings[candId];
    else nextRatings[candId] = curr;
  } else {
    curr[aspect] = value;
    nextRatings[candId] = curr;
  }
  mutate({ ratings: nextRatings, source: 'manual', review: 'accepted' });
}

export function toggleTag(tag: string) {
  const clean = tag.trim();
  if (!clean || clean.length > 64) return;
  const exists = state.tags.includes(clean);
  const next = exists ? state.tags.filter((t) => t !== clean) : [...state.tags, clean].slice(0, 32);
  mutate({ tags: next, source: 'manual', review: 'accepted' });
}

export function setRationale(text: string) {
  mutate({ rationale: text, source: 'manual', review: 'accepted' }, 'rationale');
}

export function setEditedResponse(text: string) {
  mutate({ editedResponse: text === '' ? null : text, source: 'manual', review: 'accepted' }, 'editedResponse');
}

export function copyCandidateToEdit(candId: string) {
  const cand = state.candidates.find((c) => c.id === candId);
  if (!cand) return;
  mutate({ editedResponse: cand.text, source: 'manual', review: 'accepted' });
  setState({ showEditDrawer: true });
}

export function acceptPendingSuggestion() {
  if (state.review !== 'pending') return;
  mutate({ review: 'accepted', blindRevealed: true });
}

export function discardPendingSuggestion() {
  if (state.review !== 'pending') return;
  mutate({
    decision: null,
    winnerId: null,
    strength: null,
    ranking: [],
    ratings: {},
    rationale: '',
    source: 'manual',
    review: 'accepted',
    suggestion: null,
    blindRevealed: false,
  });
}

export function undo() {
  if (undoStack.length === 0 || state.readOnly) return;
  redoStack.push(takeSnapshot(state));
  const prev = undoStack.pop()!;
  lastTypingField = null;
  applySnapshot(prev);
}

export function redo() {
  if (redoStack.length === 0 || state.readOnly) return;
  undoStack.push(takeSnapshot(state));
  const next = redoStack.pop()!;
  lastTypingField = null;
  applySnapshot(next);
}

export async function submitAndAdvance(): Promise<void> {
  if (!state.session) return;
  if (state.review === 'pending') {
    acceptPendingSuggestion();
  }
  const ok = await saveNow();
  if (!ok) return;
  const total = state.items.length;
  if (state.index + 1 >= total) return;
  // Advance to next unlabeled item after current, else next sequential item
  let target = state.index + 1;
  for (let i = state.index + 1; i < total; i++) {
    if (!state.items[i].labeled || state.items[i].pending) {
      target = i;
      break;
    }
  }
  await openItem(target);
}

// ---------- UI toggles ----------

export function toggleRawMode() {
  const next = !state.rawMode;
  writeStoredBool(LS_RAW_KEY, next);
  setState({ rawMode: next });
}

export function toggleAspects() {
  setState({ showAspects: !state.showAspects });
}

export function toggleRubric(force?: boolean) {
  setState({ showRubric: force !== undefined ? force : !state.showRubric });
}

export function toggleEditDrawer(force?: boolean) {
  setState({ showEditDrawer: force !== undefined ? force : !state.showEditDrawer });
}

export function setEditPreview(val: boolean) {
  setState({ editPreview: val });
}

export function toggleSidePanel(tab?: SidePanelTab) {
  if (tab) {
    if (state.showSidePanel && state.sideTab === tab) setState({ showSidePanel: false });
    else setState({ showSidePanel: true, sideTab: tab });
  } else {
    setState({ showSidePanel: !state.showSidePanel });
  }
}

export function setSideTab(tab: SidePanelTab) {
  setState({ sideTab: tab, showSidePanel: true });
}

// ---------- Hook ----------

export function setHookTransport(transport: 'http' | 'stdio') {
  setState({ hookTransport: transport, hookError: null });
}

export function setHookUrl(url: string) {
  setState({ hookUrl: url, hookError: null });
}

export async function pickHookScript(filterName?: string) {
  try {
    const name = await bridge.pref.pickScript(filterName);
    if (name) setState({ hookScriptName: name, hookError: null });
  } catch (err) {
    const parsed = parseError(err);
    setState({ hookError: { key: parsed.key, detail: parsed.detail } });
  }
}

export async function pickHookPython(filterName?: string) {
  try {
    const name = await bridge.pref.pickPython(filterName);
    if (name) setState({ hookPythonName: name, hookError: null });
  } catch (err) {
    const parsed = parseError(err);
    setState({ hookError: { key: parsed.key, detail: parsed.detail } });
  }
}

export async function connectHook() {
  setState({ hookBusy: true, hookError: null });
  try {
    const opts =
      state.hookTransport === 'http'
        ? ({ transport: 'http', url: state.hookUrl } as const)
        : ({ transport: 'stdio' } as const);
    const info = await bridge.pref.connect(opts);
    setState({ hookInfo: info, hookBusy: false, hookError: null });
  } catch (err) {
    const parsed = parseError(err);
    setState({ hookInfo: null, hookBusy: false, hookError: { key: parsed.key, detail: parsed.detail } });
  }
}

export async function disconnectHook() {
  try {
    await bridge.pref.disconnect();
  } catch {}
  setState({ hookInfo: null, hookError: null });
}

export async function predictCurrentItem() {
  const sess = state.session;
  if (!sess || !state.hookInfo || state.readOnly) return;
  const index = state.index;
  // Another record or dataset is open or loading, or the record became read-only, while the model ran: the
  // suggestion (or its error) belongs to nothing on screen.
  const stale = () =>
    state.session?.sessionId !== sess.sessionId || state.index !== index || state.loadingItem || state.readOnly !== null;
  setState({ hookBusy: true, hookError: null });
  try {
    const sug = await bridge.pref.predict(sess.sessionId, index);
    if (stale()) return setState({ hookBusy: false });
    const candIds = new Set(state.candidates.map((c) => c.id));
    let nextDecision: string | null = state.decision;
    let nextWinnerId: string | null = state.winnerId;
    let nextRanking: PrefRankEntry[] = state.ranking;
    if (sug.ranking && sug.ranking.length >= 2) {
      const derived = deriveRankingOutcome(sug.ranking);
      nextRanking = derived.ranking;
      nextDecision = derived.decision;
      nextWinnerId = derived.winnerId;
    } else if (sug.winnerId) {
      nextDecision = sug.winnerId;
      nextWinnerId = candIds.has(sug.winnerId) ? sug.winnerId : null;
    }
    const nextRatings = sug.ratings ? sug.ratings : state.ratings;
    const nextRationale = sug.rationale ?? state.rationale;
    const nextStrength = sug.strength !== undefined ? sug.strength : state.strength;

    pushUndo();
    setState({
      decision: nextDecision,
      winnerId: nextWinnerId,
      strength: nextStrength,
      ranking: nextRanking,
      ratings: nextRatings,
      rationale: nextRationale,
      suggestion: sug,
      source: 'auto',
      review: 'pending',
      hookBusy: false,
      save: 'dirty',
      saveError: null,
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
    });
    scheduleSave();
  } catch (err) {
    const parsed = parseError(err);
    const fatal = FATAL_HOOK_CODES.has(parsed.code);
    setState({
      hookBusy: false,
      hookInfo: fatal ? null : state.hookInfo,
      ...(stale() ? {} : { hookError: { key: parsed.key, detail: parsed.detail } }),
    });
  }
}

// ---------- Export ----------

export function toggleExportFormat(fmt: PrefExportFormat) {
  const has = state.exportFormats.includes(fmt);
  const next = has ? state.exportFormats.filter((f) => f !== fmt) : [...state.exportFormats, fmt];
  setState({ exportFormats: next, exportError: null });
}

export async function runExport() {
  const sess = state.session;
  if (!sess) return;
  if (state.save === 'dirty' || state.save === 'saving') {
    const ok = await saveNow();
    if (!ok) return;
  }
  setState({ exportBusy: true, exportError: null });
  try {
    const formats = state.exportFormats.length > 0 ? state.exportFormats : undefined;
    const res = await bridge.pref.export(sess.sessionId, formats);
    setState({ exportBusy: false, exportResult: res ?? state.exportResult });
  } catch (err) {
    const parsed = parseError(err);
    setState({ exportBusy: false, exportError: { key: parsed.key, detail: parsed.detail } });
  }
}

export async function openExportOutput() {
  try {
    await bridge.pref.openOutput();
  } catch {}
}
