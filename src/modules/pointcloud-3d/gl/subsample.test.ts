import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStridePermutation, defaultStride } from './subsample.ts';

test('buildStridePermutation produces an exact permutation of 0..rows-1', () => {
  for (const rows of [0, 1, 2, 7, 100, 1024, 10_003]) {
    const perm = buildStridePermutation(rows);
    assert.equal(perm.length, rows);
    const seen = new Uint8Array(rows);
    for (let i = 0; i < rows; i++) {
      const idx = perm[i];
      assert.ok(idx < rows, `index ${idx} out of range for rows=${rows}`);
      assert.equal(seen[idx], 0, `duplicate index ${idx}`);
      seen[idx] = 1;
    }
    for (let i = 0; i < rows; i++) assert.equal(seen[i], 1, `missing index ${i}`);
  }
});

test('buildStridePermutation orders 0, k, 2k, ... then 1, k+1, ...', () => {
  const perm = buildStridePermutation(10, 3);
  assert.deepEqual(Array.from(perm), [0, 3, 6, 9, 1, 4, 7, 2, 5, 8]);
});

test('buildStridePermutation prefixes are uniformly distributed across the cloud', () => {
  const rows = 100_000;
  const k = defaultStride(rows);
  assert.equal(k, 64);
  const perm = buildStridePermutation(rows);

  const buckets = 10;
  const bucketSize = rows / buckets;
  for (const prefixLen of [10_000, 30_000, 50_000]) {
    const counts = new Array<number>(buckets).fill(0);
    for (let i = 0; i < prefixLen; i++) {
      counts[Math.floor(perm[i] / bucketSize)]++;
    }
    const expected = prefixLen / buckets;
    for (let b = 0; b < buckets; b++) {
      // Every decile should be within 10% of uniform expectation
      assert.ok(
        Math.abs(counts[b] - expected) <= expected * 0.1,
        `prefix=${prefixLen} bucket=${b}: got ${counts[b]}, expected ~${expected}`,
      );
    }
  }
});
