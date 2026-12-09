// State of the 2D editor. It lives outside the components, so leaving the screen keeps the open folder,
// the image, the undo history and a pending save (which still runs).
import {
  bridge,
  type ImageFolder,
  type KeypointSchema,
  type MaskStamp,
  type SemanticExportResult,
  type SemanticSchema,
} from '../../bridge.ts';
import type { Key } from '../../i18n/index.ts';
import { insideImage, moveShape, obbFrom, obbPoints, pasteInside, rotateShape, type Kind, type Point, type Shape } from './geometry.ts';
import {
  applyPatch,
  BACKGROUND_ID,
  clampRadius,
  IGNORE_ID,
  nextSemanticColor,
  patchBytes,
  trimUndoStack,
  UNDO_MAX_BYTES,
  UNDO_MAX_STEPS,
  type BrushShape,
  type MaskPatch,
  type Rect,
} from './mask.ts';

export type Tool = 'select' | 'rectangle' | 'polygon' | 'rotation' | 'point' | 'brush' | 'eraser' | 'fill' | 'mask-polygon';
export const isMaskTool = (tool: Tool) => tool === 'brush' || tool === 'eraser' || tool === 'fill' || tool === 'mask-polygon';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error';
/** Image-level classes of the open image (LabelMe top-level `flags`): class name → on. */
export type Flags = Record<string, boolean>;
/** Vector snapshot for one undo step. */
type Snap = { shapes: Shape[]; flags: Flags };
/** Unified undo/redo history: vector edits and semantic mask patches share one stack. */
type HistoryEntry =
  | { kind: 'vector'; before: Snap; after: Snap }
  | { kind: 'mask'; patch: MaskPatch };

/** The label dialog: for a just drawn shape (dropped on cancel) or to relabel shape `id`; `at` is where it opens
 * (client px). */
export type Ask = { at: Point } & ({ kind: Kind; points: Point[] } | { id: number });

export type MaskExportState = {
  busy: boolean;
  result: SemanticExportResult | null;
  error: Key | null;
};

export type State = {
  folder: ImageFolder | null;
  index: number;
  bitmap: ImageBitmap | null;
  width: number;
  height: number;
  /** Label file modification time when read (null: no file); a save is refused if the file changed since. */
  stamp: number | null;
  /** Image size written in the label file, when it differs from the decoded image. */
  fileSize: { width: number; height: number } | null;
  shapes: Shape[];
  kept: number;
  /** Why vector labels cannot be edited (unreadable or shared label file, undecodable image). */
  readOnly: Key | null;
  selected: number | null;
  tool: Tool;
  labels: string[];
  active: string | null;
  save: SaveState;
  error: Key | null;
  loading: boolean;
  undo: HistoryEntry[];
  redo: HistoryEntry[];
  ask: Ask | null;
  /** Image class names known this session: added here or read from opened files. */
  classes: string[];
  flags: Flags;
  /** Turning a class on turns the others off (one class per image). */
  singleClass: boolean;
  /** Shapes hidden on screen (this image only; still saved). */
  hidden: number[];
  /** Label names drawn on the shapes. */
  showTexts: boolean;
  /** New shapes take the active label without the dialog. */
  autoLabel: boolean;
  /** The folder's keypoint schema (keypoints.json), and why it could not be read or created. */
  schema: KeypointSchema | null;
  schemaError: Key | null;
  /** Group of the active keypoint instance: set by selecting its box or one of its keypoints. */
  instance: number | null;
  /** The keypoint chosen in the dock (or by N) to place next; null or placed: the first missing one. */
  nextKey: string | null;
  /** Semantic segmentation state: folder class table (semantic.json) and per-image Uint8Array mask. */
  semanticSchema: SemanticSchema | null;
  semanticSchemaError: Key | null;
  mask: Uint8Array | null;
  maskStamp: MaskStamp | null;
  /** Why semantic masks cannot be edited (MASK_INVALID, SEMANTIC_SCHEMA_INVALID, undecodable image). */
  maskReadOnly: Key | null;
  /** Active semantic class id (0 = background, 1..254 = user class, 255 = ignore). */
  activeMaskClass: number;
  brushRadius: number;
  brushShape: BrushShape;
  maskOpacity: number;
  maskVisible: boolean;
  preserveMask: boolean;
  maskExport: MaskExportState;
};

const ERRORS = [
  'IMAGE2D_NO_IMAGES', 'IMAGE2D_FOLDER_UNREADABLE', 'IMAGE2D_UNREADABLE',
  'LABEL_INVALID', 'LABEL_UNREADABLE', 'LABEL_CONFLICT', 'LABEL_SHARED', 'LABEL_SAVE_FAILED',
  'KEYPOINTS_INVALID', 'KEYPOINTS_EXISTS', 'KEYPOINTS_SAVE_FAILED',
  'SEMANTIC_SCHEMA_INVALID', 'SEMANTIC_SCHEMA_SAVE_FAILED',
  'MASK_INVALID', 'MASK_CONFLICT', 'MASK_SAVE_FAILED', 'SEMANTIC_EXPORT_FAILED',
];
// IPC errors arrive as "Error invoking remote method …: Error: CODE".
const errorKey = (err: unknown, fallback: string) =>
  `screen.image-2d.error.${ERRORS.find((code) => String(err).includes(code)) ?? fallback}` as Key;

function readStoredInt(key: string, fallback: number, min: number, max: number) {
  // A missing key is null, and Number(null) is 0: check for it before converting.
  const stored = localStorage.getItem(key);
  const raw = stored === null || stored.trim() === '' ? NaN : Number(stored);
  return Number.isFinite(raw) ? Math.max(min, Math.min(max, Math.round(raw))) : fallback;
}

let state: State = {
  folder: null, index: 0, bitmap: null, width: 0, height: 0, stamp: null, fileSize: null, shapes: [], kept: 0,
  readOnly: null, selected: null, tool: 'select', labels: [], active: null, save: 'saved', error: null, loading: false,
  undo: [], redo: [], ask: null, hidden: [], classes: [], flags: {}, schema: null, schemaError: null, instance: null, nextKey: null,
  showTexts: localStorage.getItem('image2d.showTexts') !== '0',
  autoLabel: localStorage.getItem('image2d.autoLabel') === '1',
  singleClass: localStorage.getItem('image2d.singleClass') !== '0',
  semanticSchema: null, semanticSchemaError: null, mask: null, maskStamp: null, maskReadOnly: null,
  activeMaskClass: BACKGROUND_ID,
  brushRadius: readStoredInt('image2d.brushRadius', 15, 1, 200),
  brushShape: localStorage.getItem('image2d.brushShape') === 'square' ? 'square' : 'circle',
  maskOpacity: readStoredInt('image2d.maskOpacity', 50, 0, 100),
  maskVisible: true,
  preserveMask: false,
  maskExport: { busy: false, result: null, error: null },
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

// Direct dirty-rect channel to Canvas so mask undo/redo/load updates only the affected rectangle.
type MaskDirtyListener = (rect: Rect | null) => void;
const maskDirtyListeners = new Set<MaskDirtyListener>();
export const onMaskDirty = (listener: MaskDirtyListener) => {
  maskDirtyListeners.add(listener);
  return () => {
    maskDirtyListeners.delete(listener);
  };
};
const notifyMaskDirty = (rect: Rect | null) => maskDirtyListeners.forEach((fn) => fn(rect));

let shapeId = 0;
let vectorVersion = 0;
let savedVectorVersion = 0;
let maskVersion = 0;
let savedMaskVersion = 0;
let saving: Promise<boolean> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let nav = 0; // the latest image request; older answers are dropped
let target: number | null = null; // the image being opened, so A/D pressed again moves on from it
let clipboard: Shape | null = null; // Ctrl+C, kept across images
let nudged = { id: -1, version: -1, time: 0 }; // arrow key moves in a row make one undo step

const SAVE_DELAY_MS = 500;
// The save request's limits (labelme.js checkEdit): names from files past them are not offered as classes.
const MAX_CLASSES = 1000;
const MAX_SEMANTIC_CLASSES = 254;
const MAX_NAME = 256;

const hasUnsaved = () => vectorVersion !== savedVectorVersion || maskVersion !== savedMaskVersion;
const entryBytes = (entry: HistoryEntry) => (entry.kind === 'mask' ? patchBytes(entry.patch) : 0);

/** Own entries only: a class named "constructor" must not read Object.prototype. */
export const isOn = (flags: Flags, name: string) => Object.hasOwn(flags, name) && flags[name] === true;
const usableName = (name: string) => !!name.trim() && name.length <= MAX_NAME;

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveNow(), SAVE_DELAY_MS);
}

async function writeOnce(): Promise<boolean> {
  const { folder, index, stamp, width, height, shapes, classes, flags, mask, maskStamp } = state;
  if (!hasUnsaved() || !folder) return true;
  const vVec = vectorVersion;
  const vMask = maskVersion;
  set({ save: 'saving' });

  let nextStamp = stamp;
  let nextMaskStamp = maskStamp;
  let images = folder.images;

  try {
    if (vVec !== savedVectorVersion) {
      const result = await bridge.saveLabels(folder.id, index, {
        stamp: nextStamp, width, height,
        shapes: shapes.map(({ src, kind, label, points, group, difficult }) => ({ src, kind, label, points, group, difficult })),
        // Every known class, on or off, as LabelMe writes its flags; none while no class exists (the file's flags stay).
        flags: Object.fromEntries(classes.map((name) => [name, isOn(flags, name)])),
      });
      savedVectorVersion = vVec;
      nextStamp = result.stamp;
      images = images.map((image, i) => (i === index ? { ...image, labeled: result.stamp !== null } : image));
    }
    if (vMask !== savedMaskVersion && mask) {
      const result = await bridge.semantic.save(folder.id, index, {
        stamp: nextMaskStamp, width, height, labels: mask,
      });
      savedMaskVersion = vMask;
      nextMaskStamp = result.stamp;
      images = images.map((image, i) => (i === index ? { ...image, masked: result.stamp !== null } : image));
    }
    set({
      stamp: nextStamp,
      maskStamp: nextMaskStamp,
      folder: { ...state.folder!, images },
      save: hasUnsaved() ? 'dirty' : 'saved',
      error: null,
    });
    return true;
  } catch (err) {
    // Persist any part that did succeed (e.g. shapes saved before mask conflict).
    set({
      stamp: nextStamp,
      maskStamp: nextMaskStamp,
      folder: { ...state.folder!, images },
      save: 'error',
      error: errorKey(err, vMask !== savedMaskVersion ? 'MASK_SAVE_FAILED' : 'LABEL_SAVE_FAILED'),
    });
    return false;
  }
}

/** Saves pending edits now, one save at a time, until none are left (edits made during a save are written next).
 * False when a save failed (the image stays open). */
export async function saveNow(): Promise<boolean> {
  clearTimeout(saveTimer);
  while (saving) await saving;
  saving = (async () => {
    while (hasUnsaved() && state.folder) if (!(await writeOnce())) return false;
    return true;
  })();
  try {
    return await saving;
  } finally {
    saving = null;
  }
}

export async function openFolder() {
  if (!(await saveNow())) return;
  set({ loading: true, error: null });
  try {
    const folder = await bridge.pickImageFolder();
    if (!folder) return set({ loading: false });
    const semanticSchema = folder.semanticSchema ?? null;
    const semanticSchemaError = folder.semanticSchemaError
      ? errorKey(folder.semanticSchemaError, 'SEMANTIC_SCHEMA_INVALID')
      : null;
    set({
      folder,
      schema: folder.schema,
      instance: null,
      nextKey: null,
      schemaError: folder.schemaError ? errorKey(folder.schemaError, 'KEYPOINTS_INVALID') : null,
      semanticSchema,
      semanticSchemaError,
      activeMaskClass: semanticSchema?.classes[0]?.id ?? BACKGROUND_ID,
      maskExport: { busy: false, result: null, error: null },
    });
    await openAt(0, true);
  } catch (err) {
    set({ loading: false, error: errorKey(err, 'IMAGE2D_FOLDER_UNREADABLE') });
  }
}

/** Opens image `index` after saving the current one; `discard` skips that save (reload, new folder).
 * From the call until the new image is shown nothing can be edited: such an edit would be lost with the image. */
export async function openAt(index: number, discard = false) {
  const { folder } = state;
  if (!folder || index < 0 || index >= folder.images.length) return;
  target = index;
  set({ loading: true });
  if (!discard && !(await saveNow())) {
    target = null;
    return set({ loading: false });
  }
  const token = ++nav;
  set({ loading: true });
  let bitmap: ImageBitmap | null = null;
  try {
    const opened = await bridge.openImage(folder.id, index);
    // EXIF orientation applied, as AnyLabeling (and convert.js imageSize) read the image.
    bitmap = await createImageBitmap(new Blob([opened.bytes]), { imageOrientation: 'from-image' });
    if (token !== nav) return bitmap.close();
    const openedMask = await bridge.semantic.open(folder.id, index, bitmap.width, bitmap.height);
    if (token !== nav) return bitmap.close();

    const labels = 'error' in opened.labels ? null : opened.labels;
    const shapes = (labels?.shapes ?? []).map((s) => ({
      ...s,
      id: ++shapeId,
      points: s.kind === 'rotation' ? obbPoints(obbFrom(s.points)) : s.points,
    }));
    const names = [...new Set([...state.labels, ...shapes.map((s) => s.label)])];
    const flags = labels?.flags ?? {};
    const classes = [...new Set([...state.classes, ...Object.keys(flags).filter(usableName)])].slice(0, MAX_CLASSES);
    const readOnly =
      'error' in opened.labels ? errorKey(opened.labels.error, 'LABEL_UNREADABLE')
      : folder.images[index].shared ? errorKey('LABEL_SHARED', '')
      : null;

    const maskInvalid = 'error' in openedMask;
    const mask = maskInvalid
      ? null
      : openedMask.labels
        ? new Uint8Array(openedMask.labels)
        : new Uint8Array(bitmap.width * bitmap.height);
    const maskStamp = maskInvalid ? null : openedMask.stamp;
    const maskReadOnly = maskInvalid
      ? errorKey(openedMask.error, 'MASK_INVALID')
      : state.semanticSchemaError;

    const sized = labels?.width && labels.height && (labels.width !== bitmap.width || labels.height !== bitmap.height);
    target = null;
    vectorVersion = savedVectorVersion = 0;
    maskVersion = savedMaskVersion = 0;
    state.bitmap?.close();
    set({
      index, bitmap, width: bitmap.width, height: bitmap.height, stamp: labels?.stamp ?? null,
      fileSize: sized ? { width: labels.width!, height: labels.height! } : null,
      shapes, kept: labels?.kept ?? 0, readOnly, selected: null, undo: [], redo: [], save: 'saved', error: null, ask: null, hidden: [],
      labels: names, active: state.active ?? names[0] ?? null, loading: false, classes, flags, instance: null, nextKey: null,
      mask, maskStamp, maskReadOnly,
    });
    notifyMaskDirty(null);
  } catch (err) {
    bitmap?.close();
    if (token !== nav) return;
    // The image stays selected (so A/D can skip it) but cannot be edited.
    const error = errorKey(err, 'IMAGE2D_UNREADABLE');
    target = null;
    vectorVersion = savedVectorVersion = 0;
    maskVersion = savedMaskVersion = 0;
    state.bitmap?.close();
    set({
      index, bitmap: null, width: 0, height: 0, stamp: null, fileSize: null, shapes: [], kept: 0, readOnly: error, error,
      selected: null, undo: [], redo: [], save: 'saved', loading: false, ask: null, hidden: [], flags: {}, instance: null, nextKey: null,
      mask: null, maskStamp: null, maskReadOnly: error,
    });
    notifyMaskDirty(null);
  }
}

/** The previous (-1) or next (+1) image, counted from the one being opened if a load is still running. */
export const step = (delta: number) => openAt((target ?? state.index) + delta);

/** Drops unsaved edits and reads the image, its label file, semantic.json and mask again. */
export async function reload() {
  while (saving) await saving;
  vectorVersion = savedVectorVersion;
  maskVersion = savedMaskVersion;
  const folder = state.folder;
  if (folder) {
    try {
      const res = await bridge.semantic.readSchema(folder.id);
      if (state.folder?.id === folder.id) {
        const semanticSchema = res.schema ?? null;
        const semanticSchemaError = res.error ? errorKey(res.error, 'SEMANTIC_SCHEMA_INVALID') : null;
        const keepActive =
          state.activeMaskClass === IGNORE_ID ||
          state.activeMaskClass === BACKGROUND_ID ||
          !!semanticSchema?.classes.some((c) => c.id === state.activeMaskClass);
        set({
          semanticSchema,
          semanticSchemaError,
          activeMaskClass: keepActive ? state.activeMaskClass : (semanticSchema?.classes[0]?.id ?? BACKGROUND_ID),
        });
      }
    } catch {
      // ignore if folder changed
    }
  }
  return openAt(state.index, true);
}

// Closing the window saves pending edits first, then closes it. After a failed save (shown on screen) the next
// close discards them.
addEventListener('beforeunload', (e) => {
  if (!hasUnsaved() || state.save === 'error') return;
  e.preventDefault();
  e.returnValue = false; // Electron cancels the close without asking
  void saveNow().then((ok) => ok && close());
});

function editVector(next: Snap, patch: Partial<State> = {}) {
  set({ shapes: next.shapes, flags: next.flags, save: 'dirty', ...patch });
  vectorVersion++;
  scheduleSave();
}

const editable = () => !state.readOnly && !!state.bitmap && !state.loading;
export const maskEditable = () => !state.maskReadOnly && !!state.bitmap && !!state.mask && !state.loading;
const snap = (): Snap => ({ shapes: state.shapes, flags: state.flags });

const pushHistory = (entry: HistoryEntry) =>
  trimUndoStack([...state.undo, entry], UNDO_MAX_STEPS, UNDO_MAX_BYTES, entryBytes);

/** Replaces the shapes (and the image classes) as one undoable step. */
export function commit(shapes: Shape[], selected = state.selected, flags = state.flags) {
  if (!editable()) return;
  const before = snap();
  const after: Snap = { shapes, flags };
  editVector(after, { selected, undo: pushHistory({ kind: 'vector', before, after }), redo: [] });
}

/** Records a completed semantic mask patch into the shared undo stack and schedules autosave. */
export function commitMaskPatch(patch: MaskPatch) {
  if (!maskEditable()) return;
  maskVersion++;
  set({ undo: pushHistory({ kind: 'mask', patch }), redo: [], save: 'dirty' });
  scheduleSave();
}

const add = (kind: Kind, label: string, points: Point[], group: number | null = null, difficult = false) => {
  if (!editable()) return;
  // A box labelled with a schema class becomes a keypoint instance: it gets the next free group.
  const shape: Shape = { id: ++shapeId, src: null, kind, label, points, group: group ?? newGroup(kind, label), difficult };
  if (!state.labels.includes(label)) set({ labels: [...state.labels, label] });
  commit([...state.shapes, shape], shape.id);
  select(shape.id);
};

/** A shape just drawn: it takes the active label right away with auto label on, otherwise the dialog asks. */
export function addShape(kind: Kind, points: Point[], at: Point) {
  if (!editable()) return;
  if (state.autoLabel && state.active) add(kind, state.active, points);
  else set({ ask: { kind, points, at } });
}

/** Opens the label dialog for the selected shape (Ctrl+E, double click in the object list). */
export function editLabel(at: Point) {
  if (editable() && state.selected !== null) set({ ask: { id: state.selected, at } });
}

/** The dialog's answer: labels the new shape or relabels the asked one, and makes the label active. */
export function answer(name: string) {
  const label = name.trim();
  const ask = state.ask;
  if (!label || !ask) return;
  set({ ask: null, active: label });
  if ('kind' in ask) return add(ask.kind, label, ask.points);
  if (!state.labels.includes(label)) set({ labels: [...state.labels, label] });
  const target = state.shapes.find((s) => s.id === ask.id);
  if (target && target.label !== label) relabel(target, label);
}

export const cancelAsk = () => set({ ask: null });

export function canUndo(st = state) {
  const top = st.undo.at(-1);
  if (!top || !st.bitmap || st.loading) return false;
  return top.kind === 'mask' ? !st.maskReadOnly && !!st.mask : !st.readOnly;
}

export function canRedo(st = state) {
  const top = st.redo.at(-1);
  if (!top || !st.bitmap || st.loading) return false;
  return top.kind === 'mask' ? !st.maskReadOnly && !!st.mask : !st.readOnly;
}

export function undo() {
  const entry = state.undo.at(-1);
  if (!entry) return;
  if (entry.kind === 'vector') {
    if (!editable()) return;
    editVector(entry.before, {
      undo: state.undo.slice(0, -1),
      redo: [...state.redo, entry],
      selected: null,
      ...resolveInstance(entry.before.shapes, state.schema, state.instance, null),
    });
  } else {
    if (!maskEditable() || !state.mask) return;
    const dirty = applyPatch(state.mask, state.width, entry.patch, 'undo');
    maskVersion++;
    set({ undo: state.undo.slice(0, -1), redo: [...state.redo, entry], save: 'dirty' });
    notifyMaskDirty(dirty);
    scheduleSave();
  }
}

export function redo() {
  const entry = state.redo.at(-1);
  if (!entry) return;
  if (entry.kind === 'vector') {
    if (!editable()) return;
    editVector(entry.after, {
      redo: state.redo.slice(0, -1),
      undo: pushHistory(entry),
      selected: null,
      ...resolveInstance(entry.after.shapes, state.schema, state.instance, null),
    });
  } else {
    if (!maskEditable() || !state.mask) return;
    const dirty = applyPatch(state.mask, state.width, entry.patch, 'redo');
    maskVersion++;
    set({ redo: state.redo.slice(0, -1), undo: pushHistory(entry), save: 'dirty' });
    notifyMaskDirty(dirty);
    scheduleSave();
  }
}

/** Selects a shape; its box or one of its keypoints makes a keypoint instance the active one (NEXT starts over
 * when the instance changes); any other shape, or none, leaves no active instance. */
export function select(selected: number | null) {
  const shape = state.shapes.find((s) => s.id === selected);
  const group = shape ? instanceGroup(shape) : null;
  set({ selected, ...resolveInstance(state.shapes, state.schema, group, group === state.instance ? state.nextKey : null) });
}

export function toggleHidden(id: number) {
  const hide = !state.hidden.includes(id);
  set({
    hidden: hide ? [...state.hidden, id] : state.hidden.filter((x) => x !== id),
    selected: hide && state.selected === id ? null : state.selected,
  });
}

export function setShowTexts(showTexts: boolean) {
  localStorage.setItem('image2d.showTexts', showTexts ? '1' : '0');
  set({ showTexts });
}

export function setAutoLabel(autoLabel: boolean) {
  localStorage.setItem('image2d.autoLabel', autoLabel ? '1' : '0');
  set({ autoLabel });
}

const selectedShape = () => state.shapes.find((s) => s.id === state.selected);

const copyGroup = (shape: Shape) =>
  shape.kind === 'point' || (shape.kind === 'rectangle' && schemaClass(state.schema, shape.label)) ? null : shape.group;

/** Ctrl+D: a copy of the selected shape, shifted by (dx, dy) image px and stopped at the border. A copied instance
 * box gets a new group, a copied keypoint none. */
export function duplicate(dx: number, dy: number) {
  const shape = selectedShape();
  if (shape) add(shape.kind, shape.label, moveShape(shape, dx, dy, state.width, state.height).points, copyGroup(shape), shape.difficult);
}

export function copy() {
  const shape = selectedShape();
  if (shape) clipboard = shape;
}

/** Ctrl+V: the copied shape at the same place, on this or another image (kept inside a smaller one); groups as
 * Ctrl+D. */
export function paste() {
  if (!clipboard || !editable()) return;
  const points = pasteInside(clipboard, state.width, state.height);
  if (points) add(clipboard.kind, clipboard.label, points, copyGroup(clipboard), clipboard.difficult);
}

/** Arrow and rotation keys: replaces the selected shape; presses less than a second apart make one undo step. */
function adjust(shape: Shape, next: Shape) {
  if (
    next.kind === shape.kind &&
    next.points.length === shape.points.length &&
    next.points.every((p, i) => p[0] === shape.points[i][0] && p[1] === shape.points[i][1])
  ) return;
  const shapes = state.shapes.map((s) => (s === shape ? next : s));
  const now = Date.now();
  const top = state.undo.at(-1);
  if (nudged.id === shape.id && nudged.version === vectorVersion && now - nudged.time < 1000 && top?.kind === 'vector') {
    const after: Snap = { shapes, flags: state.flags };
    editVector(after, { undo: [...state.undo.slice(0, -1), { ...top, after }] });
  } else {
    commit(shapes);
  }
  nudged = { id: shape.id, version: vectorVersion, time: now };
}

/** Arrow keys: moves the selected shape, stopped at the image border. */
export function nudge(dx: number, dy: number) {
  const shape = selectedShape();
  if (shape && editable()) adjust(shape, moveShape(shape, dx, dy, state.width, state.height));
}

/** Z X C V / Ctrl+arrows: turns the selected box or oriented box by `delta` radians (clockwise on screen);
 * a rectangle becomes an oriented box. A turn that would take a corner out of the image is not made unless
 * the box already stuck out before the turn. */
export function rotateSelected(delta: number) {
  const shape = selectedShape();
  if ((shape?.kind !== 'rotation' && shape?.kind !== 'rectangle') || !editable()) return;
  const next = rotateShape(shape, delta);
  if (insideImage(next, state.width, state.height) || !insideImage(shape, state.width, state.height)) adjust(shape, next);
}

export const setTool = (tool: Tool) => set({ tool });

export function deleteSelected() {
  if (state.selected === null) return;
  const removed = selectedShape();
  const shapes = state.shapes.filter((s) => s.id !== state.selected);
  commit(shapes, null);
  const preferred = removed?.kind === 'point' && removed.group === state.instance ? removed.label : state.nextKey;
  set(resolveInstance(shapes, state.schema, state.instance, preferred));
}

/** Makes `label` the label of new shapes; with a shape selected, relabels it too. */
export function chooseLabel(label: string) {
  set({ active: label });
  const target = state.shapes.find((s) => s.id === state.selected);
  if (target && target.label !== label) relabel(target, label);
}

export function addLabel(name: string) {
  const label = name.trim();
  if (!label) return;
  if (!state.labels.includes(label)) set({ labels: [...state.labels, label] });
  chooseLabel(label);
}

/** Turns image class `name` on or off for this image (one undo step); with one class per image, turning a class
 * on turns the others off, while turning one off leaves the others as they are. */
export function toggleClass(name: string) {
  if (!editable() || !state.classes.includes(name)) return;
  const on = !isOn(state.flags, name);
  const flags = Object.fromEntries(
    state.classes.map((c) => [c, c === name ? on : !(on && state.singleClass) && isOn(state.flags, c)]),
  );
  commit(state.shapes, state.selected, flags);
}

/** Adds an image class for this session and turns it on for the open image. */
export function addClass(name: string) {
  const c = name.trim();
  if (!usableName(c)) return;
  if (!state.classes.includes(c)) {
    if (state.classes.length >= MAX_CLASSES) return;
    set({ classes: [...state.classes, c] });
  }
  if (!isOn(state.flags, c)) toggleClass(c);
}

export function setSingleClass(singleClass: boolean) {
  localStorage.setItem('image2d.singleClass', singleClass ? '1' : '0');
  set({ singleClass });
}

// --- Semantic segmentation controls ---

export function selectMaskClass(id: number) {
  if (
    id === BACKGROUND_ID ||
    id === IGNORE_ID ||
    state.semanticSchema?.classes.some((c) => c.id === id)
  ) {
    set({ activeMaskClass: id });
  }
}

export function setBrushRadius(radius: number) {
  const r = clampRadius(radius);
  localStorage.setItem('image2d.brushRadius', String(r));
  set({ brushRadius: r });
}

export function stepBrushRadius(dir: -1 | 1) {
  const r = state.brushRadius;
  const delta = r < 10 || (r === 10 && dir < 0) ? 1 : r < 30 || (r === 30 && dir < 0) ? 2 : r < 80 || (r === 80 && dir < 0) ? 5 : 10;
  setBrushRadius(r + dir * delta);
}

export function setBrushShape(brushShape: BrushShape) {
  localStorage.setItem('image2d.brushShape', brushShape);
  set({ brushShape });
}

export function setMaskOpacity(opacity: number) {
  const v = Math.max(0, Math.min(100, Math.round(opacity)));
  localStorage.setItem('image2d.maskOpacity', String(v));
  set({ maskOpacity: v });
}

export const toggleMaskVisible = () => set({ maskVisible: !state.maskVisible });
export const togglePreserveMask = () => set({ preserveMask: !state.preserveMask });
export const setPreserveMask = (preserveMask: boolean) => set({ preserveMask });

/** Adds a class to `<folder>/semantic.json` (creating the file on the first class) and selects it. */
export async function addSemanticClass(rawName: string, rawColor?: string) {
  const { folder, semanticSchema, semanticSchemaError } = state;
  if (!folder || semanticSchemaError) return;
  const name = rawName.trim();
  if (!name || name.length > MAX_NAME) return;
  const existing = semanticSchema?.classes ?? [];
  if (existing.length >= MAX_SEMANTIC_CLASSES) return;
  const dup = existing.find((c) => c.name === name);
  if (dup) return set({ activeMaskClass: dup.id });

  const usedIds = new Set(existing.map((c) => c.id));
  let id = 1;
  while (id <= MAX_SEMANTIC_CLASSES && usedIds.has(id)) id++;
  if (id > MAX_SEMANTIC_CLASSES) return;

  const color = rawColor && /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor.toLowerCase() : nextSemanticColor(existing);
  const next: SemanticSchema = { schemaVersion: 1, classes: [...existing, { id, name, color }] };
  try {
    const saved = await bridge.semantic.saveSchema(folder.id, next);
    if (state.folder?.id !== folder.id) return;
    set({
      semanticSchema: saved,
      semanticSchemaError: null,
      activeMaskClass: id,
      folder: { ...state.folder, semanticSchema: saved, semanticSchemaError: undefined },
    });
    notifyMaskDirty(null);
  } catch (err) {
    if (state.folder?.id !== folder.id) return;
    set({ semanticSchemaError: errorKey(err, 'SEMANTIC_SCHEMA_SAVE_FAILED') });
  }
}

/** Updates a semantic class's color in `<folder>/semantic.json` and redraws the mask LUT. */
export async function setSemanticClassColor(id: number, rawColor: string) {
  const { folder, semanticSchema, semanticSchemaError } = state;
  if (!folder || !semanticSchema || semanticSchemaError || !/^#[0-9a-fA-F]{6}$/.test(rawColor)) return;
  const color = rawColor.toLowerCase();
  const target = semanticSchema.classes.find((c) => c.id === id);
  if (!target || target.color === color) return;
  const next: SemanticSchema = {
    schemaVersion: 1,
    classes: semanticSchema.classes.map((c) => (c.id === id ? { ...c, color } : c)),
  };
  try {
    const saved = await bridge.semantic.saveSchema(folder.id, next);
    if (state.folder?.id !== folder.id) return;
    set({
      semanticSchema: saved,
      folder: { ...state.folder, semanticSchema: saved },
    });
    notifyMaskDirty(null);
  } catch (err) {
    if (state.folder?.id !== folder.id) return;
    set({ semanticSchemaError: errorKey(err, 'SEMANTIC_SCHEMA_SAVE_FAILED') });
  }
}

/** Exports all readable masks of the folder (masks PNG, classes.json, coco_rle.json, yolo-seg). */
export async function exportSemanticMasks() {
  const { folder, maskExport } = state;
  if (!folder || maskExport.busy) return;
  if (!(await saveNow())) return;
  set({ maskExport: { busy: true, result: null, error: null } });
  try {
    const result = await bridge.semantic.export(folder.id);
    if (state.folder?.id !== folder.id) return;
    set({ maskExport: { busy: false, result, error: null } });
  } catch (err) {
    if (state.folder?.id !== folder.id) return;
    set({ maskExport: { busy: false, result: null, error: errorKey(err, 'SEMANTIC_EXPORT_FAILED') } });
  }
}

export const openSemanticExport = () => void bridge.semantic.openOutput();
export const clearMaskExport = () => set({ maskExport: { busy: false, result: null, error: null } });

// --- Keypoints ---

export type ActiveInstance = { box: Shape; def: KeypointSchema['classes'][string]; points: Map<string, Shape> };

/** Schema definition for `name` (own property only, so "constructor" never matches). */
export const schemaClass = (schema: KeypointSchema | null, name: string) =>
  schema && Object.hasOwn(schema.classes, name) ? schema.classes[name] : null;

const nextFreeGroup = (shapes: Shape[]) => {
  let max = -1;
  for (const s of shapes) if (s.group !== null && s.group > max) max = s.group;
  return max + 1;
};

const newGroup = (kind: Kind, label: string) =>
  kind === 'rectangle' && schemaClass(state.schema, label) ? nextFreeGroup(state.shapes) : null;

function instanceGroup(shape: Shape, shapes = state.shapes, schema = state.schema): number | null {
  if (shape.group === null || !schema) return null;
  if (shape.kind === 'rectangle' && schemaClass(schema, shape.label)) return shape.group;
  if (shape.kind === 'point' && shapes.some((b) => b.kind === 'rectangle' && b.group === shape.group && schemaClass(schema, b.label)))
    return shape.group;
  return null;
}

function nextMissingAfter(keypoints: string[], placed: { has(k: string): boolean }, after: string | null): string | null {
  const start = after === null ? -1 : keypoints.indexOf(after);
  if (start < 0) return keypoints.find((k) => !placed.has(k)) ?? null;
  for (let i = 1; i <= keypoints.length; i++) {
    const k = keypoints[(start + i) % keypoints.length];
    if (!placed.has(k)) return k;
  }
  return null;
}

function resolveInstance(
  shapes: Shape[],
  schema: KeypointSchema | null,
  group: number | null,
  preferredNext: string | null,
): { instance: number | null; nextKey: string | null } {
  if (group === null || !schema) return { instance: null, nextKey: null };
  const box = shapes.find((s) => s.kind === 'rectangle' && s.group === group && schemaClass(schema, s.label));
  if (!box) return { instance: null, nextKey: null };
  const def = schemaClass(schema, box.label)!;
  const placed = new Set(shapes.filter((s) => s.kind === 'point' && s.group === group && def.keypoints.includes(s.label)).map((s) => s.label));
  const nextKey =
    preferredNext !== null && def.keypoints.includes(preferredNext) && !placed.has(preferredNext)
      ? preferredNext
      : (def.keypoints.find((k) => !placed.has(k)) ?? null);
  return { instance: group, nextKey };
}

function relabel(target: Shape, label: string) {
  const group = target.group ?? newGroup(target.kind, label);
  const shapes = state.shapes.map((s) => (s === target ? { ...s, label, group } : s));
  commit(shapes);
  const nextGroup = state.selected === target.id ? instanceGroup({ ...target, label, group }, shapes) : state.instance;
  set(resolveInstance(shapes, state.schema, nextGroup, nextGroup === state.instance ? state.nextKey : null));
}

/** The active keypoint instance (its box, schema class and placed keypoints by name), or null. */
export function activeInstance(st = state): ActiveInstance | null {
  if (st.instance === null || !st.schema) return null;
  const box = st.shapes.find((s) => s.kind === 'rectangle' && s.group === st.instance && schemaClass(st.schema, s.label));
  if (!box) return null;
  const def = schemaClass(st.schema, box.label)!;
  const points = new Map<string, Shape>();
  for (const s of st.shapes) {
    if (s.kind === 'point' && s.group === box.group && def.keypoints.includes(s.label) && !points.has(s.label)) points.set(s.label, s);
  }
  return { box, def, points };
}

/** Places the active instance's NEXT keypoint with K-click (no label dialog); Shift sets difficult (occluded). */
export function placeKeypoint(point: Point, difficult: boolean) {
  if (!editable()) return;
  const inst = activeInstance();
  if (!inst) return;
  const name =
    state.nextKey && inst.def.keypoints.includes(state.nextKey) && !inst.points.has(state.nextKey)
      ? state.nextKey
      : (inst.def.keypoints.find((k) => !inst.points.has(k)) ?? null);
  if (!name) return;
  const shape: Shape = { id: ++shapeId, src: null, kind: 'point', label: name, points: [point], group: inst.box.group, difficult };
  if (!state.labels.includes(name)) set({ labels: [...state.labels, name] });
  const placed = new Set([...inst.points.keys(), name]);
  const nextKey = nextMissingAfter(inst.def.keypoints, placed, name);
  commit([...state.shapes, shape], shape.id);
  set({ instance: inst.box.group, nextKey });
}

/** N: skips NEXT to the following missing keypoint of the active instance (wraps). */
export function skipNextKeypoint() {
  const inst = activeInstance();
  if (!inst) return;
  const cur =
    state.nextKey && !inst.points.has(state.nextKey)
      ? state.nextKey
      : (inst.def.keypoints.find((k) => !inst.points.has(k)) ?? null);
  if (!cur) return;
  set({ nextKey: nextMissingAfter(inst.def.keypoints, inst.points, cur) });
}

/** Dock row click: a placed keypoint selects its point; a missing one becomes NEXT. */
export function chooseKeypoint(name: string) {
  const inst = activeInstance();
  if (!inst || !inst.def.keypoints.includes(name)) return;
  const existing = inst.points.get(name);
  if (existing) select(existing.id);
  else set({ nextKey: name });
}

/** H: toggles occluded (`difficult`) on the selected point (one undo step). */
export function toggleDifficult() {
  const shape = selectedShape();
  if (shape?.kind !== 'point' || !editable()) return;
  commit(state.shapes.map((s) => (s === shape ? { ...s, difficult: !s.difficult } : s)));
}

/** Writes the COCO-17 template keypoints.json into the open folder and activates it. */
export async function createKeypointSchema() {
  const { folder } = state;
  if (!folder) return;
  try {
    const schema = await bridge.createKeypointSchema(folder.id);
    if (state.folder?.id !== folder.id) return;
    set({ schema, schemaError: null, folder: { ...state.folder, schema, schemaError: undefined } });
  } catch (err) {
    if (state.folder?.id !== folder.id) return;
    set({ schemaError: errorKey(err, 'KEYPOINTS_SAVE_FAILED') });
  }
}
