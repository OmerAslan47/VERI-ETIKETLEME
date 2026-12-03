// Component-free state store for the 3D labeling editor (module `pointcloud-3d`, slots `bbox-3d` & `segmentation-3d`).
// Coordinates on the page are origin-relative; conversion to/from absolute sidecar coordinates happens only at open/save.
import {
  bridge,
  type Pc3dClass,
  type Pc3dCuboid,
  type Pc3dFolder,
  type Pc3dInstance,
  type Pc3dVec3,
} from '../../bridge.ts';
import { registerCloseGuard } from '../../close-guard.ts';
import type { Key } from '../../i18n/index.ts';
import type { CameraMode } from './gl/camera.ts';
import type { ColorMode } from './gl/renderer.ts';
import {
  CLASS_PALETTE,
  DEFAULT_CUBOID_SIZE,
  MAX_CUBOID_SIZE,
  MIN_CUBOID_SIZE,
  applyLabel,
  cloneCuboid,
  copyCuboids,
  countInCuboid,
  estimateMedianZ,
  fitCuboid,
  indicesInCuboid,
  mergeLabelDiffs,
  moveCuboidLocal,
  nextCuboidId,
  nextInstanceId,
  normYaw,
  packLabel,
  pushLabelDiff,
  revertDiff,
  selectInPolygon,
  toAbsoluteCuboid,
  toRelativeCuboid,
  type LabelDiff,
  type SelectInPolygonOptions,
} from './pc3d-core.ts';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error';
export type Pc3dTool = 'select' | 'cuboid';
export type SegShape = 'lasso' | 'rect' | 'brush';
export type SegMode = 'paint' | 'erase';

export interface CloudMeta {
  name: string;
  rows: number;
  visibleRows: number;
  origin: Pc3dVec3;
  bounds: { min: Pc3dVec3; max: Pc3dVec3 };
  hasIntensity: boolean;
  hasRgb: boolean;
  fields: string[];
  warnings: string[];
  medianZ: number;
}

export interface CloudBuffers {
  positions: Float32Array;
  hidden: Uint8Array | null;
  intensity: Float32Array | null;
  rgb: Uint8Array | null;
  labels: Uint32Array;
}

export interface Pc3dState {
  folder: Pc3dFolder | null;
  index: number;
  loading: boolean;
  loadMs: number | null;
  progress: { phase: 'open' | 'export'; done: number; total: number } | null;
  cloudSeq: number;
  cloudMeta: CloudMeta | null;
  cloudBuffers: CloudBuffers | null;
  cuboids: Pc3dCuboid[];
  insideCounts: Record<number, number>;
  instances: Pc3dInstance[];
  selectedId: number | null;
  classes: Pc3dClass[] | null;
  classesError: Key | null;
  activeClassId: number | null;
  activeInstanceId: number;
  lastSizeByClass: Record<string, Pc3dVec3>;
  tool: Pc3dTool;
  segShape: SegShape;
  segMode: SegMode;
  brushRadius: number;
  protectMode: boolean;
  hideLabeled: boolean;
  highlightUnlabeled: boolean;
  zClipBounds: [number, number];
  zClip: [number, number];
  labelCounts: Record<number, number>;
  labeledCount: number;
  lastOpMs: number | null;
  viewMode: CameraMode;
  colorMode: ColorMode;
  pointSize: number;
  undo: Pc3dCuboid[][];
  redo: Pc3dCuboid[][];
  segUndo: LabelDiff[];
  segRedo: LabelDiff[];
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
  'PC_INVALID',
  'PC_UNSUPPORTED',
  'PC_BIN_SIZE',
  'PC_TOO_LARGE',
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

const SAVE_DELAY_MS = 500;
const SAVE_LABEL_DELAY_MS = 1000;
const UNDO_LIMIT = 100;

export const pc3dErrorKey = (err: unknown, fallback = 'PC3D_FAILED') =>
  `screen.pointcloud-3d.error.${ERRORS.find((code) => String(err).includes(`Error: ${code}`) || String(err) === code) ?? fallback}` as Key;

const isCancelledError = (err: unknown) => {
  const s = String(err);
  return s.includes('AbortError') || s.includes('Error: CANCELLED');
};

let state: Pc3dState = {
  folder: null,
  index: 0,
  loading: false,
  loadMs: null,
  progress: null,
  cloudSeq: 0,
  cloudMeta: null,
  cloudBuffers: null,
  cuboids: [],
  insideCounts: {},
  instances: [],
  selectedId: null,
  classes: null,
  classesError: null,
  activeClassId: null,
  activeInstanceId: 0,
  lastSizeByClass: {},
  tool: 'select',
  segShape: 'lasso',
  segMode: 'paint',
  brushRadius: 24,
  protectMode: false,
  hideLabeled: false,
  highlightUnlabeled: false,
  zClipBounds: [-10, 10],
  zClip: [-10, 10],
  labelCounts: { 0: 0 },
  labeledCount: 0,
  lastOpMs: null,
  viewMode: 'perspective',
  colorMode: 'height',
  pointSize: 2,
  undo: [],
  redo: [],
  segUndo: [],
  segRedo: [],
  save: 'saved',
  stamp: null,
  readOnly: null,
  error: null,
  notice: null,
  webglError: false,
};

const listeners = new Set<() => void>();
const set = (patch: Partial<Pc3dState>) => {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
};

export const getState = () => state;
export const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

// Direct GPU label-range update channel (avoids re-uploading the full cloud buffer on paint/undo).
type LabelRangeListener = (labels: Uint32Array, start: number, end: number) => void;
const labelListeners = new Set<LabelRangeListener>();
export const subscribeLabels = (fn: LabelRangeListener) => {
  labelListeners.add(fn);
  return () => labelListeners.delete(fn);
};
function emitLabels(labels: Uint32Array, min: number, max: number) {
  if (max < min) return;
  const start = min;
  const end = max + 1;
  labelListeners.forEach((fn) => fn(labels, start, end));
}

// Fast incremental 256-bucket class histogram (excludes hidden rows).
const labelHist = new Uint32Array(256);

function rebuildLabelHist(labels: Uint32Array, hidden: Uint8Array | null) {
  labelHist.fill(0);
  const n = labels.length;
  if (hidden && hidden.length >= n) {
    for (let i = 0; i < n; i++) {
      if (hidden[i] !== 0) continue;
      const cid = labels[i] & 0xffff;
      if (cid < 256) labelHist[cid]++;
    }
  } else {
    for (let i = 0; i < n; i++) {
      const cid = labels[i] & 0xffff;
      if (cid < 256) labelHist[cid]++;
    }
  }
}

function snapshotLabelHist(): { counts: Record<number, number>; labeledCount: number } {
  const counts: Record<number, number> = { 0: labelHist[0] };
  let labeled = 0;
  for (let c = 1; c < 256; c++) {
    const n = labelHist[c];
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
      if (oldCid < 256 && labelHist[oldCid] > 0) labelHist[oldCid]--;
      if (newCid < 256) labelHist[newCid]++;
    }
  }
}

function updateHistForRevert(wasValues: Uint32Array, nowValues: Uint32Array) {
  const n = wasValues.length;
  for (let k = 0; k < n; k++) {
    const oldCid = wasValues[k] & 0xffff;
    const newCid = nowValues[k] & 0xffff;
    if (oldCid !== newCid) {
      if (oldCid < 256 && labelHist[oldCid] > 0) labelHist[oldCid]--;
      if (newCid < 256) labelHist[newCid]++;
    }
  }
}

// Subscribe once to main-process progress events.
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

// ---------- Autosave & navigation ----------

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
let strokeMs = 0;

function scheduleSave(delayMs?: number) {
  clearTimeout(saveTimer);
  const ms = delayMs ?? (labelVersion !== savedLabelVersion ? SAVE_LABEL_DELAY_MS : SAVE_DELAY_MS);
  saveTimer = setTimeout(() => void saveNow(), ms);
}

async function writeOnce(): Promise<boolean> {
  const { folder, index, stamp, cloudMeta, cloudBuffers, cuboids, instances } = state;
  if (version === savedVersion || !folder || !cloudMeta) return true;
  const v = version;
  const lv = labelVersion;
  const sendLabels = lv !== savedLabelVersion && cloudBuffers !== null;
  const absCuboids = cuboids.map((c) => toAbsoluteCuboid(c, cloudMeta.origin));
  set({ save: 'saving' });
  try {
    // Send labels only when changed so untouched segmentation is preserved without copying 20 MB over IPC.
    const result = await bridge.pc3d.saveCloud(
      folder.folderId,
      index,
      { cuboids: absCuboids, instances, labels: sendLabels ? cloudBuffers!.labels : null },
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
    const key = pc3dErrorKey(err, 'LABEL_SAVE_FAILED');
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
    while (version !== savedVersion && state.folder && state.cloudMeta) {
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

function computeAllInsideCounts(
  cuboids: readonly Pc3dCuboid[],
  buffers: CloudBuffers | null,
  rows: number,
): Record<number, number> {
  const counts: Record<number, number> = {};
  if (!buffers || rows === 0) {
    for (const c of cuboids) counts[c.id] = 0;
    return counts;
  }
  for (const c of cuboids) {
    counts[c.id] = countInCuboid(buffers.positions, buffers.hidden, rows, c);
  }
  return counts;
}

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
    const folder = await bridge.pc3d.pickFolder('cloud');
    if (!folder) return set({ loading: false });
    const classes = folder.classes;
    const classesError = folder.classesError ? pc3dErrorKey(folder.classesError, 'CLASSES_INVALID') : null;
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
    set({ loading: false, error: pc3dErrorKey(err, 'PC3D_FOLDER_UNREADABLE') });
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
    const opened = await bridge.pc3d.openCloud(folderId, index);
    // Stale-open guard: drop replies from superseded navigation or another folder.
    if (token !== nav || state.folder?.folderId !== folderId) return;

    let visibleRows = opened.rows;
    if (opened.hidden) {
      let hidCount = 0;
      const h = opened.hidden;
      for (let i = 0; i < opened.rows; i++) if (h[i] !== 0) hidCount++;
      visibleRows = opened.rows - hidCount;
    }

    const labels =
      opened.labels && opened.labels.length === opened.rows ? opened.labels : new Uint32Array(opened.rows);
    const buffers: CloudBuffers = {
      positions: opened.positions,
      hidden: opened.hidden,
      intensity: opened.intensity,
      rgb: opened.rgb,
      labels,
    };
    const meta: CloudMeta = {
      name: opened.name,
      rows: opened.rows,
      visibleRows,
      origin: opened.origin,
      bounds: opened.bounds,
      hasIntensity: opened.intensity !== null,
      hasRgb: opened.rgb !== null,
      fields: opened.fields,
      warnings: opened.warnings,
      medianZ: estimateMedianZ(opened.positions, opened.hidden, opened.rows),
    };

    const rawMinZ = Number.isFinite(opened.bounds.min[2]) ? opened.bounds.min[2] : -10;
    const rawMaxZ = Number.isFinite(opened.bounds.max[2]) ? opened.bounds.max[2] : 10;
    const loZ = Math.floor(rawMinZ * 100) / 100;
    const hiZ = Math.ceil(rawMaxZ * 100) / 100;
    const zClipBounds: [number, number] = hiZ > loZ ? [loZ, hiZ] : [loZ, loZ + 1];

    rebuildLabelHist(labels, opened.hidden);
    const { counts: initCounts, labeledCount: initLabeled } = snapshotLabelHist();

    const relCuboids = opened.cuboids.map((c) => toRelativeCuboid(c, opened.origin));
    const insideCounts = computeAllInsideCounts(relCuboids, buffers, opened.rows);
    const readOnly = opened.labelError ? pc3dErrorKey(opened.labelError, 'LABEL_INVALID') : null;

    target = null;
    version = savedVersion = 0;
    labelVersion = savedLabelVersion = 0;
    strokeDiffs = null;
    strokeMs = 0;
    const nextSeq = state.cloudSeq + 1;
    loadStartMs = t0;
    loadStartSeq = nextSeq;

    set({
      index,
      loading: false,
      loadMs: Math.max(1, Math.round(performance.now() - t0)),
      progress: null,
      cloudSeq: nextSeq,
      cloudMeta: meta,
      cloudBuffers: buffers,
      cuboids: relCuboids,
      insideCounts,
      instances: opened.instances,
      selectedId: null,
      activeInstanceId: 0,
      zClipBounds,
      zClip: [zClipBounds[0], zClipBounds[1]],
      labelCounts: initCounts,
      labeledCount: initLabeled,
      lastOpMs: null,
      undo: [],
      redo: [],
      segUndo: [],
      segRedo: [],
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
    strokeMs = 0;
    if (isCancelledError(err)) {
      set({ loading: false, progress: null });
      return;
    }
    const error = pc3dErrorKey(err, 'PC_INVALID');
    labelHist.fill(0);
    set({
      index,
      loading: false,
      loadMs: null,
      progress: null,
      cloudMeta: null,
      cloudBuffers: null,
      cuboids: [],
      insideCounts: {},
      instances: [],
      selectedId: null,
      activeInstanceId: 0,
      labelCounts: { 0: 0 },
      labeledCount: 0,
      lastOpMs: null,
      undo: [],
      redo: [],
      segUndo: [],
      segRedo: [],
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

// ---------- Classes ----------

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
    set({ error: pc3dErrorKey(err, 'CLASSES_SAVE_FAILED') });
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
    set({ error: pc3dErrorKey(err, 'CLASSES_SAVE_FAILED') });
    return false;
  }
}

export function selectClass(id: number) {
  if (state.activeClassId !== id) set({ activeClassId: id, activeInstanceId: 0 });
}

export function activeClassName(): string {
  const { classes, activeClassId } = state;
  if (classes && classes.length > 0) {
    const found = classes.find((c) => c.id === activeClassId);
    return found ? found.name : classes[0].name;
  }
  return 'object';
}

export function defaultSizeForClass(label: string): Pc3dVec3 {
  const prev = state.lastSizeByClass[label];
  return prev ? [prev[0], prev[1], prev[2]] : [...DEFAULT_CUBOID_SIZE];
}

// ---------- View & tool state ----------

export function setTool(tool: Pc3dTool) {
  if (state.tool !== tool) set({ tool });
}

export function setViewMode(viewMode: CameraMode) {
  if (state.viewMode !== viewMode) set({ viewMode });
}

export function toggleViewMode() {
  set({ viewMode: state.viewMode === 'perspective' ? 'top' : 'perspective' });
}

export function setColorMode(colorMode: ColorMode) {
  if (state.colorMode !== colorMode) set({ colorMode });
}

export function setPointSize(size: number) {
  if (!Number.isFinite(size)) return;
  const clamped = Math.max(1, Math.min(8, Math.round(size)));
  if (state.pointSize !== clamped) set({ pointSize: clamped });
}

export function setWebglError(webglError: boolean) {
  if (state.webglError !== webglError) set({ webglError });
}

// ---------- Cuboid editing & undo/redo ----------

export const editable = () => !state.readOnly && state.cloudMeta !== null && !state.loading;

export const selectedCuboid = (): Pc3dCuboid | null =>
  state.selectedId !== null ? state.cuboids.find((c) => c.id === state.selectedId) ?? null : null;

function commitCuboids(
  nextCuboids: Pc3dCuboid[],
  nextSelectedId: number | null,
  recomputeIds: number[] | 'all',
  extra?: Partial<Pc3dState>,
) {
  if (!editable()) return;
  const snap = state.cuboids.map(cloneCuboid);
  const undo = [...state.undo, snap].slice(-UNDO_LIMIT);

  let insideCounts: Record<number, number>;
  const { cloudBuffers, cloudMeta } = state;
  if (recomputeIds === 'all') {
    insideCounts = computeAllInsideCounts(nextCuboids, cloudBuffers, cloudMeta?.rows ?? 0);
  } else {
    insideCounts = { ...state.insideCounts };
    const idSet = new Set(nextCuboids.map((c) => c.id));
    for (const key of Object.keys(insideCounts)) {
      if (!idSet.has(Number(key))) delete insideCounts[Number(key)];
    }
    for (const id of recomputeIds) {
      const c = nextCuboids.find((x) => x.id === id);
      if (c) {
        insideCounts[id] =
          cloudBuffers && cloudMeta && cloudMeta.rows > 0
            ? countInCuboid(cloudBuffers.positions, cloudBuffers.hidden, cloudMeta.rows, c)
            : 0;
      }
    }
  }

  set({
    cuboids: nextCuboids,
    insideCounts,
    selectedId: nextSelectedId,
    undo,
    redo: [],
    save: 'dirty',
    error: null,
    notice: null,
    ...extra,
  });
  version++;
  scheduleSave();
}

export function selectCuboid(id: number | null) {
  if (state.selectedId !== id) set({ selectedId: id });
}

export function addCuboid(geom: {
  center: Pc3dVec3;
  size: Pc3dVec3;
  yaw: number;
  label?: string;
}): Pc3dCuboid | null {
  if (!editable()) return null;
  const label = (geom.label ?? activeClassName()).trim();
  if (!label || label.length > 64) return null;
  const id = nextCuboidId(state.cuboids);
  const size: Pc3dVec3 = [
    Math.max(MIN_CUBOID_SIZE, Math.min(MAX_CUBOID_SIZE, geom.size[0])),
    Math.max(MIN_CUBOID_SIZE, Math.min(MAX_CUBOID_SIZE, geom.size[1])),
    Math.max(MIN_CUBOID_SIZE, Math.min(MAX_CUBOID_SIZE, geom.size[2])),
  ];
  const cuboid: Pc3dCuboid = {
    id,
    label,
    center: [geom.center[0], geom.center[1], geom.center[2]],
    size,
    yaw: normYaw(geom.yaw),
  };
  const lastSizeByClass = { ...state.lastSizeByClass, [label]: [...size] as Pc3dVec3 };
  commitCuboids([...state.cuboids, cuboid], id, [id], { lastSizeByClass });
  return cuboid;
}

export function updateCuboid(
  id: number,
  patch: Partial<Pick<Pc3dCuboid, 'label' | 'center' | 'size' | 'yaw'>>,
) {
  if (!editable()) return;
  const existing = state.cuboids.find((c) => c.id === id);
  if (!existing) return;

  const label = (patch.label ?? existing.label).trim();
  if (!label || label.length > 64) return;
  const center: Pc3dVec3 = patch.center
    ? [patch.center[0], patch.center[1], patch.center[2]]
    : [existing.center[0], existing.center[1], existing.center[2]];
  if (!center.every(Number.isFinite)) return;

  const rawSize = patch.size ?? existing.size;
  if (!rawSize.every(Number.isFinite)) return;
  const size: Pc3dVec3 = [
    Math.max(MIN_CUBOID_SIZE, Math.min(MAX_CUBOID_SIZE, rawSize[0])),
    Math.max(MIN_CUBOID_SIZE, Math.min(MAX_CUBOID_SIZE, rawSize[1])),
    Math.max(MIN_CUBOID_SIZE, Math.min(MAX_CUBOID_SIZE, rawSize[2])),
  ];
  const yawVal = patch.yaw !== undefined ? patch.yaw : existing.yaw;
  if (!Number.isFinite(yawVal)) return;
  const yaw = normYaw(yawVal);

  const unchanged =
    label === existing.label &&
    center[0] === existing.center[0] &&
    center[1] === existing.center[1] &&
    center[2] === existing.center[2] &&
    size[0] === existing.size[0] &&
    size[1] === existing.size[1] &&
    size[2] === existing.size[2] &&
    yaw === existing.yaw;
  if (unchanged) return;

  const next: Pc3dCuboid = { ...existing, label, center, size, yaw };
  const nextCuboids = state.cuboids.map((c) => (c.id === id ? next : c));
  const lastSizeByClass = { ...state.lastSizeByClass, [label]: [...size] as Pc3dVec3 };
  commitCuboids(nextCuboids, state.selectedId, [id], { lastSizeByClass });
}

export function deleteCuboid(id: number) {
  if (!editable()) return;
  if (!state.cuboids.some((c) => c.id === id)) return;
  const next = state.cuboids.filter((c) => c.id !== id);
  const nextSel = state.selectedId === id ? null : state.selectedId;
  commitCuboids(next, nextSel, []);
}

export function deleteSelected() {
  if (state.selectedId !== null) deleteCuboid(state.selectedId);
}

export function nudgeSelectedLocal(dx: number, dy: number, dz: number) {
  const c = selectedCuboid();
  if (!c || !editable()) return;
  const moved = moveCuboidLocal(c, dx, dy, dz);
  updateCuboid(c.id, { center: moved.center });
}

export function rotateSelectedYaw(deltaRad: number) {
  const c = selectedCuboid();
  if (!c || !editable()) return;
  updateCuboid(c.id, { yaw: normYaw(c.yaw + deltaRad) });
}

export function fitSelected(): boolean {
  const c = selectedCuboid();
  const { cloudBuffers, cloudMeta } = state;
  if (!c || !editable() || !cloudBuffers || !cloudMeta) return false;
  const res = fitCuboid(c, cloudBuffers.positions, cloudBuffers.hidden, cloudMeta.rows);
  if (!res.fitted) {
    set({ notice: { key: 'screen.pointcloud-3d.fitEmpty' } });
    return false;
  }
  updateCuboid(c.id, { center: res.cuboid.center, size: res.cuboid.size, yaw: res.cuboid.yaw });
  return true;
}

export async function copyFromPrevious(): Promise<number> {
  const { folder, index, cloudMeta } = state;
  if (!folder || !cloudMeta || index <= 0 || !editable()) return 0;
  const folderId = folder.folderId;
  const curIndex = index;
  try {
    const prevAbs = await bridge.pc3d.readCuboids(folderId, curIndex - 1);
    if (state.folder?.folderId !== folderId || state.index !== curIndex || !state.cloudMeta) return 0;
    const prevRel = prevAbs.map((c) => toRelativeCuboid(c, state.cloudMeta!.origin));
    const merged = copyCuboids(state.cuboids, prevRel);
    const addedCount = merged.length - state.cuboids.length;
    if (addedCount === 0) {
      set({ notice: { key: 'screen.pointcloud-3d.copyPrevNone' } });
      return 0;
    }
    const existingIds = new Set(state.cuboids.map((c) => c.id));
    const addedIds = merged.filter((c) => !existingIds.has(c.id)).map((c) => c.id);
    const nextSel = state.selectedId ?? addedIds[0] ?? null;
    commitCuboids(merged, nextSel, addedIds, {
      notice: { key: 'screen.pointcloud-3d.copiedPrev', values: { count: addedCount } },
    });
    return addedCount;
  } catch (err) {
    set({ error: pc3dErrorKey(err, 'LABEL_UNREADABLE') });
    return 0;
  }
}

export function undo() {
  const prev = state.undo.at(-1);
  if (!prev || !editable()) return;
  const cur = state.cuboids.map(cloneCuboid);
  const nextSel = state.selectedId !== null && prev.some((c) => c.id === state.selectedId) ? state.selectedId : null;
  const insideCounts = computeAllInsideCounts(prev, state.cloudBuffers, state.cloudMeta?.rows ?? 0);
  set({
    cuboids: prev,
    insideCounts,
    selectedId: nextSel,
    undo: state.undo.slice(0, -1),
    redo: [...state.redo, cur],
    save: 'dirty',
    error: null,
    notice: null,
  });
  version++;
  scheduleSave();
}

export function redo() {
  const next = state.redo.at(-1);
  if (!next || !editable()) return;
  const cur = state.cuboids.map(cloneCuboid);
  const nextSel = state.selectedId !== null && next.some((c) => c.id === state.selectedId) ? state.selectedId : null;
  const insideCounts = computeAllInsideCounts(next, state.cloudBuffers, state.cloudMeta?.rows ?? 0);
  set({
    cuboids: next,
    insideCounts,
    selectedId: nextSel,
    redo: state.redo.slice(0, -1),
    undo: [...state.undo, cur],
    save: 'dirty',
    error: null,
    notice: null,
  });
  version++;
  scheduleSave();
}

// ---------- Point segmentation tools, instances, painting & diff undo/redo ----------

export function setSegShape(segShape: SegShape) {
  if (state.segShape !== segShape || state.segMode !== 'paint') {
    set({ segShape, segMode: 'paint' });
  }
}

export function toggleSegEraser() {
  set({ segMode: state.segMode === 'erase' ? 'paint' : 'erase' });
}

export function setBrushRadius(radius: number) {
  if (!Number.isFinite(radius)) return;
  const clamped = Math.max(4, Math.min(120, Math.round(radius)));
  if (state.brushRadius !== clamped) set({ brushRadius: clamped });
}

export function toggleProtectMode() {
  set({ protectMode: !state.protectMode });
}

export function toggleHideLabeled() {
  set({ hideLabeled: !state.hideLabeled });
}

export function toggleHighlightUnlabeled() {
  set({ highlightUnlabeled: !state.highlightUnlabeled });
}

export function setZClipMin(val: number) {
  if (!Number.isFinite(val)) return;
  const [lo, hi] = state.zClipBounds;
  const nextMin = Math.max(lo, Math.min(hi, val));
  const nextMax = Math.max(nextMin, state.zClip[1]);
  if (state.zClip[0] !== nextMin || state.zClip[1] !== nextMax) {
    set({ zClip: [nextMin, nextMax] });
  }
}

export function setZClipMax(val: number) {
  if (!Number.isFinite(val)) return;
  const [lo, hi] = state.zClipBounds;
  const nextMax = Math.max(lo, Math.min(hi, val));
  const nextMin = Math.min(state.zClip[0], nextMax);
  if (state.zClip[0] !== nextMin || state.zClip[1] !== nextMax) {
    set({ zClip: [nextMin, nextMax] });
  }
}

export function activeSegClassId(): number {
  return state.activeClassId ?? state.classes?.[0]?.id ?? 1;
}

export function selectInstance(id: number) {
  if (id === 0) {
    if (state.activeInstanceId !== 0) set({ activeInstanceId: 0 });
    return;
  }
  const cid = activeSegClassId();
  if (state.instances.some((inst) => inst.id === id && inst.classId === cid)) {
    if (state.activeInstanceId !== id) set({ activeInstanceId: id });
  }
}

export function createInstance(): number {
  if (!editable()) return 0;
  const classId = activeSegClassId();
  const id = nextInstanceId(state.instances, state.cloudBuffers?.labels);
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

function currentPaintValue(): number {
  if (state.segMode === 'erase') return 0;
  return packLabel(activeSegClassId(), state.activeInstanceId);
}

function currentSelectionOpts(): SelectInPolygonOptions {
  const { cloudBuffers, zClip, zClipBounds, hideLabeled, protectMode } = state;
  const zActive = zClip[0] > zClipBounds[0] || zClip[1] < zClipBounds[1];
  return {
    zClip: zActive ? zClip : null,
    labels: cloudBuffers?.labels ?? null,
    hideLabeled,
    skipLabeled: protectMode,
    activeClassId: activeSegClassId(),
  };
}

/** Applies a single polygon selection (lasso or rectangle) as one undo step. */
export function applySelectionPolygon(
  poly: readonly (readonly [number, number])[],
  mvp: Float32Array,
  width: number,
  height: number,
): number {
  const { cloudBuffers, cloudMeta } = state;
  if (!editable() || !cloudBuffers || !cloudMeta || cloudMeta.rows === 0) return 0;

  const t0 = performance.now();
  const indices = selectInPolygon(
    cloudBuffers.positions,
    cloudBuffers.hidden,
    cloudMeta.rows,
    mvp,
    width,
    height,
    poly,
    currentSelectionOpts(),
  );
  const paintVal = currentPaintValue();
  const diff = applyLabel(cloudBuffers.labels, indices, paintVal);

  if (diff.indices.length > 0) {
    updateHistForApply(diff.before, paintVal);
    emitLabels(cloudBuffers.labels, diff.min, diff.max);
    const elapsed = Math.round((performance.now() - t0) * 10) / 10;
    const { counts, labeledCount } = snapshotLabelHist();
    const segUndo = pushLabelDiff(state.segUndo, diff);
    version++;
    labelVersion++;
    set({
      labelCounts: counts,
      labeledCount,
      lastOpMs: elapsed,
      segUndo,
      segRedo: [],
      save: 'dirty',
      error: null,
      notice: null,
    });
    scheduleSave(SAVE_LABEL_DELAY_MS);
    return diff.indices.length;
  }

  const elapsed = Math.round((performance.now() - t0) * 10) / 10;
  set({ lastOpMs: elapsed });
  return 0;
}

/** Starts a multi-stamp brush drag that will be committed as a single undo step. */
export function beginBrushStroke() {
  strokeDiffs = [];
  strokeMs = 0;
}

/** Applies one brush stamp during an active brush drag (live GPU + counts update). */
export function applyBrushPolygon(
  poly: readonly (readonly [number, number])[],
  mvp: Float32Array,
  width: number,
  height: number,
): number {
  const { cloudBuffers, cloudMeta } = state;
  if (!editable() || !cloudBuffers || !cloudMeta || cloudMeta.rows === 0) return 0;
  if (!strokeDiffs) strokeDiffs = [];

  const t0 = performance.now();
  const indices = selectInPolygon(
    cloudBuffers.positions,
    cloudBuffers.hidden,
    cloudMeta.rows,
    mvp,
    width,
    height,
    poly,
    currentSelectionOpts(),
  );
  const paintVal = currentPaintValue();
  const diff = applyLabel(cloudBuffers.labels, indices, paintVal);

  if (diff.indices.length > 0) {
    updateHistForApply(diff.before, paintVal);
    emitLabels(cloudBuffers.labels, diff.min, diff.max);
    strokeDiffs.push(diff);
    strokeMs += performance.now() - t0;
    const { counts, labeledCount } = snapshotLabelHist();
    set({
      labelCounts: counts,
      labeledCount,
      lastOpMs: Math.round(strokeMs * 10) / 10,
    });
    return diff.indices.length;
  }

  strokeMs += performance.now() - t0;
  return 0;
}

/** Finalizes an active brush drag, pushing one merged undo diff and scheduling save. */
export function commitBrushStroke() {
  if (!strokeDiffs) return;
  const diffs = strokeDiffs;
  const elapsed = Math.round(strokeMs * 10) / 10;
  strokeDiffs = null;
  strokeMs = 0;

  const merged = mergeLabelDiffs(diffs);
  if (merged.indices.length === 0) {
    set({ lastOpMs: elapsed });
    return;
  }
  const segUndo = pushLabelDiff(state.segUndo, merged);
  version++;
  labelVersion++;
  set({
    segUndo,
    segRedo: [],
    lastOpMs: elapsed,
    save: 'dirty',
    error: null,
    notice: null,
  });
  scheduleSave(SAVE_LABEL_DELAY_MS);
}

/** Paints all eligible points inside the currently selected cuboid with active class + instance. */
export function paintInsideSelectedCuboid(): number {
  const c = selectedCuboid();
  const { cloudBuffers, cloudMeta, zClip, zClipBounds, hideLabeled, protectMode } = state;
  if (!c || !editable() || !cloudBuffers || !cloudMeta || cloudMeta.rows === 0) return 0;

  const t0 = performance.now();
  const rawIndices = indicesInCuboid(cloudBuffers.positions, cloudBuffers.hidden, cloudMeta.rows, c);
  const cid = activeSegClassId();
  const paintVal = packLabel(cid, state.activeInstanceId);

  const zActive = zClip[0] > zClipBounds[0] || zClip[1] < zClipBounds[1];
  const zMin = zClip[0];
  const zMax = zClip[1];
  const pos = cloudBuffers.positions;
  const labels = cloudBuffers.labels;

  let filtered: number[];
  if (!zActive && !hideLabeled && !protectMode) {
    filtered = rawIndices;
  } else {
    filtered = [];
    for (let k = 0; k < rawIndices.length; k++) {
      const idx = rawIndices[k];
      if (zActive) {
        const z = pos[idx * 3 + 2];
        if (z < zMin || z > zMax) continue;
      }
      if (hideLabeled || protectMode) {
        const existingCid = labels[idx] & 0xffff;
        if (hideLabeled && existingCid !== 0) continue;
        if (protectMode && existingCid !== 0 && existingCid !== cid) continue;
      }
      filtered.push(idx);
    }
  }

  const diff = applyLabel(labels, filtered, paintVal);
  if (diff.indices.length > 0) {
    updateHistForApply(diff.before, paintVal);
    emitLabels(labels, diff.min, diff.max);
    const elapsed = Math.round((performance.now() - t0) * 10) / 10;
    const { counts, labeledCount } = snapshotLabelHist();
    const segUndo = pushLabelDiff(state.segUndo, diff);
    version++;
    labelVersion++;
    set({
      labelCounts: counts,
      labeledCount,
      lastOpMs: elapsed,
      segUndo,
      segRedo: [],
      save: 'dirty',
      error: null,
      notice: null,
    });
    scheduleSave(SAVE_LABEL_DELAY_MS);
    return diff.indices.length;
  }

  const elapsed = Math.round((performance.now() - t0) * 10) / 10;
  set({
    lastOpMs: elapsed,
    notice: { key: 'screen.pointcloud-3d.paintCuboidEmpty' },
  });
  return 0;
}

export function undoSeg() {
  const diff = state.segUndo.at(-1);
  const { cloudBuffers } = state;
  if (!diff || !cloudBuffers || !editable()) return;
  const redoDiff = revertDiff(cloudBuffers.labels, diff);
  updateHistForRevert(redoDiff.before, diff.before);
  emitLabels(cloudBuffers.labels, diff.min, diff.max);
  const { counts, labeledCount } = snapshotLabelHist();
  version++;
  labelVersion++;
  set({
    labelCounts: counts,
    labeledCount,
    segUndo: state.segUndo.slice(0, -1),
    segRedo: pushLabelDiff(state.segRedo, redoDiff),
    save: 'dirty',
    error: null,
    notice: null,
  });
  scheduleSave(SAVE_LABEL_DELAY_MS);
}

export function redoSeg() {
  const diff = state.segRedo.at(-1);
  const { cloudBuffers } = state;
  if (!diff || !cloudBuffers || !editable()) return;
  const undoDiff = revertDiff(cloudBuffers.labels, diff);
  updateHistForRevert(undoDiff.before, diff.before);
  emitLabels(cloudBuffers.labels, diff.min, diff.max);
  const { counts, labeledCount } = snapshotLabelHist();
  version++;
  labelVersion++;
  set({
    labelCounts: counts,
    labeledCount,
    segRedo: state.segRedo.slice(0, -1),
    segUndo: pushLabelDiff(state.segUndo, undoDiff),
    save: 'dirty',
    error: null,
    notice: null,
  });
  scheduleSave(SAVE_LABEL_DELAY_MS);
}
