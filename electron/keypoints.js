// Keypoint skeleton schema of a 2D image folder (Electron-free; tests: keypoints.test.js).
// `keypoints.json` in the folder root names, per instance class, its keypoints and the skeleton edges between them:
// { "classes": { "person": { "keypoints": ["nose", ...], "skeleton": [["nose", "left_eye"], ...] } } }.
// Instances are stored the X-AnyLabeling way (labelme.js): a rectangle with a group_id, its keypoints point shapes
// with the same group_id and the keypoint name as label.
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { writeExclusiveDurable } from './durable.js';

export const SCHEMA_FILE = 'keypoints.json';
const MAX_BYTES = 1024 * 1024;
const MAX_CLASSES = 100;
const MAX_KEYPOINTS = 100;
const MAX_EDGES = 500;
const MAX_NAME = 256;

/** @typedef {{ keypoints: string[], skeleton: [string, string][] }} KeypointClass */
/** @typedef {{ classes: Record<string, KeypointClass> }} KeypointSchema */

const COCO_KEYPOINTS = [
  'nose', 'left_eye', 'right_eye', 'left_ear', 'right_ear', 'left_shoulder', 'right_shoulder', 'left_elbow',
  'right_elbow', 'left_wrist', 'right_wrist', 'left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_ankle', 'right_ankle',
];
// COCO's person skeleton (1-based keypoint numbers), written as names.
const COCO_SKELETON = [
  [16, 14], [14, 12], [17, 15], [15, 13], [12, 13], [6, 12], [7, 13], [6, 7], [6, 8], [7, 9], [8, 10], [9, 11],
  [2, 3], [1, 2], [1, 3], [2, 4], [3, 5], [4, 6], [5, 7],
];
export const COCO17_TEMPLATE = {
  classes: { person: { keypoints: COCO_KEYPOINTS, skeleton: COCO_SKELETON.map(([a, b]) => [COCO_KEYPOINTS[a - 1], COCO_KEYPOINTS[b - 1]]) } },
};

const isPlainObject = (/** @type {unknown} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** A trimmed, non-empty name of at most 256 characters, or null. @param {unknown} v */
const nameOf = (v) => (typeof v === 'string' && v.trim() && v.trim().length <= MAX_NAME ? v.trim() : null);

/**
 * Validates a parsed schema and returns it with names trimmed and `skeleton` always present. Throws
 * KEYPOINTS_INVALID: not an object with `classes`; 0 or more than 100 classes; a bad or repeated (after trimming)
 * class name; `keypoints` not 1–100 unique names; `skeleton` not a list of at most 500 pairs of two different
 * keypoint names of the class, or with an edge twice (a-b equals b-a).
 * @param {unknown} value
 * @returns {KeypointSchema}
 */
export function checkSchema(value) {
  const bad = () => new Error('KEYPOINTS_INVALID');
  if (!isPlainObject(value) || !isPlainObject(/** @type {{ classes?: unknown }} */ (value).classes)) throw bad();
  const entries = Object.entries(/** @type {object} */ (/** @type {{ classes: object }} */ (value).classes));
  if (entries.length < 1 || entries.length > MAX_CLASSES) throw bad();
  /** @type {[string, KeypointClass][]} */
  const classes = [];
  for (const [rawName, def] of entries) {
    const name = nameOf(rawName);
    if (!name || classes.some(([n]) => n === name) || !isPlainObject(def)) throw bad();
    const { keypoints, skeleton = [] } = /** @type {{ keypoints?: unknown, skeleton?: unknown }} */ (def);
    if (!Array.isArray(keypoints) || keypoints.length < 1 || keypoints.length > MAX_KEYPOINTS) throw bad();
    const names = Array.from(keypoints, nameOf);
    if (names.some((n) => n === null) || new Set(names).size !== names.length) throw bad();
    if (!Array.isArray(skeleton) || skeleton.length > MAX_EDGES) throw bad();
    const known = new Set(names);
    const seen = new Set();
    /** @type {[string, string][]} */
    const edges = Array.from(skeleton, (pair) => {
      if (!Array.isArray(pair) || pair.length !== 2) throw bad();
      const [a, b] = [nameOf(pair[0]), nameOf(pair[1])];
      if (!a || !b || a === b || !known.has(a) || !known.has(b)) throw bad();
      const key = JSON.stringify([a, b].sort());
      if (seen.has(key)) throw bad();
      seen.add(key);
      return [a, b];
    });
    classes.push([name, { keypoints: /** @type {string[]} */ (names), skeleton: edges }]);
  }
  return { classes: Object.fromEntries(classes) };
}

/**
 * The folder's schema: null when `keypoints.json` does not exist. Throws KEYPOINTS_INVALID when it cannot be read,
 * is larger than 1 MB, is not JSON or fails checkSchema.
 * @param {string} dir
 * @returns {Promise<KeypointSchema | null>}
 */
export async function readSchema(dir) {
  const file = path.join(dir, SCHEMA_FILE);
  let text;
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_BYTES) throw new Error('KEYPOINTS_INVALID');
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return null;
    throw new Error('KEYPOINTS_INVALID');
  }
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('KEYPOINTS_INVALID'); // grew between stat and read
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('KEYPOINTS_INVALID');
  }
  return checkSchema(data);
}

/**
 * Writes the COCO-17 person template as `keypoints.json` into dir (pretty-printed UTF-8) and returns it validated.
 * Never overwrites: an existing file throws KEYPOINTS_EXISTS; another write error KEYPOINTS_SAVE_FAILED.
 * @param {string} dir
 */
export async function createSchema(dir) {
  try {
    await writeExclusiveDurable(path.join(dir, SCHEMA_FILE), `${JSON.stringify(COCO17_TEMPLATE, null, 2)}\n`);
  } catch (err) {
    throw new Error(/** @type {NodeJS.ErrnoException} */ (err).code === 'EEXIST' ? 'KEYPOINTS_EXISTS' : 'KEYPOINTS_SAVE_FAILED');
  }
  return checkSchema(COCO17_TEMPLATE);
}
