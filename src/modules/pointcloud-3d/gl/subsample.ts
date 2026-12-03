// Uniform stride-permutation index builder for large point clouds (> 1.5M points).
// Electron- and DOM-free so Node tests (`subsample.test.ts`) run directly.

export const INTERACTION_BUDGET = 1_500_000;
export const INTERACTION_SETTLE_MS = 150;

/**
 * Picks a stride `k` so each residue pass covers 0..rows-1 evenly while keeping GPU vertex
 * memory stride cache-friendly (<= 64 vertices apart).
 */
export function defaultStride(rows: number): number {
  if (rows <= 1) return 1;
  return Math.min(rows, Math.max(2, Math.min(64, Math.ceil(Math.sqrt(rows)))));
}

/**
 * Builds a `Uint32Array` permutation of `0..rows-1` ordered by stride passes:
 * `0, k, 2k, ..., 1, k+1, 2k+1, ..., k-1, 2k-1, ...`
 * Every index appears exactly once, and any prefix is a uniform subsample over `0..rows-1`.
 */
export function buildStridePermutation(rows: number, stride?: number): Uint32Array {
  if (rows <= 0) return new Uint32Array(0);
  const k = stride !== undefined ? Math.max(1, Math.min(rows, Math.floor(stride))) : defaultStride(rows);
  const out = new Uint32Array(rows);
  let pos = 0;
  for (let r = 0; r < k; r++) {
    for (let i = r; i < rows; i += k) {
      out[pos++] = i;
    }
  }
  return out;
}
