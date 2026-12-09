// Pure quality-gate evaluation, threshold storage, and summary helpers (Node-testable, no DOM imports).
// Default limits follow Deepchecks (DataDuplicates 0.05, SimilarImageLeakage 0) and Datumaro
// (any error-severity report fails, imbalance_ratio_thr 50, few_samples_thr 1 -> minInstances 2).

export type QualityLimits = {
  exactDupPct: number;
  nearDupPct: number;
  leakedImages: number;
  errorImagesPct: number;
  imbalanceRatio: number;
  minInstances: number;
  missingInVal: number;
};

export type GateId = keyof QualityLimits;
export type GateOp = '<=' | '>=';

export type GateResult = {
  id: GateId;
  value: number | null;
  limit: number;
  op: GateOp;
  pass: boolean | null;
};

export type GateSplitName = 'train' | 'val' | 'test' | 'none';
export type NamedSplit = 'train' | 'val' | 'test';

export type GateReportInput = {
  counts: {
    images: number;
    bySplit: Record<GateSplitName, number>;
  };
  nearChecked: boolean;
  metrics: {
    exactDupImages: number;
    nearDupImages: number;
    leakedImages: number;
    errorImages: number;
    imbalanceRatio: number | null;
    minInstances: number | null;
    missingInVal: number;
  };
};

export const GATE_IDS: readonly GateId[] = [
  'exactDupPct',
  'nearDupPct',
  'leakedImages',
  'errorImagesPct',
  'imbalanceRatio',
  'minInstances',
  'missingInVal',
];

export const DEFAULT_LIMITS: Readonly<QualityLimits> = {
  exactDupPct: 5,
  nearDupPct: 5,
  leakedImages: 0,
  errorImagesPct: 0,
  imbalanceRatio: 50,
  minInstances: 2,
  missingInVal: 0,
};

export const LIMITS_STORAGE_KEY = 'quality.limits';

type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

function defaultStorage(): StorageLike | null {
  try {
    const g = globalThis as { localStorage?: StorageLike };
    return g.localStorage ?? null;
  } catch {
    return null;
  }
}

export function sanitizeLimits(raw: unknown): QualityLimits {
  const out: QualityLimits = { ...DEFAULT_LIMITS };
  if (!raw || typeof raw !== 'object') return out;
  const rec = raw as Record<string, unknown>;
  for (const id of GATE_IDS) {
    const v = rec[id];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[id] = v;
  }
  return out;
}

export function loadLimits(storage: StorageLike | null = defaultStorage()): QualityLimits {
  if (!storage) return { ...DEFAULT_LIMITS };
  try {
    const text = storage.getItem(LIMITS_STORAGE_KEY);
    if (!text) return { ...DEFAULT_LIMITS };
    return sanitizeLimits(JSON.parse(text));
  } catch {
    return { ...DEFAULT_LIMITS };
  }
}

export function saveLimits(limits: QualityLimits, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(LIMITS_STORAGE_KEY, JSON.stringify(sanitizeLimits(limits)));
  } catch {
    // Ignore storage quota or private mode errors.
  }
}

const NAMED_SPLITS: readonly NamedSplit[] = ['train', 'val', 'test'];

export function activeNamedSplits(bySplit: Record<GateSplitName, number>): NamedSplit[] {
  return NAMED_SPLITS.filter((s) => (bySplit[s] ?? 0) > 0);
}

function evalGate(id: GateId, value: number | null, limit: number, op: GateOp): GateResult {
  const validValue = value !== null && Number.isFinite(value) ? value : null;
  const pass = validValue === null ? null : op === '<=' ? validValue <= limit : validValue >= limit;
  return { id, value: validValue, limit, op, pass };
}

export function evaluateGates(report: GateReportInput, rawLimits: QualityLimits = DEFAULT_LIMITS): GateResult[] {
  const limits = sanitizeLimits(rawLimits);
  const images = report.counts.images;
  const hasImages = images > 0;
  const splitCount = activeNamedSplits(report.counts.bySplit).length;
  const hasVal = (report.counts.bySplit.val ?? 0) > 0;

  return [
    evalGate('exactDupPct', hasImages ? (report.metrics.exactDupImages / images) * 100 : null, limits.exactDupPct, '<='),
    evalGate(
      'nearDupPct',
      report.nearChecked && hasImages ? (report.metrics.nearDupImages / images) * 100 : null,
      limits.nearDupPct,
      '<=',
    ),
    evalGate('leakedImages', splitCount >= 2 ? report.metrics.leakedImages : null, limits.leakedImages, '<='),
    evalGate('errorImagesPct', hasImages ? (report.metrics.errorImages / images) * 100 : null, limits.errorImagesPct, '<='),
    evalGate('imbalanceRatio', report.metrics.imbalanceRatio, limits.imbalanceRatio, '<='),
    evalGate('minInstances', report.metrics.minInstances, limits.minInstances, '>='),
    evalGate('missingInVal', hasVal ? report.metrics.missingInVal : null, limits.missingInVal, '<='),
  ];
}

export function overall(results: readonly GateResult[]): boolean {
  return results.every((r) => r.pass === null || r.pass === true);
}

export function cleanUnionCount(
  plan: { exact: number[]; near: number[]; leaks: number[]; labelErrors: number[] },
  choices: { exact: boolean; near: boolean; leaks: boolean; labelErrors: boolean },
): number {
  const ids = new Set<number>();
  if (choices.exact) for (const id of plan.exact) ids.add(id);
  if (choices.near) for (const id of plan.near) ids.add(id);
  if (choices.leaks) for (const id of plan.leaks) ids.add(id);
  if (choices.labelErrors) for (const id of plan.labelErrors) ids.add(id);
  return ids.size;
}

const SPLIT_PAIRS: readonly [NamedSplit, NamedSplit][] = [
  ['train', 'val'],
  ['train', 'test'],
  ['val', 'test'],
];

export function leakPairCounts(
  leaks: readonly { splits: readonly GateSplitName[] }[],
): { a: NamedSplit; b: NamedSplit; count: number }[] {
  const counts = new Map<string, number>();
  for (const group of leaks) {
    const present = new Set(group.splits.filter((s): s is NamedSplit => s !== 'none'));
    for (const [a, b] of SPLIT_PAIRS) {
      if (present.has(a) && present.has(b)) {
        const key = `${a}:${b}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }
  const out: { a: NamedSplit; b: NamedSplit; count: number }[] = [];
  for (const [a, b] of SPLIT_PAIRS) {
    const count = counts.get(`${a}:${b}`) ?? 0;
    if (count > 0) out.push({ a, b, count });
  }
  return out;
}

/** Roboflow Health Check rule: fewer than 75% of the average instances across used (instances > 0) classes. */
export function underRepresentedThreshold(classes: readonly { instances: number }[]): number {
  let sum = 0;
  let used = 0;
  for (const c of classes) {
    if (c.instances > 0) {
      sum += c.instances;
      used++;
    }
  }
  return used > 0 ? (sum / used) * 0.75 : 0;
}
