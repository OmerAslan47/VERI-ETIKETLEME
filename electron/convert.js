// YOLO, COCO and LabelMe conversion, built like Datumaro and FiftyOne: one reader per format fills an intermediate
// dataset, one writer per format turns it into files, so a new format is one more reader and writer.
// No Electron imports, so Node tests can run it.
//
// Intermediate dataset: { categories: string[], images: Image[], warnings: Record<string, number> }
//   Image: { file: path relative to the image root ('/' separators), width, height, objects: Obj[] }
//   Obj:   { category: index into categories, bbox: [x, y, w, h] in pixels, polygon?: [x1, y1, …], obb?: [x1, y1, …, x4, y4] }
import { mkdir, open, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { start } from './ffmpeg.js';
import { editableShape, labelPath } from './labelme.js';

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.bmp', '.webp', '.tif', '.tiff']);
export const WARNINGS = [
  'missingImage', 'unknownClass', 'badBox', 'badPolygon', 'crowd', 'rle', 'keypoints', 'multiPolygon', 'noSize', 'noLabels',
  'duplicateName', 'badName', 'boxPolygon',
  'points', 'otherShape', 'imageFlags', 'badLabelFile', 'polygonAsBox', 'obbClipped',
];
/** @returns {Record<string, number>} */
const newWarnings = () => Object.fromEntries(WARNINGS.map((w) => [w, 0]));
/** @param {number} x */
const r2 = (x) => Math.round(x * 100) / 100;

/** @typedef {{ category: number, bbox: number[], polygon?: number[], obb?: number[] }} Obj */
/** @typedef {{ file: string, width: number, height: number, objects: Obj[], labelFile?: string | null, sourceId?: number | string }} Image */
/** @typedef {{ categories: string[], images: Image[], warnings: Record<string, number> }} Dataset */
/** @typedef {(code: string, file: string | null) => void} IssueCallback */

/**
 * A box clipped to the image; null when it is not a box or nothing is left inside the image.
 * @param {unknown} bbox
 * @param {{ width: number, height: number }} size
 */
function clipBox(bbox, { width, height }) {
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite)) return null;
  const [x, y, w, h] = bbox;
  const x1 = Math.max(0, x), y1 = Math.max(0, y), x2 = Math.min(width, x + w), y2 = Math.min(height, y + h);
  return x2 > x1 && y2 > y1 ? [x1, y1, x2 - x1, y2 - y1] : null;
}

/**
 * True when clipBox changed a kept box (partly outside the image), ignoring tiny IEEE-754 rounding noise.
 * @param {unknown} raw
 * @param {number[]} clipped
 */
function wasClipped(raw, clipped) {
  if (!Array.isArray(raw) || raw.length !== 4) return false;
  const eps = 1e-6;
  return (
    Math.abs(clipped[0] - raw[0]) > eps ||
    Math.abs(clipped[1] - raw[1]) > eps ||
    Math.abs(clipped[2] - raw[2]) > eps ||
    Math.abs(clipped[3] - raw[3]) > eps
  );
}

/** @param {number[]} p flat [x1, y1, x2, y2, …] */
function polygonArea(p) {
  let a = 0;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return Math.abs(a) / 2;
}

/**
 * Reads a COCO object-detection JSON. Category ids may have gaps (1, 3, 7 …); they become 0, 1, 2 … in id order.
 * @param {string} file
 * @param {{ onIssue?: IssueCallback }} [options]
 * @returns {Promise<Dataset>}
 */
export async function readCoco(file, { onIssue } = {}) {
  /** @type {any} */
  let json;
  try {
    json = JSON.parse((await readFile(file, 'utf8')).replace(/^\ufeff/, '')); // Windows tools often save a BOM
  } catch (err) {
    // One JSON.parse needs the whole file as one string. A larger file fails with a RangeError (measured in Node 24 and
    // Electron 45): "Invalid string length" above the V8 string limit (about 512 MB, 0x1fffffe8 characters), and
    // ERR_FS_FILE_TOO_LARGE above 2 GiB. JSON.parse itself throws SyntaxError, even for deep nesting. Such a file is
    // valid but too large, which the page says instead of "not a COCO file".
    throw new Error(err instanceof RangeError ? 'COCO_TOO_LARGE' : 'CONVERT_INVALID');
  }
  /** @param {any} x */
  const hasId = (x) => x !== null && typeof x === 'object' && (typeof x.id === 'number' || typeof x.id === 'string');
  /** @param {any[]} list */
  const uniqueIds = (list) => new Set(list.map((x) => x.id)).size === list.length;
  // Captions or other non-detection files lack these arrays (a known pitfall of COCO converters). Entries without an
  // id, file name or class name, or a repeated id, would put labels on the wrong image or class, so the file is refused.
  if (
    !Array.isArray(json?.images) || !Array.isArray(json.annotations) || !Array.isArray(json.categories) ||
    !json.images.every((/** @type {any} */ im) => hasId(im) && typeof im.file_name === 'string') ||
    !json.categories.every((/** @type {any} */ c) => hasId(c) && typeof c.name === 'string') ||
    !json.annotations.every((/** @type {any} */ a) => a !== null && typeof a === 'object') ||
    !uniqueIds(json.images) || !uniqueIds(json.categories)
  )
    throw new Error('CONVERT_INVALID');
  const warnings = newWarnings();
  /** Ids sort by number, also when written as text ("2" before "10"). @param {any} id */
  const order = (id) => (typeof id === 'string' && id.trim() !== '' && Number.isFinite(Number(id)) ? Number(id) : id);
  const categories = [...json.categories].sort((a, b) => {
    const x = order(a.id), y = order(b.id);
    if (typeof x !== typeof y) return typeof x === 'number' ? -1 : 1; // numbers first, so the order is total
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const classOf = new Map(categories.map((c, i) => [c.id, i]));
  /** @type {Image[]} */
  const images = [];
  /** @type {Map<unknown, Image>} */
  const imageOf = new Map();
  const sizeless = new Set();
  /** A number, or a string holding one (true or [] are not sizes). @param {unknown} v */
  const num = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN);
  for (const im of json.images) {
    const normFile = im.file_name.replaceAll('\\', '/');
    const width = num(im.width), height = num(im.height);
    if (![width, height].every((n) => Number.isFinite(n) && n > 0)) {
      warnings.noSize++;
      onIssue?.('noSize', normFile);
      sizeless.add(im.id);
      continue;
    }
    const image = { file: normFile, width, height, objects: [], sourceId: im.id };
    images.push(image);
    imageOf.set(im.id, image);
  }
  for (const a of json.annotations) {
    const image = imageOf.get(a.image_id);
    const category = classOf.get(a.category_id);
    if (!image) {
      if (!sizeless.has(a.image_id)) {
        warnings.missingImage++; // the labels of an image skipped for its size go with it
        onIssue?.('missingImage', null);
      }
    } else if (category === undefined) {
      warnings.unknownClass++;
      onIssue?.('unknownClass', image.file);
    } else if (a.iscrowd) {
      warnings.crowd++; // crowd regions mark groups, not single objects (Ultralytics skips them too)
      onIssue?.('crowd', image.file);
    } else {
      const bbox = clipBox(a.bbox, image);
      if (!bbox) {
        warnings.badBox++;
        onIssue?.('badBox', image.file);
        continue;
      }
      if (wasClipped(a.bbox, bbox)) onIssue?.('outOfBounds', image.file);
      /** @type {Obj} */
      const obj = { category, bbox };
      if (Array.isArray(a.segmentation)) {
        // A polygon needs 3 or more x, y pairs; any other part is dropped (the box stays) and counted.
        const parts = a.segmentation.filter(
          (/** @type {unknown} */ p) => Array.isArray(p) && p.length >= 6 && p.length % 2 === 0 && p.every(Number.isFinite),
        );
        if (parts.length < a.segmentation.length) {
          warnings.badPolygon++;
          onIssue?.('badPolygon', image.file);
        }
        if (parts.length > 1) {
          warnings.multiPolygon++;
          onIssue?.('multiPolygon', image.file);
        }
        if (parts.length) obj.polygon = parts.reduce((/** @type {number[]} */ big, /** @type {number[]} */ p) => (polygonArea(p) > polygonArea(big) ? p : big));
      } else if (a.segmentation) {
        warnings.rle++;
        onIssue?.('rle', image.file);
      }
      image.objects.push(obj);
    }
  }
  return { categories: categories.map((c) => String(c.name)), images, warnings };
}

/** Folder parts and name of an image path, without a drive letter, leading slashes, '.' or '..'. @param {string} file */
const safeParts = (file) => file.replace(/^[A-Za-z]:(?=[\\/]|$)/, '').split(/[\\/]+/).filter((p) => p && p !== '.' && p !== '..');
// Names Windows cannot hold: these characters (':' would even write into a hidden NTFS stream), or a trailing dot or
// space, which Windows drops (so "dir." and "dir" would become one folder).
const BAD_NAME = /[<>:"|?*\u0000-\u001f]|[. ]$/;

/**
 * Writes a label file for every image where Ultralytics looks for it (an empty file means background) and data.yaml.
 * @param {Dataset} dataset
 * @param {string} outDir
 * @param {{ polygons: boolean, obb?: boolean, onProgress?: (done: number, total: number) => void, signal?: AbortSignal }} options
 */
export async function writeYolo(dataset, outDir, { polygons, obb = false, onProgress, signal }) {
  const warnings = newWarnings();
  const seen = new Set();
  let images = 0, objects = 0;
  /** @param {number} v */
  const unit = (v) => Math.min(1, Math.max(0, v)).toFixed(6);
  for (const [i, im] of dataset.images.entries()) {
    if (signal?.aborted) throw new Error('CANCELLED');
    if (i % 100 === 0) onProgress?.(i, dataset.images.length);
    const parts = safeParts(im.file);
    if (!parts.length || parts.some((p) => BAD_NAME.test(p))) {
      warnings.badName++;
      continue;
    }
    // Where Ultralytics will look: an image in an "images" folder gets the "labels" folder beside it
    // (train/images/a.jpg → train/labels/a.txt), any other image a mirror under labels/ (sub/b.jpg → labels/sub/b.txt).
    const folders = parts.slice(0, -1);
    const at = folders.findLastIndex((f) => f.toLowerCase() === 'images'); // as readYolo finds them, so round trips land back
    const labelDir = at >= 0 ? [...folders.slice(0, at), 'labels', ...folders.slice(at + 1)] : ['labels', ...folders];
    const labelFile = path.join(outDir, ...labelDir, `${path.parse(parts[parts.length - 1]).name}.txt`);
    if (seen.has(labelFile.toLowerCase())) {
      warnings.duplicateName++; // a.jpg and a.png would share a.txt
      continue;
    }
    seen.add(labelFile.toLowerCase());
    const lines = im.objects.map((o) => {
      const [x, y, w, h] = o.bbox;
      if (obb) {
        if (!o.obb && o.polygon) warnings.polygonAsBox++;
        const corners = o.obb ?? [x, y, x + w, y, x + w, y + h, x, y + h];
        let clipped = false;
        const norm = corners.map((v, idx) => {
          const n = v / (idx % 2 ? im.height : im.width);
          if (n < 0 || n > 1) clipped = true;
          return unit(n);
        });
        if (clipped) warnings.obbClipped++;
        return [o.category, ...norm].join(' ');
      }
      if (!polygons) return [o.category, unit((x + w / 2) / im.width), unit((y + h / 2) / im.height), unit(w / im.width), unit(h / im.height)].join(' ');
      // Polygon mode writes a box as its 4 corners: Ultralytics reads a file with one polygon line as all polygons.
      if (!o.polygon) warnings.boxPolygon++;
      const p = o.polygon ?? [x, y, x + w, y, x + w, y + h, x, y + h];
      return [o.category, ...p.map((v, idx) => unit(v / (idx % 2 ? im.height : im.width)))].join(' ');
    });
    await mkdir(path.dirname(labelFile), { recursive: true });
    await writeFile(labelFile, lines.length ? `${lines.join('\n')}\n` : '');
    images++;
    objects += lines.length;
  }
  if (signal?.aborted) throw new Error('CANCELLED');
  const names = dataset.categories.map((n, i) => `  ${i}: ${JSON.stringify(n)}`).join('\n');
  await writeFile(
    path.join(outDir, 'data.yaml'),
    `# Written by VERI-ETIKETLEME. Add path, train and val (your image folders) before training.\nnc: ${dataset.categories.length}\nnames:\n${names}\n`,
  );
  return { images, objects, warnings };
}

/**
 * Writes annotations.json in COCO object-detection form; category ids start at 1.
 * @param {Dataset} dataset
 * @param {string} outDir
 * @param {{ polygons: boolean }} options
 */
export async function writeCoco(dataset, outDir, { polygons }) {
  let id = 0;
  const coco = {
    images: dataset.images.map((im, i) => ({ id: i + 1, file_name: im.file, width: im.width, height: im.height })),
    annotations: dataset.images.flatMap((im, i) =>
      im.objects.map((o) => {
        const polygon = polygons && o.polygon ? o.polygon : null;
        return {
          id: ++id, image_id: i + 1, category_id: o.category + 1, bbox: o.bbox.map(r2),
          area: r2(polygon ? polygonArea(polygon) : o.bbox[2] * o.bbox[3]), iscrowd: 0, segmentation: polygon ? [polygon.map(r2)] : [],
        };
      }),
    ),
    categories: dataset.categories.map((name, i) => ({ id: i + 1, name, supercategory: '' })),
  };
  // ASCII only, every other character as a JSON unicode escape, as Python's json.dump writes it: pycocotools opens the file in the
  // system code page on Windows (cp1254 for Turkish), which would garble raw UTF-8 names such as "görüntü".
  const ascii = JSON.stringify(coco).replace(/[^\x00-\x7e]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
  await writeFile(path.join(outDir, 'annotations.json'), ascii);
  return { images: coco.images.length, objects: coco.annotations.length, warnings: newWarnings() };
}

/** @param {string} p */
const isDir = (p) => stat(p).then((s) => s.isDirectory(), () => false);

/**
 * Image paths under root, relative to it, unsorted.
 * @param {string} root @param {string} [rel] @param {string[]} [found] @param {AbortSignal} [signal]
 */
export async function listImages(root, rel = '', found = [], signal) {
  if (signal?.aborted) throw new Error('CANCELLED'); // a deep folder tree can take a while to walk
  for (const entry of await readdir(path.join(root, rel), { withFileTypes: true })) {
    const child = path.join(rel, entry.name);
    if (entry.isDirectory()) await listImages(root, child, found, signal); // one shared list: spreading 100k+ names overflows the stack
    else if (!entry.name.toLowerCase().endsWith('.mask.png') && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) found.push(child);
  }
  return found;
}

// Escapes inside YAML "double quotes", a superset of JSON's; PyYAML writes non-ASCII as \xE7 or \U0001F600 by default.
/** @type {Record<string, string>} */
const ESCAPES = { 0: '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', ' ': ' ',
  '"': '"', '/': '/', '\\': '\\', N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029' };

// The YAML reader below must stay linear in the file size: a data.yaml comes from a downloaded dataset, and a pattern
// that backtracks would freeze the worker (the stop button cannot reach it). Hence loops and the patterns noted here.
const WS = ' \t\r\n';

/** Trims YAML whitespace only: spaces, tabs, line breaks (trim() and \s would also eat a U+00A0 in a name). A loop, as
 * the pattern [ \t\r\n]+$ rescans a long inner run of spaces from each of its characters. @param {string} s */
function ytrim(s) {
  let a = 0, b = s.length;
  while (a < b && WS.includes(s[a])) a++;
  while (b > a && WS.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

// A line break with the spaces and tabs around it, which folds into one space inside a multi-line scalar. A match starts
// only where a run of spaces starts (or right after an escaped space), so a long run without a line break is read once;
// the plain form [ \t]*\r?\n[ \t]* retries the run from each space.
const FOLD = /(?<!(?<!\\)[ \t])[ \t]*\r?\n[ \t]*|\r?\n[ \t]*/g;
// Inside "double quotes": an escape, or a line break that folds (FOLD).
const DOUBLE_PARTS = new RegExp(String.raw`\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|(\r?\n)[ \t]*|(.))|${FOLD.source}`, 'gs');

/** True when text holds only YAML whitespace and comments (# to the end of the line). @param {string} text */
const onlyComments = (text) => /^[ \t\r\n]*$/.test(text.replace(/#[^\n]*/g, ''));

/**
 * One YAML scalar: 'single' quoted ('' is a quote), "double" quoted (YAML escapes, which include the JSON ones writeYolo
 * writes) or plain, with an optional trailing comment. Undefined when it cannot be read.
 * @param {string} text
 */
function scalar(text) {
  const v = ytrim(text);
  const single = v.match(/^'((?:[^']|'')*)'/);
  if (single && onlyComments(v.slice(single[0].length))) return single[1].replace(FOLD, ' ').replaceAll("''", "'");
  const double = v.match(/^"((?:[^"\\]|\\.)*)"/s);
  if (double && onlyComments(v.slice(double[0].length))) {
    let ok = true;
    const value = double[1].replace(
      DOUBLE_PARTS,
      (m, x, u, U, joined, c) => {
        if (m[0] !== '\\') return ' '; // a line break inside the quotes folds into a space
        if (joined) return ''; // an escaped line break joins the lines (PyYAML wraps long names this way)
        const code = parseInt(x ?? u ?? U, 16);
        if (c === undefined && code <= 0x10ffff) return String.fromCodePoint(code);
        if (c !== undefined && c in ESCAPES) return ESCAPES[c];
        ok = false;
        return '';
      },
    );
    return ok ? value : undefined;
  }
  const comment = v.search(/[ \t\r\n]#/);
  if (comment >= 0 && !onlyComments(v.slice(comment))) return undefined; // text after a comment
  const plain = ytrim((comment < 0 ? v : v.slice(0, comment)).replace(FOLD, ' '));
  // A plain name cannot start with a YAML indicator (tag, anchor, alias, nested list …) or hold ": " (a mapping).
  return plain && !/^([!&*|>%@`#'",[\]{}]|[-?:]([ \t]|$))/.test(plain) && !/:([ \t]|$)/.test(plain) ? plain : undefined;
}

/**
 * The items of a YAML flow list "[a, 'b, c']" or map "{0: a}", which may run over several lines. Null if it never closes.
 * @param {string} text starts with '[' or '{'
 */
function flowItems(text) {
  const close = text[0] === '[' ? ']' : '}';
  const items = [];
  // The item so far, its last non-whitespace character, the character just before that one, and whether whitespace
  // follows it: enough to see where a value starts without reading the growing item again for every quote.
  let item = '', quote = '', last = '', before = '', spaced = false;
  /** @param {string} s */
  const add = (s) => {
    item += s;
    for (const c of s) {
      if (WS.includes(c)) spaced = true;
      else {
        before = spaced ? ' ' : last;
        last = c;
        spaced = false;
      }
    }
  };
  for (let i = 1; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"') add(ch + (text[++i] ?? ''));
      else if (ch === "'" && quote === "'" && text[i + 1] === "'") add(ch + text[++i]); // '' is a quote inside '…'
      else {
        add(ch);
        if (ch === quote) quote = '';
      }
    } else if ((ch === "'" || ch === '"') && (!last || (close === '}' && last === ':' && (spaced || before === "'" || before === '"')))) {
      quote = ch; // a quote opens only at the start of a value ("key: 'v'", "'k':'v'"), so "bird's" stays a plain name
      add(ch);
    } else if (ch === '#' && /[ \t\r\n]/.test(text[i - 1])) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end - 1; // a comment runs to the end of its line
    } else if ('[]{}'.includes(ch) && ch !== close) {
      return null; // nested or mismatched brackets are not class names
    } else if (ch === ',' || ch === close) {
      items.push(item);
      item = last = before = '';
      spaced = false;
      if (ch !== close) continue;
      if (!/^[ \t]*(#[^\n]*)?(\r?\n|$)/.test(text.slice(i + 1))) return null; // only a comment may follow on that line
      return items.length > 1 && !ytrim(items[items.length - 1]) ? items.slice(0, -1) : items; // "[a, b,]"
    } else add(ch);
  }
  return null;
}

/**
 * The items of a top-level key in a YAML file, in the forms PyYAML and Ultralytics write: a map (0: a; the item goes to
 * its index), a list (- a, indented or not) or a flow list or map ([a, b], {0: a}) over one or more lines. Undefined
 * when the key is missing; null when anything in it cannot be read, so callers report the file instead of guessing.
 * @param {string} yaml
 * @param {string} key
 * @returns {(string | undefined)[] | null | undefined}
 */
function yamlList(yaml, key) {
  const lines = yaml.replace(/^\ufeff/, '').split(/\r?\n/);
  const head = new RegExp(`^${key}[ \\t]*:`);
  const at = lines.findIndex((l) => head.test(l));
  if (at < 0) return undefined;
  if (lines.some((l, i) => i > at && head.test(l))) return null; // a repeated key (PyYAML would keep the last one)
  const value = ytrim(lines[at].replace(head, ''));
  const KEY = /^[ \t\r\n]*(['"]?)(\d+)\1[ \t]*:[ \t\r\n]*([\s\S]*)$/; // 0: a, also '0': a
  /** @type {[number, string][]} each item's index (-1 in a list) and text, which may run over several lines */
  const raw = [];
  if (value.startsWith('[') || value.startsWith('{')) {
    const items = flowItems([value, ...lines.slice(at + 1)].join('\n'));
    if (!items) return null;
    for (const item of items) {
      const pair = item.match(KEY);
      if (value[0] === '[') raw.push([-1, item]);
      else if (pair) raw.push([Number(pair[2]), pair[3]]);
      else return null;
    }
  } else if (value && !value.startsWith('#')) return null;
  else {
    let kind = '', indent = -1;
    for (const line of lines.slice(at + 1)) {
      const item = ytrim(line);
      if (!item) continue; // blank lines do not end the block
      const depth = (line.match(/^[ \t]*/) ?? [''])[0].length;
      if (raw.length && depth > indent) {
        raw[raw.length - 1][1] += `\n${item}`; // a long name wrapped onto the next line (PyYAML wraps at 80 columns)
        continue;
      }
      if (item.startsWith('#')) continue; // comment lines do not end the block either
      if (!depth && !/^-[ \t]/.test(item)) break; // the next top-level key does ("- a" may start at column 0)
      const listItem = item.match(/^-[ \t](.*)$/); // not [ \t]+(.*): with a U+2028 in the line it backtracks quadratically
      const pair = item.match(KEY);
      const itemKind = listItem ? 'list' : pair ? 'map' : '';
      if (!itemKind || (kind && kind !== itemKind) || (indent >= 0 && depth !== indent)) return null; // unreadable or mixed
      kind = itemKind;
      indent = depth;
      if (listItem) raw.push([-1, listItem[1]]);
      else if (pair) raw.push([Number(pair[2]), pair[3]]);
    }
  }
  if (raw[0]?.[0] === -1) return raw.map(([, text]) => scalar(text));
  // A map puts each item at its index (a repeated index keeps the last item, as in PyYAML). The indexes must be exactly
  // 0 … n-1: a missing or huge one makes the file unreadable instead of sizing an array by it.
  const byIndex = [...new Map(raw)].sort((a, b) => a[0] - b[0]);
  return byIndex.every(([index], i) => index === i) ? byIndex.map(([, text]) => scalar(text)) : null;
}

/**
 * Class names from the `names` key of a YOLO data.yaml (forms: see yamlList). Null when the key is missing or anything
 * in it cannot be read, so the caller reports NO_CLASSES instead of guessing names.
 * @param {string} yaml
 */
export function parseNames(yaml) {
  const names = yamlList(yaml, 'names');
  return names?.length && names.every((n) => typeof n === 'string' && n !== '') ? /** @type {string[]} */ (names) : null;
}

/** @param {string} dir */
export async function readClassNames(dir) {
  const yaml = await readFile(path.join(dir, 'data.yaml'), 'utf8').catch(() => null);
  const fromYaml = yaml === null ? null : parseNames(yaml);
  if (fromYaml) return fromYaml;
  for (const name of ['classes.txt', 'obj.names']) {
    const list = (await readFile(path.join(dir, name), 'utf8').catch(() => ''))
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (list.length) return list;
  }
  throw new Error('NO_CLASSES');
}

/** True when EXIF says the image is shown turned by 90° (orientation 5–8). @param {Buffer} tiff */
function exifTurned(tiff) {
  try {
    const le = tiff.toString('latin1', 0, 2) === 'II';
    /** @param {number} o */
    const u16 = (o) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
    const ifd = le ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
    for (let i = 0, n = u16(ifd); i < n; i++) if (u16(ifd + 2 + i * 12) === 0x0112) return u16(ifd + 2 + i * 12 + 8) >= 5;
  } catch {}
  return false;
}

/**
 * Displayed width and height: from the PNG or JPEG header (JPEG EXIF rotation applied, as labeling tools show it),
 * other formats through ffprobe. Null when unreadable.
 * @param {string} file
 */
export async function imageSize(file) {
  /** @param {number} width @param {number} height */
  const size = (width, height) => (width > 0 && height > 0 ? { width, height } : null);
  const fh = await open(file, 'r');
  try {
    const head = Buffer.alloc(24);
    const { bytesRead: got } = await fh.read(head, 0, 24, 0);
    if (head.readUInt32BE(0) === 0x89504e47) return got === 24 ? size(head.readUInt32BE(16), head.readUInt32BE(20)) : null;
    if (head[0] === 0xff && head[1] === 0xd8) {
      let turned = false;
      const seg = Buffer.alloc(9);
      for (let pos = 2, fill = 0; ; ) {
        const { bytesRead } = await fh.read(seg, 0, 9, pos);
        if (bytesRead < 9 || seg[0] !== 0xff) return null;
        const marker = seg[1];
        if (marker === 0xff) {
          if (++fill > 64) return null; // fill bytes before a marker; a long run means a broken file
          pos++;
          continue;
        }
        fill = 0;
        const length = seg.readUInt16BE(2);
        if (length < 2) return null;
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          if (length < 8) return null; // too short to hold the height and width
          const width = seg.readUInt16BE(7), height = seg.readUInt16BE(5);
          return turned ? size(height, width) : size(width, height);
        }
        if (marker === 0xe1) {
          const app = Buffer.alloc(length - 2);
          await fh.read(app, 0, app.length, pos + 4);
          if (app.toString('latin1', 0, 6) === 'Exif\0\0') turned = exifTurned(app.subarray(6));
        }
        pos += 2 + length;
      }
    }
  } finally {
    await fh.close();
  }
  const { child, done } = start('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]);
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const { code } = await done;
  const [width, height] = out.trim().split(',').map(Number);
  return code === 0 && width > 0 && height > 0 ? { width, height } : null;
}

/**
 * Reads a YOLO dataset folder (images/ + labels/, split folders such as train/images + train/labels, or labels next
 * to the images), with class names from data.yaml or classes.txt. Lines are boxes "c cx cy w h" or polygons
 * "c x1 y1 x2 y2 …" (an OBB line's 4 corners read as a polygon), normalized to 0–1; in a pose dataset the box in front
 * of the keypoints is read.
 * @param {string} dir
 * @param {{ onProgress?: (done: number, total: number) => void, signal?: AbortSignal, onIssue?: IssueCallback }} [options]
 * @returns {Promise<Dataset>}
 */
export async function readYolo(dir, { onProgress, signal, onIssue } = {}) {
  if (signal?.aborted) throw new Error('CANCELLED');
  const root = (await isDir(path.join(dir, 'images'))) ? path.join(dir, 'images') : dir;
  const labelsRoot = (await isDir(path.join(dir, 'labels'))) ? path.join(dir, 'labels') : root;
  const categories = await readClassNames(dir);
  // A pose dataset (data.yaml kpt_shape: [k, d], in any form YAML allows) puts k × d keypoint values after each box;
  // COCO detection keeps the box. A kpt_shape that cannot be read stops here instead of misreading every line.
  const shape = yamlList(await readFile(path.join(dir, 'data.yaml'), 'utf8').catch(() => ''), 'kpt_shape');
  if (shape !== undefined && !(shape?.length === 2 && [...shape].every((n) => /^[1-9]\d*$/.test(n ?? '')))) throw new Error('CONVERT_INVALID');
  const keypoints = shape ? Number(shape[0]) * Number(shape[1]) : 0;
  const warnings = newWarnings();
  /** @type {Image[]} */
  const images = [];
  const files = (await listImages(root, '', [], signal)).sort();
  for (const [i, rel] of files.entries()) {
    if (signal?.aborted) throw new Error('CANCELLED');
    if (i % 100 === 0) onProgress?.(i, files.length);
    const relSlash = rel.split(path.sep).join('/');
    const size = await imageSize(path.join(root, rel)).catch(() => null);
    if (!size) {
      warnings.noSize++;
      onIssue?.('noSize', relSlash);
      continue;
    }
    const { dir: sub, name } = path.parse(rel);
    // Labels are looked up as Ultralytics does: the last "images" folder in the path becomes "labels" (also in split
    // layouts: train/images/a.jpg → train/labels/a.txt), then labels/ beside a flat image folder, then next to the image.
    const folders = path.relative(dir, path.join(root, sub)).split(path.sep);
    const at = folders.findLastIndex((f) => f.toLowerCase() === 'images');
    const label = `${name}.txt`;
    const tries = new Set([
      ...(at >= 0 ? [path.join(dir, ...folders.slice(0, at), 'labels', ...folders.slice(at + 1), label)] : []),
      path.join(labelsRoot, sub, label),
      path.join(root, sub, label),
    ]);
    /** @type {string | null} */
    let text = null;
    /** @type {string | null} */
    let labelFile = null;
    for (const file of tries) {
      const read = await readFile(file, 'utf8').catch(() => null);
      if (read !== null) {
        text = read;
        labelFile = path.resolve(file);
        break;
      }
    }
    if (text === null) {
      warnings.noLabels++;
      onIssue?.('noLabels', relSlash);
    }
    /** @type {Obj[]} */
    const objects = [];
    for (const line of (text ?? '').split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [category, ...v] = line.trim().split(/\s+/).map(Number);
      if (!Number.isInteger(category) || category < 0 || category >= categories.length) {
        warnings.unknownClass++;
        onIssue?.('unknownClass', relSlash);
        continue;
      }
      const pose = keypoints > 0 && v.length === 4 + keypoints && v.every(Number.isFinite);
      if (pose) v.length = 4; // the box; its keypoints have no place in COCO detection
      const shapeOk = v.length === 4 || (!keypoints && v.length >= 6 && v.length % 2 === 0);
      if (!shapeOk || !v.every((n) => Number.isFinite(n) && n >= -0.001 && n <= 1.001)) {
        warnings.badBox++;
        onIssue?.('badBox', relSlash);
        continue;
      }
      /** @type {number[] | undefined} */
      let polygon;
      /** @type {number[]} */
      let rawBox;
      if (v.length === 4) {
        const [cx, cy, w, h] = v;
        rawBox = [(cx - w / 2) * size.width, (cy - h / 2) * size.height, w * size.width, h * size.height];
      } else {
        polygon = v.map((n, idx) => Math.min(1, Math.max(0, n)) * (idx % 2 ? size.height : size.width));
        const xs = polygon.filter((_, idx) => idx % 2 === 0), ys = polygon.filter((_, idx) => idx % 2 === 1);
        const x0 = Math.min(...xs), y0 = Math.min(...ys);
        rawBox = [x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0];
      }
      const bbox = clipBox(rawBox, size);
      if (!bbox) {
        warnings.badBox++;
        onIssue?.('badBox', relSlash);
      } else {
        if (wasClipped(rawBox, bbox)) onIssue?.('outOfBounds', relSlash);
        objects.push(polygon ? { category, bbox, polygon } : { category, bbox });
        if (pose) {
          warnings.keypoints++; // counted only for a box that was kept
          onIssue?.('keypoints', relSlash);
        }
      }
    }
    images.push({ file: relSlash, width: size.width, height: size.height, objects, labelFile });
  }
  if (signal?.aborted) throw new Error('CANCELLED');
  if (!images.length && !warnings.noSize) throw new Error('CONVERT_INVALID');
  return { categories, images, warnings };
}

/** Deterministic Unicode code-point order (locale-independent). @param {string} a @param {string} b */
function compareCodePoints(a, b) {
  const ai = a[Symbol.iterator](), bi = b[Symbol.iterator]();
  for (;;) {
    const x = ai.next(), y = bi.next();
    if (x.done || y.done) return x.done && y.done ? 0 : x.done ? -1 : 1;
    const d = /** @type {number} */ (x.value.codePointAt(0)) - /** @type {number} */ (y.value.codePointAt(0));
    if (d !== 0) return d;
  }
}

/**
 * Reads a LabelMe / AnyLabeling folder (one .json next to each image, as the 2D editor writes; imagePath inside the
 * JSON is ignored). Images without a .json are background; broken JSON skips the image (badLabelFile). Categories are
 * the unique kept labels sorted by Unicode code point.
 * @param {string} dir
 * @param {{ onProgress?: (done: number, total: number) => void, signal?: AbortSignal, onIssue?: IssueCallback }} [options]
 * @returns {Promise<Dataset>}
 */
export async function readLabelme(dir, { onProgress, signal, onIssue } = {}) {
  if (signal?.aborted) throw new Error('CANCELLED');
  const warnings = newWarnings();
  const files = (await listImages(dir, '', [], signal)).sort();
  /** @type {{ file: string, width: number, height: number, labelFile: string | null, objects: { label: string, bbox: number[], polygon?: number[], obb?: number[] }[] }[]} */
  const rawImages = [];
  /** @type {Set<string>} */
  const labels = new Set();
  /** @param {unknown} v */
  const positive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  for (const [i, rel] of files.entries()) {
    if (signal?.aborted) throw new Error('CANCELLED');
    if (i % 100 === 0) onProgress?.(i, files.length);
    const relSlash = rel.split(path.sep).join('/');
    const file = path.join(dir, rel);
    const lblPath = path.resolve(labelPath(file));
    /** @type {string | null} */
    let text = null;
    try {
      text = await readFile(lblPath, 'utf8');
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') {
        warnings.badLabelFile++;
        onIssue?.('badLabelFile', relSlash);
        continue;
      }
    }
    /** @type {Record<string, unknown> | null} */
    let data = null;
    if (text !== null) {
      try {
        const parsed = JSON.parse(text.replace(/^\ufeff/, ''));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
        if (parsed.shapes !== undefined && !Array.isArray(parsed.shapes)) throw new Error();
        data = parsed;
      } catch {
        warnings.badLabelFile++;
        onIssue?.('badLabelFile', relSlash);
        continue;
      }
    }
    const size =
      data && positive(data.imageWidth) && positive(data.imageHeight)
        ? { width: /** @type {number} */ (data.imageWidth), height: /** @type {number} */ (data.imageHeight) }
        : await imageSize(file).catch(() => null);
    if (!size) {
      warnings.noSize++;
      onIssue?.('noSize', relSlash);
      continue;
    }
    if (data?.flags && typeof data.flags === 'object' && !Array.isArray(data.flags) && Object.values(data.flags).some((v) => v === true)) {
      warnings.imageFlags++;
      onIssue?.('imageFlags', relSlash);
    }
    /** @type {{ label: string, bbox: number[], polygon?: number[], obb?: number[] }[]} */
    const objects = [];
    for (const raw of /** @type {unknown[]} */ (data?.shapes ?? [])) {
      const shape = editableShape(raw);
      if (!shape) {
        warnings.otherShape++;
        onIssue?.('otherShape', relSlash);
        continue;
      }
      if (shape.kind === 'point') {
        warnings.points++;
        onIssue?.('points', relSlash);
        continue;
      }
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [px, py] of shape.points) {
        if (px < x0) x0 = px;
        if (py < y0) y0 = py;
        if (px > x1) x1 = px;
        if (py > y1) y1 = py;
      }
      const rawBox = [x0, y0, x1 - x0, y1 - y0];
      const bbox = clipBox(rawBox, size);
      if (!bbox) {
        warnings.badBox++;
        onIssue?.('badBox', relSlash);
        continue;
      }
      if (wasClipped(rawBox, bbox)) onIssue?.('outOfBounds', relSlash);
      labels.add(shape.label);
      if (shape.kind === 'rectangle') objects.push({ label: shape.label, bbox });
      else if (shape.kind === 'polygon') objects.push({ label: shape.label, bbox, polygon: shape.points.flat() });
      else {
        const corners = shape.points.flat();
        objects.push({ label: shape.label, bbox, polygon: corners, obb: [...corners] });
      }
    }
    rawImages.push({ file: relSlash, width: size.width, height: size.height, labelFile: text !== null ? lblPath : null, objects });
  }
  if (signal?.aborted) throw new Error('CANCELLED');
  if (!rawImages.length && !warnings.noSize && !warnings.badLabelFile) throw new Error('CONVERT_INVALID');
  const categories = [...labels].sort(compareCodePoints);
  const classOf = new Map(categories.map((c, i) => [c, i]));
  const images = rawImages.map(({ file, width, height, labelFile, objects }) => ({
    file,
    width,
    height,
    labelFile,
    objects: objects.map(({ label, bbox, polygon, obb }) => ({
      category: /** @type {number} */ (classOf.get(label)),
      bbox,
      ...(polygon ? { polygon } : {}),
      ...(obb ? { obb } : {}),
    })),
  }));
  return { categories, images, warnings };
}
