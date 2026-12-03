// Component-free state store for the 3D mesh face labeling editor (`pointcloud-3d`, slot `mesh`).
// Keeps its own open folder, file index, buffers, classes, instances, and undo stack separate from cloud slots.
import {
  bridge,
  type Pc3dClass,
  type Pc3dFolder,
  type Pc3dInstance,
  type Pc3dVec3,
} from '../../bridge.ts';
import { registerCloseGuard } from '../../close-guard.ts';
import type { Key } from '../../i18n/index.ts';
import {
  CLASS_PALETTE,
  applyLabel,
  buildFaceAdjacency,
  computeFaceNormals,
  growByAngle,
  mergeLabelDiffs,
  nextInstanceId,
  packLabel,
  pushLabelDiff,
  revertDiff,
  type FaceAdjacency,
  type LabelDiff,
} from './pc3d-core.ts';
import type { SaveState } from './store.ts';

export type MeshTool = 'view' | 'brush' | 'lasso' | 'fill';
export type MeshMode = 'paint' | 'erase';

export interface MeshMeta {
  name: string;
  vertexCount: number;
  faceCount: number;
  triangleCount: number;
  origin: Pc3dVec3;
  bounds: { min: Pc3dVec3; max: Pc3dVec3 };
  hasColors: boolean;
  warnings: string[];
}

export interface MeshBuffers {
  positions: Float32Array;
  colors: Uint8Array | null;
  faceStart: Uint32Array;
  faceVerts: Uint32Array;
  indices: Uint32Array;
  triFace: Uint32Array;
  labels: Uint32Array;
}

export interface MeshState {
  folder: Pc3dFolder | null;
  index: number;
  loading: boolean;
  loadMs: number | null;
  progress: { phase: 'open' | 'export'; done: number; total: number } | null;
  meshSeq: number;
  meshMeta: MeshMeta | null;
  meshBuffers: MeshBuffers | null;
  instances: Pc3dInstance[];
  classes: Pc3dClass[] | null;
  classesError: Key | null;
  activeClassId: number | null;
  activeInstanceId: number;
  tool: MeshTool;
  mode: MeshMode;
  brushRadius: number;
  fillAngleDeg: number;
  labelOpacity: number;
  protectMode: boolean;
  labelCounts: Record<number, number>;
  labeledCount: number;
  lastOpMs: number | null;
  undo: LabelDiff[];
  redo: LabelDiff[];
  save: SaveState;
  stamp: string | null;
  readOnly: Key | null;
  error: Key | null;
  notice: { key: Key; values?: Record<string, number | string> } | null;
  webglError: boolean;
}

const ERRORS = [
  'PC3D_BAD_REQUEST',
  'PC3D_FOLDER_UNREADABLE',
  'PC3D_NO_FILES',
  'MESH_INVALID',
  'MESH_UNSUPPORTED',
  'MESH_TOO_LARGE',
  'CLASSES_INVALID',
  'CLASSES_EXISTS',
  'CLASSES_SAVE_FAILED',
  'LABEL_INVALID',
  'LABEL_UNREADABLE',
  'LABEL_CONFLICT',
  'LABEL_SAVE_FAILED',
  'CANCELLED',
];

const SAVE_DELAY_MS = 1000;

export const meshErrorKey = (err: unknown, fallback = 'PC3D_FAILED') =>
  `screen.pointcloud-3d.error.${ERRORS.find((code) => String(err).includes(`Error: ${code}`) || String(err) === code) ?? fallback}` as Key;

const isCancelledError = (err: unknown) => {
  const s = String(err);
  return s.includes('AbortError') || s.includes('Error: CANCELLED');
};

let state: MeshState = {
  folder: null,
  index: 0,
  loading: false,
  loadMs: null,
  progress: null,
  meshSeq: 0,
  meshMeta: null,
  meshBuffers: null,
  instances: [],
  classes: null,
  classesError: null,
  activeClassId: null,
  activeInstanceId: 0,
  tool: 'brush',
  mode: 'paint',
  brushRadius: 24,
  fillAngleDeg: 30,
  labelOpacity: 0.6,
  protectMode: false,
  labelCounts: { 0: 0 },
  labeledCount: 0,
  lastOpMs: null,
  undo: [],
  redo: [],
  save: 'saved',
  stamp: null,
  readOnly: null,
  error: null,
  notice: null,
  webglError: false,
};

const listeners = new Set<() => void>();
const set = (patch: Partial<MeshState>) => {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
};

export const getState = () => state;
export const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

// Direct GPU face-label row update channel.
type FaceLabelRangeListener = (labels: Uint32Array, start: number, end: number) => void;
const faceLabelListeners = new Set<FaceLabelRangeListener>();
export const subscribeFaceLabels = (fn: FaceLabelRangeListener) => {
  faceLabelListeners.add(fn);
  return () => faceLabelListeners.delete(fn);
};
function emitFaceLabels(labels: Uint32Array, min: number, max: number) {
  if (max < min) return;
  faceLabelListeners.forEach((fn) => fn(labels, min, max + 1));
}

// Fast incremental 256-bucket face class histogram.
const faceHist = new Uint32Array(256);

function rebuildFaceHist(labels: Uint32Array) {
  faceHist.fill(0);
  const n = labels.length;
  for (let i = 0; i < n; i++) {
    const cid = labels[i] & 0xffff;
    if (cid < 256) faceHist[cid]++;
  }
}

function snapshotFaceHist(): { counts: Record<number, number>; labeledCount: number } {
  const counts: Record<number, number> = { 0: faceHist[0] };
  let labeled = 0;
  for (let c = 1; c < 256; c++) {
    const n = faceHist[c];
    if (n > 0) {
      counts[c] = n;
      labeled += n;
    }
  }
  return { counts, labeledCount: labeled };
}

function updateHistForApply(before: Uint32Array, newValue: number) {
  const newCid = newValue & 0xffff;
  const n = before.length;
  for (let k = 0; k < n; k++) {
    const oldCid = before[k] & 0xffff;
    if (oldCid !== newCid) {
      if (oldCid < 256 && faceHist[oldCid] > 0) faceHist[oldCid]--;
      if (newCid < 256) faceHist[newCid]++;
    }
  }
}

function updateHistForRevert(wasValues: Uint32Array, nowValues: Uint32Array) {
  const n = wasValues.length;
  for (let k = 0; k < n; k++) {
    const oldCid = wasValues[k] & 0xffff;
    const newCid = nowValues[k] & 0xffff;
    if (oldCid !== newCid) {
      if (oldCid < 256 && faceHist[oldCid] > 0) faceHist[oldCid]--;
      if (newCid < 256) faceHist[newCid]++;
    }
  }
}

let progressBound = false;
function bindProgress() {
  if (progressBound || typeof bridge?.pc3d?.onProgress !== 'function') return;
  progressBound = true;
  bridge.pc3d.onProgress((progress) => {
    if (state.loading && progress.phase === 'open') {
      set({ progress });
    }
  });
}

// ---------- Autosave, lazy fill cache & navigation ----------

let version = 0;
let savedVersion = 0;
let labelVersion = 0;
let savedLabelVersion = 0;
let saving: Promise<boolean> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let nav = 0;
let target: number | null = null;
let loadStartMs = 0;
let loadStartSeq = 0;
let strokeDiffs: LabelDiff[] | null = null;
let lastPaintTool: 'brush' | 'lasso' | 'fill' = 'brush';

// Lazily built on first region-fill click for the currently open mesh.
let cachedAdjacency: FaceAdjacency | null = null;
let cachedNormals: Float32Array | null = null;

function clearFillCache() {
  cachedAdjacency = null;
  cachedNormals = null;
}

function ensureFillCache(): { adjacency: FaceAdjacency; normals: Float32Array } | null {
  const { meshBuffers, meshMeta } = state;
  if (!meshBuffers || !meshMeta || meshMeta.faceCount === 0) return null;
  if (!cachedAdjacency) {
    cachedAdjacency = buildFaceAdjacency(meshBuffers.faceStart, meshBuffers.faceVerts, meshMeta.faceCount);
  }
  if (!cachedNormals) {
    cachedNormals = computeFaceNormals(
      meshBuffers.positions,
      meshBuffers.faceStart,
      meshBuffers.faceVerts,
      meshMeta.faceCount,
    );
  }
  return { adjacency: cachedAdjacency, normals: cachedNormals };
}

function scheduleSave(delayMs = SAVE_DELAY_MS) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveNow(), delayMs);
}

async function writeOnce(): Promise<boolean> {
  const { folder, index, stamp, meshMeta, meshBuffers, instances } = state;
  if (version === savedVersion || !folder || !meshMeta) return true;
  const v = version;
  const lv = labelVersion;
  const sendLabels = lv !== savedLabelVersion && meshBuffers !== null;
  set({ save: 'saving' });
  try {
    const result = await bridge.pc3d.saveMesh(
      folder.folderId,
      index,
      { instances, labels: sendLabels ? meshBuffers!.labels : null },
      stamp,
    );
    savedVersion = v;
    savedLabelVersion = lv;
    if (state.folder?.folderId === folder.folderId && state.index === index) {
      const files = state.folder.files.map((f, i) => (i === index ? { ...f, labeled: result.stamp !== null } : f));
      set({
        stamp: result.stamp,
        folder: { ...state.folder, files },
        save: version === v ? 'saved' : 'dirty',
        error: null,
      });
    }
    return true;
  } catch (err) {
    const key = meshErrorKey(err, 'LABEL_SAVE_FAILED');
    const conflict = String(err).includes('Error: LABEL_CONFLICT');
    set({
      save: 'error',
      error: key,
      ...(conflict ? { readOnly: key } : {}),
    });
    return false;
  }
}

export async function saveNow(): Promise<boolean> {
  clearTimeout(saveTimer);
  while (saving) await saving;
  saving = (async () => {
    while (version !== savedVersion && state.folder && state.meshMeta) {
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

export function markGpuLoadComplete(seq: number): void {
  if (seq === loadStartSeq && loadStartMs > 0) {
    const elapsed = Math.max(1, Math.round(performance.now() - loadStartMs));
    loadStartMs = 0;
    set({ loadMs: elapsed });
  }
}

export async function openFolder() {
  bindProgress();
  if (!(await saveNow())) return;
  set({ loading: true, error: null, progress: null, notice: null });
  try {
    const folder = await bridge.pc3d.pickFolder('mesh');
    if (!folder) return set({ loading: false });
    const classes = folder.classes;
    const classesError = folder.classesError ? meshErrorKey(folder.classesError, 'CLASSES_INVALID') : null;
    set({
      folder,
      classes,
      classesError,
      activeClassId: classes && classes.length > 0 ? classes[0].id : null,
      notice: null,
      error: null,
    });
    await openAt(0, true);
  } catch (err) {
    set({ loading: false, error: meshErrorKey(err, 'PC3D_FOLDER_UNREADABLE') });
  }
}

export async function openAt(index: number, discard = false) {
  bindProgress();
  const { folder } = state;
  if (!folder || index < 0 || index >= folder.files.length) return;
  target = index;
  set({ loading: true, progress: null, error: null, notice: null });
  if (!discard && !(await saveNow())) {
    target = null;
    return set({ loading: false });
  }
  const folderId = folder.folderId;
  const token = ++nav;
  const t0 = performance.now();

  try {
    const opened = await bridge.pc3d.openMesh(folderId, index);
    if (token !== nav || state.folder?.folderId !== folderId) return;

    const labels =
      opened.labels && opened.labels.length === opened.faceCount
        ? opened.labels
        : new Uint32Array(opened.faceCount);
    const buffers: MeshBuffers = {
      positions: opened.positions,
      colors: opened.colors,
      faceStart: opened.faceStart,
      faceVerts: opened.faceVerts,
      indices: opened.indices,
      triFace: opened.triFace,
      labels,
    };
    const meta: MeshMeta = {
      name: opened.name,
      vertexCount: opened.vertexCount,
      faceCount: opened.faceCount,
      triangleCount: opened.triangleCount,
      origin: opened.origin,
      bounds: opened.bounds,
      hasColors: opened.colors !== null,
      warnings: opened.warnings,
    };

    clearFillCache();
    rebuildFaceHist(labels);
    const { counts: initCounts, labeledCount: initLabeled } = snapshotFaceHist();
    const readOnly = opened.labelError ? meshErrorKey(opened.labelError, 'LABEL_INVALID') : null;

    target = null;
    version = savedVersion = 0;
    labelVersion = savedLabelVersion = 0;
    strokeDiffs = null;
    const nextSeq = state.meshSeq + 1;
    loadStartMs = t0;
    loadStartSeq = nextSeq;

    set({
      index,
      loading: false,
      loadMs: Math.max(1, Math.round(performance.now() - t0)),
      progress: null,
      meshSeq: nextSeq,
      meshMeta: meta,
      meshBuffers: buffers,
      instances: opened.instances,
      activeInstanceId: 0,
      labelCounts: initCounts,
      labeledCount: initLabeled,
      lastOpMs: null,
      undo: [],
      redo: [],
      save: 'saved',
      stamp: opened.stamp,
      readOnly,
      error: null,
      notice: null,
    });
  } catch (err) {
    if (token !== nav || state.folder?.folderId !== folderId) return;
    target = null;
    version = savedVersion = 0;
    labelVersion = savedLabelVersion = 0;
    strokeDiffs = null;
    clearFillCache();
    if (isCancelledError(err)) {
      set({ loading: false, progress: null });
      return;
    }
    const error = meshErrorKey(err, 'MESH_INVALID');
    faceHist.fill(0);
    set({
      index,
      loading: false,
      loadMs: null,
      progress: null,
      meshMeta: null,
      meshBuffers: null,
      instances: [],
      activeInstanceId: 0,
      labelCounts: { 0: 0 },
      labeledCount: 0,
      lastOpMs: null,
      undo: [],
      redo: [],
      save: 'saved',
      stamp: null,
      readOnly: error,
      error,
      notice: null,
    });
  }
}

export const stepFile = (delta: number) => openAt((target ?? state.index) + delta);

export async function reload() {
  while (saving) await saving;
  version = savedVersion;
  labelVersion = savedLabelVersion;
  return openAt(state.index, true);
}

export async function cancelWork() {
  await bridge.pc3d.cancel();
}

// ---------- Classes & instances ----------

export async function createClasses() {
  const { folder } = state;
  if (!folder) return;
  try {
    const classes = await bridge.pc3d.createClasses(folder.folderId);
    if (state.folder?.folderId !== folder.folderId) return;
    set({
      classes,
      classesError: null,
      activeClassId: classes[0]?.id ?? null,
      error: null,
    });
  } catch (err) {
    set({ error: meshErrorKey(err, 'CLASSES_SAVE_FAILED') });
  }
}

export async function addClass(rawName: string): Promise<boolean> {
  const { folder } = state;
  if (!folder) return false;
  const name = rawName.trim();
  if (!name || name.length > 64) return false;
  const existing = state.classes ?? [];
  if (existing.some((c) => c.name === name)) {
    set({ notice: { key: 'screen.pointcloud-3d.classExists', values: { name } } });
    return false;
  }
  const usedIds = new Set(existing.map((c) => c.id));
  let nextId = 0;
  for (let id = 1; id <= 255; id++) {
    if (!usedIds.has(id)) {
      nextId = id;
      break;
    }
  }
  if (nextId === 0) return false;

  const usedColors = new Set(existing.map((c) => c.color.toLowerCase()));
  const color =
    CLASS_PALETTE.find((hex) => !usedColors.has(hex.toLowerCase())) ??
    CLASS_PALETTE[existing.length % CLASS_PALETTE.length];

  const next = [...existing, { id: nextId, name, color }];
  try {
    const saved = await bridge.pc3d.saveClasses(folder.folderId, next);
    if (state.folder?.folderId !== folder.folderId) return false;
    set({
      classes: saved,
      classesError: null,
      activeClassId: nextId,
      error: null,
      notice: null,
    });
    return true;
  } catch (err) {
    set({ error: meshErrorKey(err, 'CLASSES_SAVE_FAILED') });
    return false;
  }
}

export function selectClass(id: number) {
  if (state.activeClassId !== id) set({ activeClassId: id, activeInstanceId: 0 });
}

export function activeMeshClassId(): number {
  return state.activeClassId ?? state.classes?.[0]?.id ?? 1;
}

export function selectInstance(id: number) {
  if (id === 0) {
    if (state.activeInstanceId !== 0) set({ activeInstanceId: 0 });
    return;
  }
  const cid = activeMeshClassId();
  if (state.instances.some((inst) => inst.id === id && inst.classId === cid)) {
    if (state.activeInstanceId !== id) set({ activeInstanceId: id });
  }
}

export function createInstance(): number {
  if (!editable()) return 0;
  const classId = activeMeshClassId();
  const id = nextInstanceId(state.instances, state.meshBuffers?.labels);
  if (id === 0) return 0;
  const instances = [...state.instances, { id, classId }];
  set({
    instances,
    activeInstanceId: id,
    save: 'dirty',
    error: null,
    notice: null,
  });
  version++;
  scheduleSave();
  return id;
}

// ---------- Tools & options ----------

export const editable = () => !state.readOnly && state.meshMeta !== null && !state.loading;

export function setTool(tool: MeshTool) {
  if (tool !== 'view') lastPaintTool = tool;
  if (state.tool !== tool || state.mode !== 'paint') {
    set({ tool, mode: 'paint' });
  }
}

export function toggleEraser() {
  if (state.mode === 'erase') {
    set({ mode: 'paint' });
  } else {
    set({ tool: state.tool === 'view' ? lastPaintTool : state.tool, mode: 'erase' });
  }
}

export function setBrushRadius(radius: number) {
  if (!Number.isFinite(radius)) return;
  const clamped = Math.max(4, Math.min(120, Math.round(radius)));
  if (state.brushRadius !== clamped) set({ brushRadius: clamped });
}

export function setFillAngleDeg(deg: number) {
  if (!Number.isFinite(deg)) return;
  const clamped = Math.max(5, Math.min(90, Math.round(deg)));
  if (state.fillAngleDeg !== clamped) set({ fillAngleDeg: clamped });
}

export function setLabelOpacity(opacity: number) {
  if (!Number.isFinite(opacity)) return;
  const clamped = Math.max(0, Math.min(1, Math.round(opacity * 100) / 100));
  if (state.labelOpacity !== clamped) set({ labelOpacity: clamped });
}

export function toggleProtectMode() {
  set({ protectMode: !state.protectMode });
}

export function setWebglError(webglError: boolean) {
  if (state.webglError !== webglError) set({ webglError });
}

// ---------- Face painting, brush strokes, region fill & undo/redo ----------

function currentPaintValue(): number {
  if (state.mode === 'erase') return 0;
  return packLabel(activeMeshClassId(), state.activeInstanceId);
}

function filterProtected(faces: ArrayLike<number>, labels: Uint32Array): ArrayLike<number> {
  if (!state.protectMode) return faces;
  const activeCid = activeMeshClassId();
  const n = faces.length;
  const out = new Uint32Array(n);
  let count = 0;
  for (let k = 0; k < n; k++) {
    const f = faces[k];
    if (f < 0 || f >= labels.length) continue;
    const cid = labels[f] & 0xffff;
    if (cid !== 0 && cid !== activeCid) continue;
    out[count++] = f;
  }
  return count === n ? out : out.subarray(0, count);
}

/** Applies a single operation (e.g. lasso pick) as one undo step. */
export function applyFaces(faces: ArrayLike<number>, t0 = performance.now()): number {
  const { meshBuffers, meshMeta } = state;
  if (!editable() || !meshBuffers || !meshMeta || meshMeta.faceCount === 0) return 0;

  const eligible = filterProtected(faces, meshBuffers.labels);
  const paintVal = currentPaintValue();
  const diff = applyLabel(meshBuffers.labels, eligible, paintVal);
  const elapsed = Math.round((performance.now() - t0) * 10) / 10;

  if (diff.indices.length > 0) {
    updateHistForApply(diff.before, paintVal);
    emitFaceLabels(meshBuffers.labels, diff.min, diff.max);
    const { counts, labeledCount } = snapshotFaceHist();
    const undo = pushLabelDiff(state.undo, diff);
    version++;
    labelVersion++;
    set({
      labelCounts: counts,
      labeledCount,
      lastOpMs: elapsed,
      undo,
      redo: [],
      save: 'dirty',
      error: null,
      notice: null,
    });
    scheduleSave(SAVE_DELAY_MS);
    return diff.indices.length;
  }

  set({ lastOpMs: elapsed });
  return 0;
}

/** Starts a brush drag that commits as a single undo step on release. */
export function beginBrushStroke() {
  strokeDiffs = [];
}

/** Applies one brush step during a drag (live GPU texture row update + per-step timing). */
export function applyBrushFaces(faces: ArrayLike<number>, t0 = performance.now()): number {
  const { meshBuffers, meshMeta } = state;
  if (!editable() || !meshBuffers || !meshMeta || meshMeta.faceCount === 0) return 0;
  if (!strokeDiffs) strokeDiffs = [];

  const eligible = filterProtected(faces, meshBuffers.labels);
  const paintVal = currentPaintValue();
  const diff = applyLabel(meshBuffers.labels, eligible, paintVal);
  const elapsed = Math.round((performance.now() - t0) * 10) / 10;

  if (diff.indices.length > 0) {
    updateHistForApply(diff.before, paintVal);
    emitFaceLabels(meshBuffers.labels, diff.min, diff.max);
    strokeDiffs.push(diff);
    const { counts, labeledCount } = snapshotFaceHist();
    set({
      labelCounts: counts,
      labeledCount,
      lastOpMs: elapsed,
    });
    return diff.indices.length;
  }

  set({ lastOpMs: elapsed });
  return 0;
}

/** Finalizes an active brush drag into a single merged undo step and schedules 1s autosave. */
export function commitBrushStroke() {
  if (!strokeDiffs) return;
  const diffs = strokeDiffs;
  strokeDiffs = null;

  const merged = mergeLabelDiffs(diffs);
  if (merged.indices.length === 0) return;
  const undo = pushLabelDiff(state.undo, merged);
  version++;
  labelVersion++;
  set({
    undo,
    redo: [],
    save: 'dirty',
    error: null,
    notice: null,
  });
  scheduleSave(SAVE_DELAY_MS);
}

/** Runs angle-bounded BFS region fill starting at `seedFace` and applies as one undo step. */
export function fillFromFace(seedFace: number, t0 = performance.now()): number {
  const { meshBuffers, meshMeta } = state;
  if (!editable() || !meshBuffers || !meshMeta || meshMeta.faceCount === 0) return 0;
  const cache = ensureFillCache();
  if (!cache) return 0;

  const grown = growByAngle(seedFace, state.fillAngleDeg, cache.adjacency, cache.normals, {
    labels: meshBuffers.labels,
    protect: state.protectMode,
    activeClassId: activeMeshClassId(),
  });
  return applyFaces(grown, t0);
}

export function undo() {
  const diff = state.undo.at(-1);
  const { meshBuffers } = state;
  if (!diff || !meshBuffers || !editable()) return;
  const redoDiff = revertDiff(meshBuffers.labels, diff);
  updateHistForRevert(redoDiff.before, diff.before);
  emitFaceLabels(meshBuffers.labels, diff.min, diff.max);
  const { counts, labeledCount } = snapshotFaceHist();
  version++;
  labelVersion++;
  set({
    labelCounts: counts,
    labeledCount,
    undo: state.undo.slice(0, -1),
    redo: pushLabelDiff(state.redo, redoDiff),
    save: 'dirty',
    error: null,
    notice: null,
  });
  scheduleSave(SAVE_DELAY_MS);
}

export function redo() {
  const diff = state.redo.at(-1);
  const { meshBuffers } = state;
  if (!diff || !meshBuffers || !editable()) return;
  const undoDiff = revertDiff(meshBuffers.labels, diff);
  updateHistForRevert(undoDiff.before, diff.before);
  emitFaceLabels(meshBuffers.labels, diff.min, diff.max);
  const { counts, labeledCount } = snapshotFaceHist();
  version++;
  labelVersion++;
  set({
    labelCounts: counts,
    labeledCount,
    redo: state.redo.slice(0, -1),
    undo: pushLabelDiff(state.undo, undoDiff),
    save: 'dirty',
    error: null,
    notice: null,
  });
  scheduleSave(SAVE_DELAY_MS);
}
