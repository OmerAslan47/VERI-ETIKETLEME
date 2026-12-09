import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_LIMITS,
  LIMITS_STORAGE_KEY,
  cleanUnionCount,
  evaluateGates,
  leakPairCounts,
  loadLimits,
  overall,
  sanitizeLimits,
  saveLimits,
  underRepresentedThreshold,
  type GateReportInput,
} from './gates.ts';

function makeReport(overrides?: {
  images?: number;
  bySplit?: Partial<GateReportInput['counts']['bySplit']>;
  nearChecked?: boolean;
  metrics?: Partial<GateReportInput['metrics']>;
}): GateReportInput {
  return {
    counts: {
      images: overrides?.images ?? 100,
      bySplit: {
        train: 70,
        val: 20,
        test: 10,
        none: 0,
        ...overrides?.bySplit,
      },
    },
    nearChecked: overrides?.nearChecked ?? true,
    metrics: {
      exactDupImages: 2,
      nearDupImages: 4,
      leakedImages: 0,
      errorImages: 0,
      imbalanceRatio: 12.5,
      minInstances: 5,
      missingInVal: 0,
      ...overrides?.metrics,
    },
  };
}

test('DEFAULT_LIMITS match the reference thresholds', () => {
  assert.deepEqual(DEFAULT_LIMITS, {
    exactDupPct: 5,
    nearDupPct: 5,
    leakedImages: 0,
    errorImagesPct: 0,
    imbalanceRatio: 50,
    minInstances: 2,
    missingInVal: 0,
  });
});

test('evaluateGates passes every gate when metrics are within limits (including boundary equality)', () => {
  const report = makeReport({
    metrics: {
      exactDupImages: 5, // 5% <= 5
      nearDupImages: 5, // 5% <= 5
      leakedImages: 0, // 0 <= 0
      errorImages: 0, // 0% <= 0
      imbalanceRatio: 50, // 50 <= 50
      minInstances: 2, // 2 >= 2
      missingInVal: 0, // 0 <= 0
    },
  });
  const gates = evaluateGates(report, DEFAULT_LIMITS);
  assert.equal(gates.length, 7);
  assert.deepEqual(
    gates.map((g) => [g.id, g.value, g.op, g.pass]),
    [
      ['exactDupPct', 5, '<=', true],
      ['nearDupPct', 5, '<=', true],
      ['leakedImages', 0, '<=', true],
      ['errorImagesPct', 0, '<=', true],
      ['imbalanceRatio', 50, '<=', true],
      ['minInstances', 2, '>=', true],
      ['missingInVal', 0, '<=', true],
    ],
  );
  assert.equal(overall(gates), true);
});

test('evaluateGates fails each individual gate when threshold is violated', () => {
  const failingCases: [string, Partial<GateReportInput['metrics']>][] = [
    ['exactDupPct', { exactDupImages: 6 }],
    ['nearDupPct', { nearDupImages: 6 }],
    ['leakedImages', { leakedImages: 1 }],
    ['errorImagesPct', { errorImages: 1 }],
    ['imbalanceRatio', { imbalanceRatio: 50.1 }],
    ['minInstances', { minInstances: 1 }],
    ['missingInVal', { missingInVal: 1 }],
  ];
  for (const [id, metrics] of failingCases) {
    const gates = evaluateGates(makeReport({ metrics }), DEFAULT_LIMITS);
    const gate = gates.find((g) => g.id === id);
    assert.ok(gate, `missing gate ${id}`);
    assert.equal(gate.pass, false, `expected ${id} to fail`);
    assert.equal(overall(gates), false, `expected overall false when ${id} fails`);
  }
});

test('evaluateGates returns null value and pass when conditions do not apply', () => {
  // nearChecked false, single split (train only, no val/test), null imbalanceRatio and minInstances
  const report = makeReport({
    bySplit: { train: 100, val: 0, test: 0, none: 0 },
    nearChecked: false,
    metrics: {
      exactDupImages: 0,
      nearDupImages: 10,
      leakedImages: 3,
      errorImages: 0,
      imbalanceRatio: null,
      minInstances: null,
      missingInVal: 2,
    },
  });
  const gates = evaluateGates(report, DEFAULT_LIMITS);
  const byId = Object.fromEntries(gates.map((g) => [g.id, g]));

  assert.equal(byId.exactDupPct.value, 0);
  assert.equal(byId.exactDupPct.pass, true);

  assert.equal(byId.nearDupPct.value, null);
  assert.equal(byId.nearDupPct.pass, null);

  assert.equal(byId.leakedImages.value, null);
  assert.equal(byId.leakedImages.pass, null);

  assert.equal(byId.errorImagesPct.value, 0);
  assert.equal(byId.errorImagesPct.pass, true);

  assert.equal(byId.imbalanceRatio.value, null);
  assert.equal(byId.imbalanceRatio.pass, null);

  assert.equal(byId.minInstances.value, null);
  assert.equal(byId.minInstances.pass, null);

  assert.equal(byId.missingInVal.value, null);
  assert.equal(byId.missingInVal.pass, null);

  // overall ignores null gates when all non-null gates pass
  assert.equal(overall(gates), true);
});

test('evaluateGates handles zero images and train+test splits (leakedImages active, missingInVal null)', () => {
  const zeroImg = evaluateGates(makeReport({ images: 0, bySplit: { train: 0, val: 0, test: 0, none: 0 } }));
  const zeroById = Object.fromEntries(zeroImg.map((g) => [g.id, g]));
  assert.equal(zeroById.exactDupPct.value, null);
  assert.equal(zeroById.nearDupPct.value, null);
  assert.equal(zeroById.errorImagesPct.value, null);
  assert.equal(zeroById.leakedImages.value, null);
  assert.equal(zeroById.missingInVal.value, null);

  const trainTest = evaluateGates(
    makeReport({
      bySplit: { train: 80, val: 0, test: 20, none: 0 },
      metrics: { leakedImages: 2, missingInVal: 4 },
    }),
  );
  const ttById = Object.fromEntries(trainTest.map((g) => [g.id, g]));
  assert.equal(ttById.leakedImages.value, 2);
  assert.equal(ttById.leakedImages.pass, false);
  assert.equal(ttById.missingInVal.value, null);
  assert.equal(ttById.missingInVal.pass, null);
  assert.equal(overall(trainTest), false);
});

test('sanitizeLimits, loadLimits and saveLimits keep only finite numbers >= 0', () => {
  assert.deepEqual(
    sanitizeLimits({
      exactDupPct: 0,
      nearDupPct: -1,
      leakedImages: Number.NaN,
      errorImagesPct: Number.POSITIVE_INFINITY,
      imbalanceRatio: '10',
      minInstances: 10,
      missingInVal: 2.5,
    }),
    {
      exactDupPct: 0,
      nearDupPct: DEFAULT_LIMITS.nearDupPct,
      leakedImages: DEFAULT_LIMITS.leakedImages,
      errorImagesPct: DEFAULT_LIMITS.errorImagesPct,
      imbalanceRatio: DEFAULT_LIMITS.imbalanceRatio,
      minInstances: 10,
      missingInVal: 2.5,
    },
  );

  const bag = new Map<string, string>();
  const storage = {
    getItem: (k: string) => bag.get(k) ?? null,
    setItem: (k: string, v: string) => {
      bag.set(k, v);
    },
  };
  saveLimits({ ...DEFAULT_LIMITS, exactDupPct: 1.5, minInstances: 4 }, storage);
  assert.ok(bag.has(LIMITS_STORAGE_KEY));
  assert.deepEqual(loadLimits(storage), { ...DEFAULT_LIMITS, exactDupPct: 1.5, minInstances: 4 });

  // Corrupt JSON falls back to defaults
  bag.set(LIMITS_STORAGE_KEY, '{not-json');
  assert.deepEqual(loadLimits(storage), DEFAULT_LIMITS);
});

test('cleanUnionCount, leakPairCounts and underRepresentedThreshold compute exact values', () => {
  assert.equal(
    cleanUnionCount(
      { exact: [1, 2], near: [2, 3], leaks: [3, 4], labelErrors: [4, 5] },
      { exact: true, near: true, leaks: false, labelErrors: true },
    ),
    5,
  );
  assert.equal(
    cleanUnionCount(
      { exact: [1, 2], near: [2, 3], leaks: [3, 4], labelErrors: [4, 5] },
      { exact: false, near: false, leaks: false, labelErrors: false },
    ),
    0,
  );

  assert.deepEqual(
    leakPairCounts([
      { splits: ['train', 'val'] },
      { splits: ['train', 'val', 'test'] },
      { splits: ['train', 'none'] },
    ]),
    [
      { a: 'train', b: 'val', count: 2 },
      { a: 'train', b: 'test', count: 1 },
      { a: 'val', b: 'test', count: 1 },
    ],
  );

  // Used classes: 100 and 20 -> average 60 -> 75% = 45 (unused 0 is ignored in average)
  assert.equal(underRepresentedThreshold([{ instances: 100 }, { instances: 20 }, { instances: 0 }]), 45);
  assert.equal(underRepresentedThreshold([{ instances: 0 }]), 0);
});
