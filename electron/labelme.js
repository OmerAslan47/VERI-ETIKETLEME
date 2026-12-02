// LabelMe / AnyLabeling label files for the 2D image editor (Electron-free; tests: labelme.test.js).
// One JSON next to each image (<image name>.json), the layout AnyLabeling reads and writes. Rectangles, polygons,
// rotated boxes (X-AnyLabeling "rotation") and points are editable, and so are the file's boolean top-level flags
// (image classes); every other shape, every unknown field and the file's other top-level fields are kept as read.
import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.bmp', '.webp'];
export const MAX_IMAGES = 200_000;
const MAX_SHAPES = 10_000;
const MAX_POINTS = 10_000;
const MAX_TOTAL_POINTS = 1_000_000;
const MAX_LABEL_LEN = 256;
const MAX_SIDE = 100_000;
const MAX_FLAGS = 1000;

/** @typedef {[number, number]} Point */
/** @typedef {{ src: number | null, kind: 'rectangle' | 'polygon' | 'rotation' | 'point', label: string, points: Point[], group: number | null, difficult: boolean }} EditShape */
/** @typedef {{ stamp: number | null, width: number, height: number, shapes: EditShape[], flags: Record<string, boolean> }} Edit */

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Natural order by path segment, like AnyLabeling's natsort: frame2 before frame10. @param {string} a @param {string} b */
export function comparePaths(a, b) {
  const x = a.split('/');
  const y = b.split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const order = collator.compare(x[i], y[i]);
    if (order !== 0) return order;
  }
  return x.length - y.length;
}

/** @param {string} imageFile */
export const labelPath = (imageFile) => path.join(path.dirname(imageFile), `${path.parse(imageFile).name}.json`);

/** @param {string} name */
export const isMaskFile = (name) => name.toLowerCase().endsWith('.mask.png');

/**
 * Images under dir and its subfolders (as AnyLabeling scans them), in natural order. `labeled`: a label file exists;
 * `masked`: a semantic mask file (<name>.mask.png) exists;
 * `shared`: another image in the same folder has the same name without extension (a.jpg, a.png), so both would
 * write the same a.json. An unreadable subfolder is skipped; an unreadable dir throws IMAGE2D_FOLDER_UNREADABLE.
 * @param {string} dir
 */
export async function listImages(dir, { limit = MAX_IMAGES } = {}) {
  /** @type {{ rel: string, file: string, labeled: boolean, masked: boolean, shared: boolean }[]} */
  const images = [];
  let truncated = false;
  /** @param {string} folder @param {string} rel */
  async function walk(folder, rel) {
    const entries = await readdir(folder, { withFileTypes: true });
    const files = entries.filter((e) => e.isFile()).map((e) => e.name);
    const lower = new Set(files.map((name) => name.toLowerCase()));
    const found = files.filter((name) => !isMaskFile(name) && IMAGE_EXTENSIONS.includes(path.extname(name).toLowerCase()));
    /** @type {Map<string, number>} */
    const stems = new Map();
    for (const name of found) {
      const stem = path.parse(name).name.toLowerCase();
      stems.set(stem, (stems.get(stem) ?? 0) + 1);
    }
    for (const name of found) {
      if (images.length >= limit) return void (truncated = true);
      const stem = path.parse(name).name.toLowerCase();
      images.push({
        rel: rel ? `${rel}/${name}` : name,
        file: path.join(folder, name),
        labeled: lower.has(`${stem}.json`),
        masked: lower.has(`${name.toLowerCase()}.mask.png`),
        shared: (stems.get(stem) ?? 0) > 1,
      });
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || truncated) continue;
      await walk(path.join(folder, entry.name), rel ? `${rel}/${entry.name}` : entry.name).catch(() => {});
    }
  }
  try {
    await walk(dir, '');
  } catch {
    throw new Error('IMAGE2D_FOLDER_UNREADABLE');
  }
  images.sort((a, b) => comparePaths(a.rel, b.rel));
  return { images, truncated };
}

/** @param {string} text */
function parseLabelFile(text) {
  let data;
  try {
    data = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new Error('LABEL_INVALID');
  }
  // AnyLabeling reads data["shapes"] without a default, so a file without it is not a label file.
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.shapes)) throw new Error('LABEL_INVALID');
  return /** @type {Record<string, unknown> & { shapes: unknown[] }} */ (data);
}

const isPoint = (/** @type {unknown} */ p) =>
  Array.isArray(p) && p.length === 2 && typeof p[0] === 'number' && typeof p[1] === 'number' && Number.isFinite(p[0]) && Number.isFinite(p[1]);

const isPlainObject = (/** @type {unknown} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** A group_id the editor edits: a non-negative safe integer. @param {unknown} v */
const isGroup = (v) => Number.isSafeInteger(v) && Number(v) >= 0;

/**
 * 4 points that form a rectangle within 0.05 px (opposite edges equal and opposite, adjacent edges at a right
 * angle), with edges of at least 0.01 px. Either winding.
 * @param {Point[]} points
 */
function isRectangle(points) {
  if (points.length !== 4) return false;
  const e = points.map((p, i) => [points[(i + 1) % 4][0] - p[0], points[(i + 1) % 4][1] - p[1]]);
  const len = (/** @type {number} */ x, /** @type {number} */ y) => Math.hypot(x, y);
  const [l0, l1] = [len(e[0][0], e[0][1]), len(e[1][0], e[1][1])];
  return (
    len(e[0][0] + e[2][0], e[0][1] + e[2][1]) <= 0.05 &&
    len(e[1][0] + e[3][0], e[1][1] + e[3][1]) <= 0.05 &&
    Math.abs(e[0][0] * e[1][0] + e[0][1] * e[1][1]) <= 0.05 * (l0 + l1) &&
    l0 >= 0.01 &&
    l1 >= 0.01
  );
}

/**
 * The editable form of one stored shape, or null when the editor keeps it untouched: another shape_type, or a
 * rectangle, polygon, rotation or point it cannot represent. A missing shape_type means polygon (LabelMe,
 * AnyLabeling). A rotation keeps its 4 points as stored (either winding). A point has exactly 1 point.
 * @param {unknown} value
 * `group`: the shape's group_id when it is a non-negative safe integer (X-AnyLabeling instance), else null;
 * `difficult`: the shape's difficult === true (an occluded keypoint).
 * @returns {{ kind: 'rectangle' | 'polygon' | 'rotation' | 'point', label: string, points: Point[], group: number | null, difficult: boolean } | null}
 */
export function editableShape(value) {
  if (!value || typeof value !== 'object') return null;
  const s = /** @type {Record<string, unknown>} */ (value);
  // The same label rules as checkEdit, so every shape the editor shows can be saved again.
  if (typeof s.label !== 'string' || !s.label.trim() || s.label.length > MAX_LABEL_LEN) return null;
  if (!Array.isArray(s.points) || !s.points.every(isPoint)) return null;
  const points = /** @type {Point[]} */ (s.points.map((p) => [p[0], p[1]]));
  const extra = { group: isGroup(s.group_id) ? /** @type {number} */ (s.group_id) : null, difficult: s.difficult === true };
  const type = s.shape_type ?? 'polygon';
  if (type === 'rectangle') {
    if (points.length !== 2 && points.length !== 4) return null;
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    // X-AnyLabeling stores 4 corners; a rotated quadrilateral is not an axis-aligned box.
    if (points.length === 4 && !points.every(([x, y]) => (x === x0 || x === x1) && (y === y0 || y === y1))) return null;
    return { kind: 'rectangle', label: s.label, points: [[x0, y0], [x1, y1]], ...extra };
  }
  if (type === 'polygon') {
    const [first, last] = [points[0], points.at(-1)];
    // AnyLabeling's SAM output repeats the first point at the end.
    if (points.length > 1 && first && last && first[0] === last[0] && first[1] === last[1]) points.pop();
    return points.length >= 3 && points.length <= MAX_POINTS ? { kind: 'polygon', label: s.label, points, ...extra } : null;
  }
  if (type === 'rotation') return isRectangle(points) ? { kind: 'rotation', label: s.label, points, ...extra } : null;
  if (type === 'point') return points.length === 1 ? { kind: 'point', label: s.label, points, ...extra } : null;
  return null;
}

/**
 * Splits stored shapes into the ones the editor edits (`src`: index in `stored`) and the ones it keeps as read:
 * other types, and shapes past the save limits, so every file the editor opens can be saved again.
 * @param {unknown[]} stored
 */
function splitShapes(stored) {
  /** @type {EditShape[]} */
  const shapes = [];
  /** @type {unknown[]} */
  const kept = [];
  let total = 0;
  stored.forEach((raw, src) => {
    const shape = editableShape(raw);
    if (shape && shapes.length < MAX_SHAPES && total + shape.points.length <= MAX_TOTAL_POINTS) {
      total += shape.points.length;
      shapes.push({ src, ...shape });
    } else kept.push(raw);
  });
  return { shapes, kept };
}

/**
 * Reads the label file of an image. `stamp` is the file's modification time (null: no file); a save passes it
 * back so a file changed elsewhere in between is not overwritten. `src` is the shape's index in `base`, the
 * shapes as read, which the caller keeps for writeLabels: after a save the file's order changes, `base` does not.
 * `flags`: the boolean entries of the file's top-level flags (image classes); other entries are kept on save.
 * Throws LABEL_INVALID (not JSON, no shapes list) or LABEL_UNREADABLE.
 * @param {string} imageFile
 */
export async function readLabels(imageFile) {
  const file = labelPath(imageFile);
  let mtime;
  let text;
  try {
    // stat before reading: a change in between makes the stamp older than the text, so a save is refused, not lost.
    mtime = (await stat(file)).mtimeMs;
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return { stamp: null, width: null, height: null, shapes: [], kept: 0, base: [], flags: {} };
    throw new Error('LABEL_UNREADABLE');
  }
  const data = parseLabelFile(text);
  const { shapes, kept } = splitShapes(data.shapes);
  const side = (/** @type {unknown} */ v) => (Number.isInteger(v) && Number(v) > 0 ? Number(v) : null);
  /** @type {Record<string, boolean>} */
  const flags = isPlainObject(data.flags) ? Object.fromEntries(Object.entries(/** @type {object} */ (data.flags)).filter(([, v]) => typeof v === 'boolean')) : {};
  return { stamp: mtime, width: side(data.imageWidth), height: side(data.imageHeight), shapes, kept: kept.length, base: data.shapes, flags };
}

const round = (/** @type {number} */ v) => Math.round(v * 100) / 100;

/**
 * Validates a save request from the page; rectangle, polygon and point coordinates are clamped to the image,
 * rotation points are not (a box read from a file may stick out and is saved as it is). Points are rounded to 2
 * decimals. `flags` (image classes) is optional; per shape `group` (null or a non-negative safe integer, default
 * null) and `difficult` (boolean, default false) too. Throws IMAGE2D_BAD_REQUEST.
 * @param {unknown} value
 * @returns {Edit}
 */
export function checkEdit(value) {
  const bad = () => new Error('IMAGE2D_BAD_REQUEST');
  if (!value || typeof value !== 'object') throw bad();
  const { stamp, width, height, shapes, flags = {} } = /** @type {Record<string, unknown>} */ (value);
  const side = (/** @type {unknown} */ v) => Number.isInteger(v) && Number(v) >= 1 && Number(v) <= MAX_SIDE;
  if (!(stamp === null || (typeof stamp === 'number' && Number.isFinite(stamp)))) throw bad();
  if (!side(width) || !side(height) || !Array.isArray(shapes) || shapes.length > MAX_SHAPES) throw bad();
  if (!isPlainObject(flags)) throw bad();
  const flagEntries = Object.entries(/** @type {object} */ (flags));
  const goodFlag = (/** @type {[string, unknown]} */ [k, v]) => typeof k === 'string' && !!k.trim() && k.length <= MAX_LABEL_LEN && typeof v === 'boolean';
  if (flagEntries.length > MAX_FLAGS || !flagEntries.every(goodFlag)) throw bad();
  const [w, h] = [Number(width), Number(height)];
  const exact = (/** @type {unknown} */ p) => {
    if (!isPoint(p)) throw bad();
    const [x, y] = /** @type {Point} */ (p);
    return /** @type {Point} */ ([round(x), round(y)]);
  };
  const clamp = (/** @type {unknown} */ p) => {
    if (!isPoint(p)) throw bad();
    const [x, y] = /** @type {Point} */ (p);
    return /** @type {Point} */ ([round(Math.min(Math.max(x, 0), w)), round(Math.min(Math.max(y, 0), h))]);
  };
  let total = 0;
  return {
    stamp,
    width: w,
    height: h,
    // Array.from visits the holes of a sparse array (map and every skip them), so a hole fails the checks.
    shapes: Array.from(shapes, (s) => {
      if (!s || typeof s !== 'object') throw bad();
      const { src, kind, label, points, group = null, difficult = false } = /** @type {Record<string, unknown>} */ (s);
      if (!(src === null || (Number.isInteger(src) && Number(src) >= 0))) throw bad();
      if (typeof label !== 'string' || !label.trim() || label.length > MAX_LABEL_LEN) throw bad();
      if (!(group === null || isGroup(group)) || typeof difficult !== 'boolean') throw bad();
      if (!Array.isArray(points) || points.length > MAX_POINTS || (total += points.length) > MAX_TOTAL_POINTS) throw bad();
      const base = { src: /** @type {number | null} */ (src), label, group: /** @type {number | null} */ (group), difficult };
      if (kind === 'rotation') {
        const pts = Array.from(points, exact);
        if (!isRectangle(pts)) throw bad();
        return { ...base, kind, points: pts };
      }
      const pts = Array.from(points, clamp);
      if (kind === 'point') {
        if (pts.length !== 1) throw bad();
        return { ...base, kind, points: pts };
      }
      if (kind === 'rectangle') {
        if (pts.length !== 2) throw bad();
        const [[ax, ay], [bx, by]] = pts;
        return { ...base, kind, points: [[Math.min(ax, bx), Math.min(ay, by)], [Math.max(ax, bx), Math.max(ay, by)]] };
      }
      if (kind !== 'polygon' || pts.length < 3 || pts.length > MAX_POINTS) throw bad();
      return { ...base, kind, points: pts };
    }),
    flags: /** @type {Record<string, boolean>} */ (Object.fromEntries(flagEntries)),
  };
}

/** X-AnyLabeling's `direction` of a rotation (label_converter calculate_rotation_theta): angle of p1 - p0 in [0, 2π).
 * @param {Point[]} points */
function direction([[x0, y0], [x1, y1]]) {
  let degrees = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;
  if (degrees < 0) degrees += 360;
  return (degrees / 360) * 2 * Math.PI;
}

/**
 * Writes the editor's shapes into the image's label file. The file is read again: if it changed since `stamp`
 * (or appeared, or was removed) nothing is written (LABEL_CONFLICT). A shape with `src` must keep the kind it was
 * read as and keeps every field of `base[src]` except label, points, shape_type, group_id (the editor's `group`) and
 * difficult (written when true or when the stored shape had it; a rotation also gets a new `direction`); the shapes of `base` the editor keeps follow, unchanged. A rectangle read with 4 corners is written
 * with 4. `edit.flags` is merged into the file's top-level flags (no keys: they stay as they are). No file is
 * created for an image without shapes and without a true flag. Written through a temporary file and a rename.
 * Returns the new stamp.
 * @param {string} imageFile
 * @param {Edit} edit checked by checkEdit
 * @param {{ version?: string, base?: unknown[] }} [options] `version`: the writing app, for a new file;
 *   `base`: the shapes readLabels returned when the image was opened (default: the file as it is now)
 */
export async function writeLabels(imageFile, edit, { version = '0.0.0', base } = {}) {
  const file = labelPath(imageFile);
  /** @type {(Record<string, unknown> & { shapes: unknown[] }) | null} */
  let current = null;
  let mtime = null;
  try {
    mtime = (await stat(file)).mtimeMs;
    current = parseLabelFile(await readFile(file, 'utf8'));
  } catch (err) {
    if (err instanceof Error && err.message === 'LABEL_INVALID') throw err;
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') throw new Error('LABEL_SAVE_FAILED');
  }
  if (mtime !== edit.stamp) throw new Error('LABEL_CONFLICT');
  const stored = base ?? current?.shapes ?? [];
  const split = splitShapes(stored);
  const editable = new Map(split.shapes.map((s) => [s.src, s.kind]));
  const used = new Set();
  /** @type {unknown[]} */
  const shapes = edit.shapes.map(({ src, kind, label, points, group, difficult }) => {
    /** @type {Record<string, unknown>} */
    let from = {};
    if (src !== null) {
      if (editable.get(src) !== kind || used.has(src)) throw new Error('IMAGE2D_BAD_REQUEST');
      used.add(src);
      from = /** @type {Record<string, unknown>} */ (stored[src]);
    }
    const four = kind === 'rectangle' && Array.isArray(from.points) && from.points.length === 4;
    const outPoints = four
      ? [[points[0][0], points[0][1]], [points[1][0], points[0][1]], [points[1][0], points[1][1]], [points[0][0], points[1][1]]]
      : points;
    const { label: _l, text, points: _p, group_id: _g, difficult: _f, shape_type: _t, flags, ...rest } = from;
    const { direction: _d, ...others } = rest;
    return {
      label,
      text: 'text' in from ? text : '',
      points: outPoints,
      group_id: group,
      // X-AnyLabeling's occluded flag: written when set, or when the stored shape had the field.
      ...(difficult || 'difficult' in from ? { difficult } : {}),
      shape_type: kind,
      flags: 'flags' in from ? flags : {},
      ...(kind === 'rotation' ? { direction: direction(points), ...others } : rest),
    };
  });
  shapes.push(...split.kept);
  const flagged = Object.keys(edit.flags).length > 0;
  if (!current && shapes.length === 0 && !Object.values(edit.flags).some((v) => v)) return { stamp: null };
  /** @type {Record<string, unknown>} */
  const top = flagged ? { flags: isPlainObject(current?.flags) ? { .../** @type {object} */ (current?.flags), ...edit.flags } : { ...edit.flags } } : {};
  const data = current
    ? { ...current, ...top, shapes, imageHeight: edit.height, imageWidth: edit.width }
    : { version, flags: { ...edit.flags }, shapes, imagePath: path.basename(imageFile), imageData: null, imageHeight: edit.height, imageWidth: edit.width };
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(tmp, file);
    return { stamp: (await stat(file)).mtimeMs };
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    throw new Error('LABEL_SAVE_FAILED');
  }
}
