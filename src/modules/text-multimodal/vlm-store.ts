// State of the VLM & agent data editor (slot `vlm-agent`). Lives outside components so switching tabs or modules
// preserves open folder, decoded bitmap, undo history, hook connection, and pending autosave.
import {
  bridge,
  type AgentAction,
  type StepErrorType,
  type StepReview,
  type StepVerdict,
  type TrajectoryStep,
  type VlmExportFormat,
  type VlmExportResult,
  type VlmFolder,
  type VlmHookInfo,
  type VlmMessage,
  type VlmMessageRole,
  type VlmMode,
  type VlmRegion,
  type VlmTask,
  type VlmTool,
} from '../../bridge.ts';
import type { Key } from '../../i18n/index.ts';
import { clampPoint, rectFrom, type Point } from '../image-2d/geometry.ts';
import { registerCloseGuard } from '../../close-guard.ts';
import {
  extractRegionChips,
  insertRegionChip,
  nextMessageId,
  nextRegionId,
} from './vlm-helpers.ts';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

type ImageSnapshot = {
  kind: 'image-chat';
  caption: string;
  captionReview: 'accepted' | 'pending';
  regions: VlmRegion[];
  messages: VlmMessage[];
};

type TrajSnapshot = {
  kind: 'trajectory';
  review: StepReview[];
};

type Snapshot = ImageSnapshot | TrajSnapshot;

export type VlmState = {
  mode: VlmMode;
  folder: VlmFolder | null;
  index: number;
  bitmap: ImageBitmap | null;
  width: number;
  height: number;
  stamp: number | null;
  kept: number;
  readOnly: Key | null;
  tool: VlmTool;
  // Image-chat state
  caption: string;
  captionReview: 'accepted' | 'pending';
  regions: VlmRegion[];
  messages: VlmMessage[];
  selectedRegionId: string | null;
  selectedMessageId: string | null;
  // Trajectory state
  goal: string;
  steps: TrajectoryStep[];
  review: StepReview[];
  stepIndex: number;
  stepImageLoading: boolean;
  stepImageError: Key | null;
  filterErrorsOnly: boolean;
  // Shared editor state
  save: SaveState;
  error: Key | null;
  errorDetail: string;
  loading: boolean;
  undo: Snapshot[];
  redo: Snapshot[];
  hook: VlmHookInfo | null;
  scriptName: string;
  pythonName: string;
  work: 'connect' | 'predict' | 'export' | null;
  notice: { key: Key; values: Record<string, number | string> } | null;
  exported: VlmExportResult | null;
  embedImages: boolean;
};

const ERRORS = [
  'VLM_BAD_REQUEST',
  'VLM_FOLDER_UNREADABLE',
  'VLM_NO_FILES',
  'VLM_UNREADABLE',
  'TRAJ_INVALID',
  'TRAJ_IMAGE_OUTSIDE',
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

export const vlmErrorKey = (err: unknown, fallback = 'VLM_FAILED') =>
  `screen.text-multimodal.vlm.error.${ERRORS.find((code) => String(err).includes(`Error: ${code}`)) ?? fallback}` as Key;

const extractDetail = (err: unknown) =>
  /Error: HOOK_(?:ERROR|START_FAILED):([\s\S]*)$/.exec(String(err))?.[1] ?? '';

let state: VlmState = {
  mode: 'image-chat',
  folder: null,
  index: 0,
  bitmap: null,
  width: 0,
  height: 0,
  stamp: null,
  kept: 0,
  readOnly: null,
  tool: 'select',
  caption: '',
  captionReview: 'accepted',
  regions: [],
  messages: [],
  selectedRegionId: null,
  selectedMessageId: null,
  goal: '',
  steps: [],
  review: [],
  stepIndex: 0,
  stepImageLoading: false,
  stepImageError: null,
  filterErrorsOnly: false,
  save: 'saved',
  error: null,
  errorDetail: '',
  loading: false,
  undo: [],
  redo: [],
  hook: null,
  scriptName: '',
  pythonName: '',
  work: null,
  notice: null,
  exported: null,
  embedImages: true,
};

const listeners = new Set<() => void>();
const set = (patch: Partial<VlmState>) => {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
};
export const getState = () => state;
export const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

// ---------- Autosave, undo & navigation ----------

let version = 0;
let savedVersion = 0;
let saving: Promise<boolean> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let nav = 0;
let stepNav = 0;
let target: number | null = null;
let textCoalesce: { key: string; at: number } | null = null;

const SAVE_DELAY_MS = 500;
const UNDO_LIMIT = 100;
const COALESCE_MS = 1500;

function closeBitmap(bm: ImageBitmap | null) {
  try {
    bm?.close();
  } catch {}
}

function takeSnapshot(): Snapshot {
  if (state.mode === 'image-chat') {
    return {
      kind: 'image-chat',
      caption: state.caption,
      captionReview: state.captionReview,
      regions: state.regions,
      messages: state.messages,
    };
  }
  return {
    kind: 'trajectory',
    review: state.review,
  };
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveNow(), SAVE_DELAY_MS);
}

function commit(patch: Partial<VlmState>, coalesceKey?: string) {
  if (!state.folder || state.readOnly || state.loading) return;
  const now = Date.now();
  const shouldPush = !coalesceKey || !textCoalesce || textCoalesce.key !== coalesceKey || now - textCoalesce.at > COALESCE_MS;
  const undo = shouldPush ? [...state.undo.slice(-(UNDO_LIMIT - 1)), takeSnapshot()] : state.undo;
  textCoalesce = coalesceKey ? { key: coalesceKey, at: now } : null;
  version++;
  set({
    ...patch,
    undo,
    redo: [],
    save: 'dirty',
    error: null,
    errorDetail: '',
  });
  scheduleSave();
}

async function writeOnce(): Promise<boolean> {
  const { folder, index, mode, stamp, width, height, caption, captionReview, regions, messages, review } = state;
  if (version === savedVersion || !folder || state.readOnly) return true;
  const v = version;
  set({ save: 'saving' });
  try {
    const result =
      mode === 'image-chat'
        ? await bridge.vlm.saveImage(folder.folderId, index, {
            stamp,
            width: Math.max(1, width),
            height: Math.max(1, height),
            caption,
            captionReview,
            regions,
            messages,
          })
        : await bridge.vlm.saveTrajectory(folder.folderId, index, {
            stamp,
            steps: review,
          });
    savedVersion = v;
    const items = folder.items.map((it, i) => (i === index ? { ...it, labeled: result.stamp !== null } : it));
    set({
      stamp: result.stamp,
      folder: { ...folder, items },
      save: version === v ? 'saved' : 'dirty',
      error: null,
      errorDetail: '',
    });
    return true;
  } catch (err) {
    set({ save: 'error', error: vlmErrorKey(err, 'LABEL_SAVE_FAILED'), errorDetail: '' });
    return false;
  }
}

export async function saveNow(): Promise<boolean> {
  clearTimeout(saveTimer);
  while (saving) await saving;
  saving = (async () => {
    while (version !== savedVersion && state.folder && !state.readOnly) {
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
  hasDirty: () => version !== savedVersion && state.save !== 'error' && !state.readOnly,
  saveNow,
});

// ---------- Mode & folder navigation ----------

export async function setMode(next: VlmMode) {
  if (next === state.mode) return;
  if (!(await saveNow())) return;
  nav++;
  stepNav++;
  target = null;
  textCoalesce = null;
  version = savedVersion = 0;
  closeBitmap(state.bitmap);
  set({
    mode: next,
    folder: null,
    index: 0,
    bitmap: null,
    width: 0,
    height: 0,
    stamp: null,
    kept: 0,
    readOnly: null,
    tool: 'select',
    caption: '',
    captionReview: 'accepted',
    regions: [],
    messages: [],
    selectedRegionId: null,
    selectedMessageId: null,
    goal: '',
    steps: [],
    review: [],
    stepIndex: 0,
    stepImageLoading: false,
    stepImageError: null,
    filterErrorsOnly: false,
    save: 'saved',
    error: null,
    errorDetail: '',
    loading: false,
    undo: [],
    redo: [],
    notice: null,
    exported: null,
  });
}

export async function openFolder() {
  if (!(await saveNow())) return;
  set({ loading: true, error: null, errorDetail: '' });
  try {
    const folder = await bridge.vlm.pickFolder({ mode: state.mode });
    if (!folder) return set({ loading: false });
    set({
      folder,
      notice: null,
      exported: null,
      filterErrorsOnly: false,
    });
    await openAt(0, true);
  } catch (err) {
    set({ loading: false, error: vlmErrorKey(err, 'VLM_FOLDER_UNREADABLE'), errorDetail: '' });
  }
}

async function decodeBytes(bytes: Uint8Array<ArrayBuffer>): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([bytes]), { imageOrientation: 'from-image' });
}

export async function openAt(index: number, discard = false) {
  const { folder } = state;
  if (!folder || index < 0 || index >= folder.items.length) return;
  target = index;
  set({ loading: true, error: null, errorDetail: '' });
  if (!discard && !(await saveNow())) {
    target = null;
    return set({ loading: false });
  }
  const seq = ++nav;
  stepNav++;
  textCoalesce = null;

  if (folder.mode === 'image-chat') {
    try {
      const opened = await bridge.vlm.openImage(folder.folderId, index);
      if (seq !== nav) return;
      const bm = await decodeBytes(opened.bytes);
      if (seq !== nav) {
        closeBitmap(bm);
        return;
      }
      closeBitmap(state.bitmap);
      version = savedVersion = 0;
      const readOnly = opened.readOnlyReason ? vlmErrorKey(`Error: ${opened.readOnlyReason}`, 'LABEL_INVALID') : null;
      set({
        index,
        bitmap: bm,
        width: bm.width || opened.width,
        height: bm.height || opened.height,
        stamp: opened.stamp,
        kept: opened.labels.kept,
        readOnly,
        caption: opened.labels.caption,
        captionReview: opened.labels.captionReview,
        regions: opened.labels.regions,
        messages: opened.labels.messages,
        selectedRegionId: null,
        selectedMessageId: opened.labels.messages[opened.labels.messages.length - 1]?.id ?? null,
        save: 'saved',
        loading: false,
        undo: [],
        redo: [],
        error: null,
        errorDetail: '',
        notice: null,
      });
    } catch (err) {
      if (seq !== nav) return;
      closeBitmap(state.bitmap);
      version = savedVersion = 0;
      set({
        index,
        bitmap: null,
        width: 0,
        height: 0,
        stamp: null,
        kept: 0,
        readOnly: vlmErrorKey(err, 'VLM_UNREADABLE'),
        caption: '',
        captionReview: 'accepted',
        regions: [],
        messages: [],
        selectedRegionId: null,
        selectedMessageId: null,
        save: 'saved',
        loading: false,
        undo: [],
        redo: [],
        error: vlmErrorKey(err, 'VLM_UNREADABLE'),
        errorDetail: '',
      });
    } finally {
      if (seq === nav) target = null;
    }
    return;
  }

  // Trajectory mode
  try {
    const opened = await bridge.vlm.openTrajectory(folder.folderId, index);
    if (seq !== nav) return;
    closeBitmap(state.bitmap);
    version = savedVersion = 0;
    const readOnly = opened.readOnlyReason ? vlmErrorKey(`Error: ${opened.readOnlyReason}`, 'LABEL_INVALID') : null;
    set({
      index,
      bitmap: null,
      width: 0,
      height: 0,
      stamp: opened.stamp,
      kept: opened.kept,
      readOnly,
      goal: opened.goal,
      steps: opened.steps,
      review: opened.review,
      stepIndex: 0,
      stepImageLoading: true,
      stepImageError: null,
      save: 'saved',
      loading: false,
      undo: [],
      redo: [],
      error: null,
      errorDetail: '',
      notice: null,
    });
    if (seq === nav) target = null;
    await loadStepImage(0);
  } catch (err) {
    if (seq !== nav) return;
    closeBitmap(state.bitmap);
    version = savedVersion = 0;
    set({
      index,
      bitmap: null,
      width: 0,
      height: 0,
      stamp: null,
      kept: 0,
      readOnly: vlmErrorKey(err, 'TRAJ_INVALID'),
      goal: '',
      steps: [],
      review: [],
      stepIndex: 0,
      stepImageLoading: false,
      stepImageError: null,
      save: 'saved',
      loading: false,
      undo: [],
      redo: [],
      error: vlmErrorKey(err, 'TRAJ_INVALID'),
      errorDetail: '',
    });
    if (seq === nav) target = null;
  }
}

export function stepItem(delta: number) {
  const { folder, index } = state;
  if (!folder) return;
  const base = target ?? index;
  const next = Math.min(Math.max(base + delta, 0), folder.items.length - 1);
  if (next !== base || target !== null) void openAt(next);
}

export async function reloadCurrent() {
  if (!state.folder) return;
  await openAt(state.index, true);
}

async function loadStepImage(stepIndex: number) {
  const { folder, index, steps } = state;
  if (!folder || folder.mode !== 'trajectory' || stepIndex < 0 || stepIndex >= steps.length) return;
  const seq = ++stepNav;
  set({ stepImageLoading: true, stepImageError: null });
  try {
    const res = await bridge.vlm.openStepImage(folder.folderId, index, stepIndex);
    if (seq !== stepNav) return;
    const bm = await decodeBytes(res.bytes);
    if (seq !== stepNav) {
      closeBitmap(bm);
      return;
    }
    closeBitmap(state.bitmap);
    set({
      bitmap: bm,
      width: bm.width || res.width,
      height: bm.height || res.height,
      stepImageLoading: false,
      stepImageError: null,
    });
  } catch (err) {
    if (seq !== stepNav) return;
    closeBitmap(state.bitmap);
    set({
      bitmap: null,
      width: 0,
      height: 0,
      stepImageLoading: false,
      stepImageError: vlmErrorKey(err, 'VLM_UNREADABLE'),
    });
  }
}

export function selectStep(stepIndex: number) {
  if (state.mode !== 'trajectory' || stepIndex < 0 || stepIndex >= state.steps.length) return;
  if (stepIndex === state.stepIndex && state.bitmap) return;
  textCoalesce = null;
  set({ stepIndex });
  void loadStepImage(stepIndex);
}

export function moveStep(delta: number) {
  if (state.mode !== 'trajectory' || state.steps.length === 0) return;
  const next = Math.min(Math.max(state.stepIndex + delta, 0), state.steps.length - 1);
  if (next !== state.stepIndex) selectStep(next);
}

// ---------- Undo / Redo ----------

export function undo() {
  if (state.undo.length === 0 || state.readOnly) return;
  const prev = state.undo[state.undo.length - 1];
  const cur = takeSnapshot();
  textCoalesce = null;
  version++;
  if (prev.kind === 'image-chat') {
    set({
      caption: prev.caption,
      captionReview: prev.captionReview,
      regions: prev.regions,
      messages: prev.messages,
      undo: state.undo.slice(0, -1),
      redo: [...state.redo, cur],
      save: 'dirty',
    });
  } else {
    set({
      review: prev.review,
      undo: state.undo.slice(0, -1),
      redo: [...state.redo, cur],
      save: 'dirty',
    });
  }
  scheduleSave();
}

export function redo() {
  if (state.redo.length === 0 || state.readOnly) return;
  const next = state.redo[state.redo.length - 1];
  const cur = takeSnapshot();
  textCoalesce = null;
  version++;
  if (next.kind === 'image-chat') {
    set({
      caption: next.caption,
      captionReview: next.captionReview,
      regions: next.regions,
      messages: next.messages,
      undo: [...state.undo, cur],
      redo: state.redo.slice(0, -1),
      save: 'dirty',
    });
  } else {
    set({
      review: next.review,
      undo: [...state.undo, cur],
      redo: state.redo.slice(0, -1),
      save: 'dirty',
    });
  }
  scheduleSave();
}

// ---------- Tools & selection ----------

export const setTool = (tool: VlmTool) => set({ tool });
export const selectRegion = (id: string | null) => set({ selectedRegionId: id });
export const selectMessage = (id: string | null) => set({ selectedMessageId: id });
export const setFilterErrorsOnly = (filterErrorsOnly: boolean) => set({ filterErrorsOnly });
export const setEmbedImages = (embedImages: boolean) => set({ embedImages });

// ---------- Image-chat mutations ----------

export function setCaption(caption: string) {
  commit({ caption, captionReview: 'accepted' }, 'caption');
}

export function acceptCaption() {
  if (state.captionReview !== 'pending') return;
  commit({ captionReview: 'accepted' });
}

export function addBboxRegion(a: Point, b: Point, label?: string) {
  const { width, height, regions } = state;
  if (width <= 0 || height <= 0) return;
  const [p1, p2] = rectFrom(clampPoint(a, width, height), clampPoint(b, width, height));
  if (p2[0] - p1[0] < 1 || p2[1] - p1[1] < 1) return;
  const id = nextRegionId(regions);
  const reg: VlmRegion = {
    id,
    type: 'bbox',
    points: [p1, p2],
    label: (label?.trim() || id).slice(0, 256),
    source: 'manual',
    review: 'accepted',
  };
  commit({ regions: [...regions, reg], selectedRegionId: id });
}

export function addPointRegion(p: Point, label?: string) {
  const { width, height, regions } = state;
  if (width <= 0 || height <= 0) return;
  const clamped = clampPoint(p, width, height);
  const id = nextRegionId(regions);
  const reg: VlmRegion = {
    id,
    type: 'point',
    points: [clamped],
    label: (label?.trim() || id).slice(0, 256),
    source: 'manual',
    review: 'accepted',
  };
  commit({ regions: [...regions, reg], selectedRegionId: id });
}

export function updateRegionPoints(id: string, points: Point[]) {
  const { width, height, regions } = state;
  const clamped = points.map((pt) => clampPoint(pt, width, height));
  const next = regions.map((r) => {
    if (r.id !== id) return r;
    if (r.type === 'bbox') {
      const [p1, p2] = rectFrom(clamped[0], clamped[1]);
      if (p2[0] - p1[0] < 1 || p2[1] - p1[1] < 1) return r;
      return { ...r, points: [p1, p2] };
    }
    return { ...r, points: [clamped[0]] };
  });
  commit({ regions: next });
}

export function renameRegion(id: string, label: string) {
  const clean = label.trim().slice(0, 256);
  if (!clean) return;
  commit(
    { regions: state.regions.map((r) => (r.id === id ? { ...r, label: clean } : r)) },
    `region-label:${id}`,
  );
}

export function acceptRegion(id: string) {
  const targetReg = state.regions.find((r) => r.id === id);
  if (!targetReg || targetReg.review !== 'pending') return;
  commit({ regions: state.regions.map((r) => (r.id === id ? { ...r, review: 'accepted' } : r)) });
}

export function deleteRegion(id: string) {
  if (!state.regions.some((r) => r.id === id)) return;
  const regions = state.regions.filter((r) => r.id !== id);
  const messages = state.messages.map((m) =>
    m.regionIds.includes(id) ? { ...m, regionIds: m.regionIds.filter((x) => x !== id) } : m,
  );
  commit({
    regions,
    messages,
    selectedRegionId: state.selectedRegionId === id ? null : state.selectedRegionId,
  });
}

export function addMessage(role?: VlmMessageRole) {
  const prevRole = state.messages[state.messages.length - 1]?.role;
  const nextRole: VlmMessageRole = role ?? (prevRole === 'user' ? 'assistant' : 'user');
  const id = nextMessageId(state.messages);
  const msg: VlmMessage = { id, role: nextRole, text: '', regionIds: [] };
  commit({ messages: [...state.messages, msg], selectedMessageId: id });
}

export function updateMessageText(id: string, text: string) {
  const validIds = new Set(state.regions.map((r) => r.id));
  const messages = state.messages.map((m) => {
    if (m.id !== id) return m;
    const chips = extractRegionChips(text, validIds);
    const mergedIds = [...new Set([...m.regionIds.filter((rid) => validIds.has(rid)), ...chips])];
    return { ...m, text, regionIds: mergedIds, review: 'accepted' as const };
  });
  commit({ messages }, `msg-text:${id}`);
}

export function updateMessageRole(id: string, role: VlmMessageRole) {
  commit({ messages: state.messages.map((m) => (m.id === id ? { ...m, role } : m)) });
}

export function acceptMessage(id: string) {
  const m = state.messages.find((x) => x.id === id);
  if (!m || m.review !== 'pending') return;
  commit({ messages: state.messages.map((x) => (x.id === id ? { ...x, review: 'accepted' } : x)) });
}

export function deleteMessage(id: string) {
  const messages = state.messages.filter((m) => m.id !== id);
  commit({
    messages,
    selectedMessageId:
      state.selectedMessageId === id ? (messages[messages.length - 1]?.id ?? null) : state.selectedMessageId,
  });
}

export function moveMessage(id: string, delta: -1 | 1) {
  const idx = state.messages.findIndex((m) => m.id === id);
  const to = idx + delta;
  if (idx < 0 || to < 0 || to >= state.messages.length) return;
  const messages = [...state.messages];
  const [item] = messages.splice(idx, 1);
  messages.splice(to, 0, item);
  commit({ messages });
}

export function insertChipIntoSelectedMessage(regionId: string) {
  if (!state.regions.some((r) => r.id === regionId)) return;
  let targetId = state.selectedMessageId;
  let messages = state.messages;
  if (!targetId || !messages.some((m) => m.id === targetId)) {
    if (messages.length === 0) {
      const id = nextMessageId(messages);
      messages = [{ id, role: 'assistant', text: '', regionIds: [] }];
      targetId = id;
    } else {
      targetId = messages[messages.length - 1].id;
    }
  }
  const updated = messages.map((m) => (m.id === targetId ? insertRegionChip(m, regionId) : m));
  commit({ messages: updated, selectedMessageId: targetId });
}

// ---------- Trajectory review mutations ----------

function patchStepReview(stepIndex: number, updater: (cur: StepReview) => StepReview, coalesceKey?: string) {
  if (state.mode !== 'trajectory' || stepIndex < 0 || stepIndex >= state.review.length) return;
  const review = state.review.map((r, i) => (i === stepIndex ? updater(r) : r));
  commit({ review }, coalesceKey);
}

export function setStepVerdict(verdict: StepVerdict) {
  patchStepReview(state.stepIndex, (cur) => ({
    ...cur,
    verdict,
    errorType: verdict === 'incorrect' ? cur.errorType : null,
    source: 'manual',
    review: 'accepted',
  }));
}

export function setStepErrorType(errorType: StepErrorType) {
  patchStepReview(state.stepIndex, (cur) => ({
    ...cur,
    verdict: errorType ? 'incorrect' : cur.verdict,
    errorType,
    source: 'manual',
    review: 'accepted',
  }));
}

export function setStepNote(note: string) {
  patchStepReview(state.stepIndex, (cur) => ({ ...cur, note }), `step-note:${state.stepIndex}`);
}

export function setCorrectedAction(action: AgentAction | null, coalesceKey?: string) {
  patchStepReview(
    state.stepIndex,
    (cur) => ({
      ...cur,
      verdict: action && cur.verdict !== 'incorrect' ? 'incorrect' : cur.verdict,
      correctedAction: action,
      source: 'manual',
      review: 'accepted',
    }),
    coalesceKey,
  );
}

export function setCorrectionPoint(p: Point) {
  const { width, height, stepIndex, steps, review } = state;
  if (width <= 0 || height <= 0 || !steps[stepIndex]) return;
  const clamped = clampPoint(p, width, height);
  const existing = review[stepIndex]?.correctedAction;
  const orig = steps[stepIndex].action;
  const baseType = existing?.type ?? (orig.type === 'double_click' || orig.type === 'right_click' ? orig.type : 'click');
  setCorrectedAction({
    ...(existing ?? { type: baseType }),
    type: baseType,
    point: clamped,
  });
}

export function setCorrectionBbox(a: Point, b: Point) {
  const { width, height, stepIndex, steps, review } = state;
  if (width <= 0 || height <= 0 || !steps[stepIndex]) return;
  const [p1, p2] = rectFrom(clampPoint(a, width, height), clampPoint(b, width, height));
  if (p2[0] - p1[0] < 1 || p2[1] - p1[1] < 1) return;
  const existing = review[stepIndex]?.correctedAction;
  const orig = steps[stepIndex].action;
  const baseType = existing?.type ?? orig.type;
  const cx = Math.round(((p1[0] + p2[0]) / 2) * 100) / 100;
  const cy = Math.round(((p1[1] + p2[1]) / 2) * 100) / 100;
  setCorrectedAction({
    ...(existing ?? { type: baseType }),
    type: baseType,
    bbox: [p1[0], p1[1], p2[0], p2[1]],
    point: existing?.point ?? [cx, cy],
  });
}

export function clearCorrectedAction() {
  const cur = state.review[state.stepIndex];
  if (!cur?.correctedAction) return;
  patchStepReview(state.stepIndex, (r) => ({ ...r, correctedAction: null }));
}

export function acceptSelectedPending() {
  if (state.mode === 'image-chat') {
    if (state.selectedRegionId) {
      const reg = state.regions.find((r) => r.id === state.selectedRegionId);
      if (reg?.review === 'pending') {
        acceptRegion(reg.id);
        return;
      }
    }
    if (state.captionReview === 'pending') {
      acceptCaption();
      return;
    }
    const pendingMsg = state.messages.find((m) => m.id === state.selectedMessageId && m.review === 'pending');
    if (pendingMsg) {
      acceptMessage(pendingMsg.id);
    }
    return;
  }
  const rev = state.review[state.stepIndex];
  if (rev?.review === 'pending') {
    patchStepReview(state.stepIndex, (r) => ({ ...r, review: 'accepted' }));
  }
}

export function acceptAllPending() {
  if (state.mode === 'image-chat') {
    const hasPending =
      state.captionReview === 'pending' ||
      state.regions.some((r) => r.review === 'pending') ||
      state.messages.some((m) => m.review === 'pending');
    if (!hasPending) return;
    commit({
      captionReview: 'accepted',
      regions: state.regions.map((r) => (r.review === 'pending' ? { ...r, review: 'accepted' } : r)),
      messages: state.messages.map((m) => (m.review === 'pending' ? { ...m, review: 'accepted' } : m)),
    });
    return;
  }
  if (!state.review.some((r) => r.review === 'pending')) return;
  commit({
    review: state.review.map((r) => (r.review === 'pending' ? { ...r, review: 'accepted' } : r)),
  });
}

// ---------- Model hook & export ----------

export async function pickHookScript(filterName: string) {
  const name = await bridge.vlm.pickScript(filterName);
  if (name) set({ scriptName: name, error: null, errorDetail: '' });
}

export async function pickHookPython(filterName: string) {
  const name = await bridge.vlm.pickPython(filterName);
  if (name) set({ pythonName: name, error: null, errorDetail: '' });
}

export async function connectHook(options: { transport: 'http'; url: string } | { transport: 'stdio' }) {
  set({ work: 'connect', error: null, errorDetail: '', notice: null });
  try {
    const info = await bridge.vlm.connect(options);
    set({ hook: info, work: null });
  } catch (err) {
    set({ hook: null, work: null, error: vlmErrorKey(err, 'HOOK_UNREACHABLE'), errorDetail: extractDetail(err) });
  }
}

// Bumped by every prediction and by disconnect: a reply that arrives after either belongs to nobody.
let predictToken = 0;

export async function disconnectHook() {
  predictToken++;
  await bridge.vlm.disconnect().catch(() => {});
  set({ hook: null, work: null });
}

export async function predictCurrent(task?: VlmTask, prompt?: string) {
  const { folder, index, mode, stepIndex, width, height, hook } = state;
  if (!folder || !hook || state.readOnly) return;
  const seq = nav;
  const token = ++predictToken;
  // Another item or mode was opened, or the hook was disconnected, while the model ran. Only the busy flag of
  // this prediction is cleared, so a later connect or export keeps its own.
  const stale = () => seq !== nav || token !== predictToken;
  const dropStale = () => {
    if (state.work === 'predict') set({ work: null });
  };
  set({ work: 'predict', error: null, errorDetail: '', notice: null });
  try {
    const res = await bridge.vlm.predict(folder.folderId, index, {
      ...(mode === 'trajectory' ? { stepIndex } : {}),
      ...(task ? { task } : {}),
      ...(prompt?.trim() ? { prompt: prompt.trim() } : {}),
      width: Math.max(1, width),
      height: Math.max(1, height),
    });
    if (stale()) return dropStale();
    let added = 0;
    if (mode === 'image-chat') {
      const nextRegions = [...state.regions];
      for (const r of res.regions) {
        const id = nextRegionId(nextRegions);
        nextRegions.push({ ...r, id, source: 'auto', review: 'pending' });
        added++;
      }
      const nextMessages = [...state.messages];
      if (res.answer) {
        const id = nextMessageId(nextMessages);
        nextMessages.push({ id, role: 'assistant', text: res.answer, regionIds: [], source: 'auto', review: 'pending' });
        added++;
      }
      const updateCaption = Boolean(res.caption);
      if (updateCaption) added++;
      if (added > 0) {
        commit({
          regions: nextRegions,
          messages: nextMessages,
          ...(updateCaption && res.caption ? { caption: res.caption, captionReview: 'pending' } : {}),
        });
      }
    } else if (res.stepVerdict) {
      added = 1;
      const sv = res.stepVerdict;
      patchStepReview(stepIndex, (cur) => ({
        ...cur,
        verdict: sv.verdict,
        note: cur.note || sv.reason,
        source: 'auto',
        review: 'pending',
        ...(sv.score !== undefined ? { score: sv.score } : {}),
      }));
    }
    set({
      work: null,
      notice:
        res.dropped > 0
          ? { key: 'screen.text-multimodal.vlm.predictDropped', values: { added, dropped: res.dropped } }
          : { key: 'screen.text-multimodal.vlm.predictAdded', values: { added } },
    });
  } catch (err) {
    if (stale()) return dropStale();
    const msg = String(err);
    const fatal = FATAL_HOOK.some((code) => msg.includes(`Error: ${code}`));
    set({
      work: null,
      ...(fatal ? { hook: null } : {}),
      error: vlmErrorKey(err, 'HOOK_UNREACHABLE'),
      errorDetail: extractDetail(err),
    });
  }
}

export async function runExport(formats?: VlmExportFormat[]) {
  const { folder, embedImages } = state;
  if (!folder) return;
  if (!(await saveNow())) return;
  set({ work: 'export', error: null, errorDetail: '', notice: null });
  try {
    const res = await bridge.vlm.export(folder.folderId, {
      ...(formats && formats.length > 0 ? { formats } : {}),
      options: { embedImages },
    });
    set({ work: null, ...(res ? { exported: res } : {}) });
  } catch (err) {
    set({ work: null, error: vlmErrorKey(err, 'VLM_FAILED'), errorDetail: '' });
  }
}

export async function openExportOutput() {
  await bridge.vlm.openOutput().catch(() => {});
}
