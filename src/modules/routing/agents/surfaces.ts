// Pure, DOM-free surface ("perch") types, text-line rect extraction, filtering, and viewport capping for 2-D roaming.

import type { AgentId } from './sprites.ts';

export const FLOOR_KEY = 'floor';
export const AWAY_KEY = 'away';
export const MAX_SURFACES = 80;
export const CAP_HEIGHT_RATIO = 0.28;

export type SurfaceKind = 'floor' | 'text';

export interface Surface {
  key: string;
  x0: number;
  x1: number;
  y: number;
  owner: AgentId | null;
  kind: SurfaceKind;
}

export interface RawSurfaceCandidate {
  key: string;
  left: number;
  right: number;
  top: number;
  height: number;
  owner: AgentId | null;
}

export interface RectLike {
  left: number;
  right: number;
  top: number;
  width: number;
  height: number;
}

export const SURFACE_SELECTOR =
  'h1, h2, h3, nav a, .tool, .slot-tabs, .facts, p, label, button.primary, .controls';

export function makeFloorSurface(viewWidth: number, viewHeight: number): Surface {
  return {
    key: FLOOR_KEY,
    x0: 0,
    x1: Math.max(0, Math.round(viewWidth)),
    y: Math.max(0, Math.round(viewHeight)),
    owner: null,
    kind: 'floor',
  };
}

/**
 * Extract the merged horizontal span and top of the first non-empty line from Range.getClientRects().
 * Rects on the same line (within ±2 px of the first non-empty rect's top) are merged into one [left, right] span.
 */
export function firstLineRect(
  rects: ArrayLike<RectLike>,
): { left: number; right: number; top: number; height: number } | null {
  let found = false;
  let firstTop = 0;
  let left = 0;
  let right = 0;
  let top = 0;
  let height = 0;

  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (r.width <= 0.5 || r.height <= 0.5) continue;
    if (!found) {
      found = true;
      firstTop = r.top;
      left = r.left;
      right = r.right;
      top = r.top;
      height = r.height;
      continue;
    }
    if (Math.abs(r.top - firstTop) <= 2) {
      if (r.left < left) left = r.left;
      if (r.right > right) right = r.right;
      if (r.top < top) top = r.top;
      if (r.height > height) height = r.height;
    } else if (r.top > firstTop + Math.max(4, height * 0.5)) {
      break;
    }
  }

  return found ? { left, right, top, height } : null;
}

/** Shift a text line box top down to the top of capital letters (~0.28 × font-size in Segoe UI). */
export function textLineTop(lineTop: number, fontSizePx: number): number {
  const fs = Number.isFinite(fontSizePx) && fontSizePx > 0 ? fontSizePx : 15;
  return lineTop + Math.round(CAP_HEIGHT_RATIO * fs);
}

/**
 * Pure filter + cap for surface candidates:
 * - skip elements narrower than 1 sprite width (short words like "Ses" still count), zero height,
 *   top < spriteSize, or outside viewport
 * - keep at most MAX_SURFACES total (floor + up to MAX_SURFACES - 1 text surfaces, nearest to visible center first,
 *   always keeping owned surfaces ahead of unowned ones).
 */
export function buildSurfaces(
  candidates: readonly RawSurfaceCandidate[],
  viewWidth: number,
  viewHeight: number,
  spriteSize: number,
): Surface[] {
  const vw = Math.max(0, Math.round(viewWidth));
  const vh = Math.max(0, Math.round(viewHeight));
  const floor = makeFloorSurface(vw, vh);
  const minW = spriteSize;
  const maxText = Math.max(0, MAX_SURFACES - 1);

  const valid: Surface[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (c.height <= 0) continue;
    if (c.top < spriteSize || c.top > vh - 2) continue;
    if (c.right <= 0 || c.left >= vw) continue;

    const x0 = c.left > 0 ? Math.round(c.left) : 0;
    const x1 = c.right < vw ? Math.round(c.right) : vw;
    if (x1 - x0 < minW) continue;

    valid.push({
      key: c.key,
      x0,
      x1,
      y: Math.round(c.top),
      owner: c.owner,
      kind: 'text',
    });
  }

  if (valid.length > maxText) {
    const cx = vw * 0.5;
    const cy = vh * 0.5;
    const n = valid.length;
    const ranks = new Float64Array(n);
    const idx = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const s = valid[i];
      ranks[i] = (s.owner !== null ? 0 : 1_000_000) + Math.abs(s.y - cy) + Math.abs((s.x0 + s.x1) * 0.5 - cx) * 0.5;
      idx[i] = i;
    }
    idx.sort((a, b) => ranks[a] - ranks[b]);
    const out = new Array<Surface>(maxText + 1);
    out[0] = floor;
    for (let i = 0; i < maxText; i++) out[i + 1] = valid[idx[i]];
    return out;
  }

  return [floor, ...valid];
}
