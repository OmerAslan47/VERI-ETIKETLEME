// Pure class-mapping engine for a single detection dataset (rename, merge, drop, explicit target order).
// No Electron imports, so Node tests and worker threads can run it directly.
// Spec (class-map.json): { schemaVersion: 1, rules: { [exactSourceName]: targetName | null },
//   targetClasses?: string[], defaultAction?: 'keep' | 'drop', emptyImages?: 'keep' | 'drop' }

const ALLOWED_KEYS = new Set(['schemaVersion', 'rules', 'targetClasses', 'defaultAction', 'emptyImages']);
const MAX_RULES = 10000;
const MAX_TARGET_LEN = 256;

/** @typedef {import('./convert.js').Dataset} Dataset */
/** @typedef {import('./convert.js').Image} Image */
/** @typedef {import('./convert.js').Obj} Obj */
/** @typedef {{ schemaVersion: 1, rules: Record<string, string | null>, targetClasses?: string[], defaultAction: 'keep' | 'drop', emptyImages: 'keep' | 'drop' }} ClassMapSpec */
/** @typedef {{ name: string, objects: number }} ClassCount */
/** @typedef {{ name: string, objects: number, target: string | null }} SourceMapping */
/** @typedef {{ classes: ClassCount[], sources: SourceMapping[], droppedObjects: number, unusedRules: string[], emptyTargets: string[] }} MapPreview */
/** @typedef {MapPreview & { becameEmpty: number, droppedImages: number }} MapReport */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isPlainObject = (value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * Validates and trims a target class name (non-empty, at most 256 characters).
 * @param {unknown} value
 * @returns {string}
 */
function cleanTarget(value) {
  if (typeof value !== 'string') throw new Error('MAP_INVALID');
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_TARGET_LEN) throw new Error('MAP_INVALID');
  return trimmed;
}

/**
 * Validates and normalizes a class-map spec. Throws MAP_INVALID on any shape or value error.
 * @param {unknown} spec
 * @returns {ClassMapSpec}
 */
export function validateSpec(spec) {
  if (!isPlainObject(spec)) throw new Error('MAP_INVALID');
  for (const key of Object.keys(spec)) {
    if (!ALLOWED_KEYS.has(key)) throw new Error('MAP_INVALID');
  }
  if (spec.schemaVersion !== 1) throw new Error('MAP_INVALID');

  const defaultAction = spec.defaultAction === undefined ? 'keep' : spec.defaultAction;
  if (defaultAction !== 'keep' && defaultAction !== 'drop') throw new Error('MAP_INVALID');

  const emptyImages = spec.emptyImages === undefined ? 'keep' : spec.emptyImages;
  if (emptyImages !== 'keep' && emptyImages !== 'drop') throw new Error('MAP_INVALID');

  /** @type {string[] | undefined} */
  let targetClasses;
  if (spec.targetClasses !== undefined) {
    if (!Array.isArray(spec.targetClasses)) throw new Error('MAP_INVALID');
    const seen = new Set();
    targetClasses = [];
    for (const raw of spec.targetClasses) {
      const name = cleanTarget(raw);
      if (seen.has(name)) throw new Error('MAP_INVALID');
      seen.add(name);
      targetClasses.push(name);
    }
  }

  if (!isPlainObject(spec.rules)) throw new Error('MAP_INVALID');
  const entries = Object.entries(spec.rules);
  if (entries.length > MAX_RULES) throw new Error('MAP_INVALID');
  /** @type {Record<string, string | null>} */
  const rules = {};
  for (const [sourceName, rawTarget] of entries) {
    const value = rawTarget === null ? null : cleanTarget(rawTarget);
    // defineProperty keeps even '__proto__' as an own data property without mutating the prototype.
    Object.defineProperty(rules, sourceName, { value, enumerable: true, writable: true, configurable: true });
  }

  return targetClasses !== undefined
    ? { schemaVersion: 1, defaultAction, emptyImages, targetClasses, rules }
    : { schemaVersion: 1, defaultAction, emptyImages, rules };
}

/**
 * Parses JSON text into a validated ClassMapSpec. Strips an optional UTF-8 BOM.
 * @param {string} text
 * @returns {ClassMapSpec}
 */
export function parseClassMap(text) {
  if (typeof text !== 'string') throw new Error('MAP_INVALID');
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^\ufeff/, ''));
  } catch {
    throw new Error('MAP_INVALID');
  }
  return validateSpec(parsed);
}

/**
 * Serializes a ClassMapSpec to UTF-8 JSON with 2-space indent and trailing newline.
 * @param {unknown} spec
 * @returns {string}
 */
export function serializeClassMap(spec) {
  return `${JSON.stringify(validateSpec(spec), null, 2)}\n`;
}

/**
 * Finds groups of names that collide after NFC normalization, trimming and collapsing inner whitespace,
 * when equal under toLowerCase() OR under toLocaleLowerCase('tr'). Returns groups of 2+ original names in source order.
 * @param {readonly string[]} names
 * @returns {string[][]}
 */
export function findCollisions(names) {
  const parent = names.map((_, i) => i);
  /** @param {number} i @returns {number} */
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  /** @param {number} a @param {number} b */
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      if (ra < rb) parent[rb] = ra;
      else parent[ra] = rb;
    }
  };

  /** @type {Map<string, number>} */
  const byLower = new Map();
  /** @type {Map<string, number>} */
  const byTr = new Map();
  for (let i = 0; i < names.length; i++) {
    const base = names[i].normalize('NFC').trim().replace(/\s+/g, ' ');
    const kLower = base.toLowerCase();
    const kTr = base.toLocaleLowerCase('tr');
    const prevLower = byLower.get(kLower);
    if (prevLower !== undefined) union(prevLower, i);
    else byLower.set(kLower, i);
    const prevTr = byTr.get(kTr);
    if (prevTr !== undefined) union(prevTr, i);
    else byTr.set(kTr, i);
  }

  /** @type {Map<number, string[]>} */
  const groups = new Map();
  for (let i = 0; i < names.length; i++) {
    const root = find(i);
    let group = groups.get(root);
    if (!group) {
      group = [];
      groups.set(root, group);
    }
    group.push(names[i]);
  }
  return [...groups.values()].filter((g) => g.length >= 2);
}

/**
 * Shared planning helper used by both previewClassMap and applyClassMap so output order and counts match identically.
 * Output order: targetClasses first (kept even with 0 objects), then every other target in source category order.
 * @param {readonly ClassCount[]} sourceClasses
 * @param {ClassMapSpec} spec
 */
function buildPlan(sourceClasses, spec) {
  /** @type {(string | null)[]} */
  const resolved = sourceClasses.map(({ name }) => {
    if (Object.hasOwn(spec.rules, name)) return spec.rules[name];
    return spec.defaultAction === 'keep' ? name : null;
  });

  /** @type {string[]} */
  const outputNames = [];
  /** @type {Map<string, number>} */
  const indexByName = new Map();
  for (const name of spec.targetClasses ?? []) {
    indexByName.set(name, outputNames.length);
    outputNames.push(name);
  }
  for (const target of resolved) {
    if (target !== null && !indexByName.has(target)) {
      indexByName.set(target, outputNames.length);
      outputNames.push(target);
    }
  }
  if (outputNames.length === 0) throw new Error('MAP_NO_CLASSES');

  const counts = new Array(outputNames.length).fill(0);
  let droppedObjects = 0;
  /** @type {(number | null)[]} */
  const sourceToTarget = [];
  /** @type {SourceMapping[]} */
  const sources = [];
  for (let i = 0; i < sourceClasses.length; i++) {
    const { name, objects } = sourceClasses[i];
    const target = resolved[i];
    sources.push({ name, objects, target });
    if (target === null) {
      droppedObjects += objects;
      sourceToTarget.push(null);
    } else {
      const idx = /** @type {number} */ (indexByName.get(target));
      counts[idx] += objects;
      sourceToTarget.push(idx);
    }
  }

  /** @type {ClassCount[]} */
  const classes = outputNames.map((name, i) => ({ name, objects: counts[i] }));
  const sourceNameSet = new Set(sourceClasses.map((c) => c.name));
  const unusedRules = Object.keys(spec.rules).filter((key) => !sourceNameSet.has(key));
  const emptyTargets = classes.filter((c) => c.objects === 0).map((c) => c.name);

  return {
    outputNames,
    sourceToTarget,
    preview: /** @type {MapPreview} */ ({ classes, sources, droppedObjects, unusedRules, emptyTargets }),
  };
}

/**
 * Computes a class-mapping preview without per-image counts (becameEmpty, droppedImages omitted).
 * @param {readonly ClassCount[]} sourceClasses
 * @param {unknown} spec
 * @returns {MapPreview}
 */
export function previewClassMap(sourceClasses, spec) {
  const valid = validateSpec(spec);
  return buildPlan(sourceClasses, valid).preview;
}

/**
 * Applies a class-map spec to a Dataset without mutating the input.
 * @param {Dataset} dataset
 * @param {unknown} spec
 * @returns {{ dataset: Dataset, report: MapReport }}
 */
export function applyClassMap(dataset, spec) {
  const valid = validateSpec(spec);
  const sourceCounts = new Array(dataset.categories.length).fill(0);
  for (const im of dataset.images) {
    for (const obj of im.objects) {
      if (obj.category >= 0 && obj.category < sourceCounts.length) sourceCounts[obj.category]++;
    }
  }
  const sourceClasses = dataset.categories.map((name, i) => ({ name, objects: sourceCounts[i] }));
  const { outputNames, sourceToTarget, preview } = buildPlan(sourceClasses, valid);

  let becameEmpty = 0;
  let droppedImages = 0;
  /** @type {Image[]} */
  const images = [];
  for (const im of dataset.images) {
    const hadObjects = im.objects.length > 0;
    /** @type {Obj[]} */
    const objects = [];
    for (const obj of im.objects) {
      const targetIdx = sourceToTarget[obj.category];
      if (targetIdx === null || targetIdx === undefined) continue;
      objects.push(
        obj.polygon
          ? { category: targetIdx, bbox: [...obj.bbox], polygon: [...obj.polygon] }
          : { category: targetIdx, bbox: [...obj.bbox] },
      );
    }
    if (hadObjects && objects.length === 0) {
      becameEmpty++;
      if (valid.emptyImages === 'drop') {
        droppedImages++;
        continue;
      }
    }
    images.push({ file: im.file, width: im.width, height: im.height, objects });
  }

  return {
    dataset: { categories: outputNames, images, warnings: { ...dataset.warnings } },
    report: { ...preview, becameEmpty, droppedImages },
  };
}
