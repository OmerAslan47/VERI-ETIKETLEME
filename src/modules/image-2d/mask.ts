// Pure, DOM-free semantic mask editing helpers (tested in mask.test.ts).
// Operates on a single-channel Uint8Array (width * height): 0 = background, 1..254 = classes, 255 = ignore.

export const BACKGROUND_ID = 0;
export const IGNORE_ID = 255;
export const MIN_BRUSH_RADIUS = 1;
export const MAX_BRUSH_RADIUS = 200;
export const UNDO_MAX_STEPS = 100;
export const UNDO_MAX_BYTES = 64 * 1024 * 1024;

export type BrushShape = 'circle' | 'square';

/** Half-open pixel rectangle: x in [x0, x1), y in [y0, y1). */
export type Rect = { x0: number; y0: number; x1: number; y1: number };

/** Compact patch-based undo record: stores only the changed bounding box before and after an edit. */
export type MaskPatch = {
  x: number;
  y: number;
  w: number;
  h: number;
  before: Uint8Array;
  after: Uint8Array;
};

export type MaskClassDef = { id: number; name: string; color: string };

/** High-contrast default colors offered when adding new semantic classes. */
export const DEFAULT_CLASS_COLORS = [
  '#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#bfef45',
  '#fabed4', '#469990', '#dcbeff', '#9a6324', '#fffac8', '#800000', '#aaffc3', '#808000',
  '#ffd8b1', '#000075', '#a9a9a9', '#804080',
];

/** Little-endian ABGR colors used for the diagonal hatch on ignore (255) pixels. */
export const IGNORE_LIGHT_ABGR = 0xffd8d8d8;
export const IGNORE_DARK_ABGR = 0xff707070;

/** Picks the first unused color from DEFAULT_CLASS_COLORS, or a deterministic PASCAL-style hex color. */
export function nextSemanticColor(existing: readonly MaskClassDef[]): string {
  const used = new Set(existing.map((c) => c.color.toLowerCase()));
  for (const color of DEFAULT_CLASS_COLORS) {
    if (!used.has(color)) return color;
  }
  const n = existing.length + 1;
  let r = 0, g = 0, b = 0, c = n;
  for (let i = 0; i < 8; i++) {
    r |= ((c >> 0) & 1) << (7 - i);
    g |= ((c >> 1) & 1) << (7 - i);
    b |= ((c >> 2) & 1) << (7 - i);
    c >>= 3;
  }
  const hex = (v: number) => v.toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** Parses a #rrggbb hex string into [r, g, b]. */
export function parseHexColor(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16) || 0,
    parseInt(hex.slice(3, 5), 16) || 0,
    parseInt(hex.slice(5, 7), 16) || 0,
  ];
}

/** Deterministic fallback RGB for unlisted class IDs 1..254. */
function fallbackRgb(id: number): [number, number, number] {
  let r = 0, g = 0, b = 0, c = id;
  for (let i = 0; i < 8; i++) {
    r |= ((c >> 0) & 1) << (7 - i);
    g |= ((c >> 1) & 1) << (7 - i);
    b |= ((c >> 2) & 1) << (7 - i);
    c >>= 3;
  }
  return [r, g, b];
}

/**
 * Builds a 256-entry little-endian ABGR lookup table for direct Uint32Array writes into Canvas ImageData.
 * 0 -> transparent (0x00000000); 1..254 -> opaque class color; 255 -> neutral gray (0xffc8c8c8).
 */
export function buildLut(classes: readonly MaskClassDef[]): Uint32Array {
  const lut = new Uint32Array(256);
  lut[BACKGROUND_ID] = 0x00000000;
  for (let id = 1; id < IGNORE_ID; id++) {
    const [r, g, b] = fallbackRgb(id);
    lut[id] = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
  }
  for (const cls of classes) {
    if (cls.id >= 1 && cls.id < IGNORE_ID && /^#[0-9a-fA-F]{6}$/.test(cls.color)) {
      const [r, g, b] = parseHexColor(cls.color);
      lut[cls.id] = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
    }
  }
  lut[IGNORE_ID] = 0xffc8c8c8;
  return lut;
}

export function unionRect(a: Rect | null, b: Rect | null): Rect | null {
  if (!a) return b;
  if (!b) return a;
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

export const clampRadius = (r: number) => Math.max(MIN_BRUSH_RADIUS, Math.min(MAX_BRUSH_RADIUS, Math.round(r)));

/**
 * Paints a continuous brush stroke (capsule fill between (x0, y0) and (x1, y1)) with circle or square tip.
 * When `preserve` is true and `value !== 0`, only background (0) pixels are written.
 * Returns the exact dirty Rect of modified pixels, or null when nothing changed.
 */
export function paintBrushStroke(
  labels: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
  shape: BrushShape,
  value: number,
  preserve: boolean,
): Rect | null {
  if (width <= 0 || height <= 0) return null;
  const r = clampRadius(radius);
  const val = value & 0xff;
  const keepExisting = preserve && val !== 0;

  let dirtyX0 = width, dirtyY0 = height, dirtyX1 = -1, dirtyY1 = -1;

  if (shape === 'circle') {
    const minX = Math.max(0, Math.floor(Math.min(x0, x1) - r));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1) + r));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1) - r));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1) + r));
    if (minX > maxX || minY > maxY) return null;

    const dx = x1 - x0;
    const dy = y1 - y0;
    const lenSq = dx * dx + dy * dy;
    const rSq = r * r;

    for (let py = minY; py <= maxY; py++) {
      const cy = py + 0.5;
      const row = py * width;
      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5;
        let t = 0;
        if (lenSq > 0) {
          t = ((cx - x0) * dx + (cy - y0) * dy) / lenSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
        }
        const ex = cx - (x0 + t * dx);
        const ey = cy - (y0 + t * dy);
        if (ex * ex + ey * ey > rSq) continue;

        const idx = row + px;
        const cur = labels[idx];
        if (cur === val || (keepExisting && cur !== 0)) continue;
        labels[idx] = val;
        if (px < dirtyX0) dirtyX0 = px;
        if (px > dirtyX1) dirtyX1 = px;
        if (py < dirtyY0) dirtyY0 = py;
        if (py > dirtyY1) dirtyY1 = py;
      }
    }
  } else {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * 2));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const cx = x0 + dx * t;
      const cy = y0 + dy * t;
      const minX = Math.max(0, Math.floor(cx - r));
      const maxX = Math.min(width - 1, Math.ceil(cx + r) - 1);
      const minY = Math.max(0, Math.floor(cy - r));
      const maxY = Math.min(height - 1, Math.ceil(cy + r) - 1);
      for (let py = minY; py <= maxY; py++) {
        const row = py * width;
        for (let px = minX; px <= maxX; px++) {
          const idx = row + px;
          const cur = labels[idx];
          if (cur === val || (keepExisting && cur !== 0)) continue;
          labels[idx] = val;
          if (px < dirtyX0) dirtyX0 = px;
          if (px > dirtyX1) dirtyX1 = px;
          if (py < dirtyY0) dirtyY0 = py;
          if (py > dirtyY1) dirtyY1 = py;
        }
      }
    }
  }

  return dirtyX1 >= dirtyX0 ? { x0: dirtyX0, y0: dirtyY0, x1: dirtyX1 + 1, y1: dirtyY1 + 1 } : null;
}

/**
 * Non-recursive 4-connected scanline flood fill. Safe at 4K+ (uses an explicit stack, never recurses).
 * Respects `preserve` when `value !== 0` (will not fill over a non-zero target).
 * Returns the dirty Rect of modified pixels, or null when nothing changed.
 */
export function floodFill(
  labels: Uint8Array,
  width: number,
  height: number,
  startX: number,
  startY: number,
  value: number,
  preserve: boolean,
): Rect | null {
  const sx = Math.floor(startX);
  const sy = Math.floor(startY);
  if (sx < 0 || sx >= width || sy < 0 || sy >= height) return null;
  const val = value & 0xff;
  const target = labels[sy * width + sx];
  if (target === val) return null;
  if (preserve && val !== 0 && target !== 0) return null;

  let dirtyX0 = sx, dirtyY0 = sy, dirtyX1 = sx, dirtyY1 = sy;
  const stack: number[] = [sx, sy];

  while (stack.length > 0) {
    const y = stack.pop()!;
    const x = stack.pop()!;
    const row = y * width;
    if (labels[row + x] !== target) continue;

    let lx = x;
    while (lx > 0 && labels[row + lx - 1] === target) lx--;
    let rx = x;
    while (rx + 1 < width && labels[row + rx + 1] === target) rx++;

    labels.fill(val, row + lx, row + rx + 1);
    if (lx < dirtyX0) dirtyX0 = lx;
    if (rx > dirtyX1) dirtyX1 = rx;
    if (y < dirtyY0) dirtyY0 = y;
    if (y > dirtyY1) dirtyY1 = y;

    for (const ny of [y - 1, y + 1]) {
      if (ny < 0 || ny >= height) continue;
      const nrow = ny * width;
      let inSpan = false;
      for (let cx = lx; cx <= rx; cx++) {
        if (labels[nrow + cx] === target) {
          if (!inSpan) {
            stack.push(cx, ny);
            inSpan = true;
          }
        } else {
          inSpan = false;
        }
      }
    }
  }

  return { x0: dirtyX0, y0: dirtyY0, x1: dirtyX1 + 1, y1: dirtyY1 + 1 };
}

/**
 * Scanline even-odd polygon rasterizer into the mask. Coordinates are clamped to image bounds; degenerate
 * polygons (< 3 points) are a no-op. Respects `preserve` when `value !== 0`.
 */
export function rasterizePolygon(
  labels: Uint8Array,
  width: number,
  height: number,
  points: readonly [number, number][],
  value: number,
  preserve: boolean,
): Rect | null {
  const n = points.length;
  if (n < 3 || width <= 0 || height <= 0) return null;
  const val = value & 0xff;
  const keepExisting = preserve && val !== 0;

  let polyMinY = Infinity, polyMaxY = -Infinity;
  for (const [, py] of points) {
    if (py < polyMinY) polyMinY = py;
    if (py > polyMaxY) polyMaxY = py;
  }
  const minY = Math.max(0, Math.floor(polyMinY));
  const maxY = Math.min(height - 1, Math.ceil(polyMaxY) - 1);
  if (minY > maxY) return null;

  let dirtyX0 = width, dirtyY0 = height, dirtyX1 = -1, dirtyY1 = -1;
  const xs: number[] = [];

  for (let py = minY; py <= maxY; py++) {
    const sy = py + 0.5;
    xs.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const [x1, y1] = points[j];
      const [x2, y2] = points[i];
      if ((y1 <= sy && y2 > sy) || (y2 <= sy && y1 > sy)) {
        xs.push(x1 + ((sy - y1) * (x2 - x1)) / (y2 - y1));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    const row = py * width;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const startX = Math.max(0, Math.ceil(xs[k] - 0.5));
      const endX = Math.min(width - 1, Math.floor(xs[k + 1] - 0.5));
      for (let px = startX; px <= endX; px++) {
        const idx = row + px;
        const cur = labels[idx];
        if (cur === val || (keepExisting && cur !== 0)) continue;
        labels[idx] = val;
        if (px < dirtyX0) dirtyX0 = px;
        if (px > dirtyX1) dirtyX1 = px;
        if (py < dirtyY0) dirtyY0 = py;
        if (py > dirtyY1) dirtyY1 = py;
      }
    }
  }

  return dirtyX1 >= dirtyX0 ? { x0: dirtyX0, y0: dirtyY0, x1: dirtyX1 + 1, y1: dirtyY1 + 1 } : null;
}

/** Extracts a compact before/after patch covering only `rect` from full-image buffers. */
export function extractPatch(before: Uint8Array, after: Uint8Array, width: number, rect: Rect): MaskPatch {
  const x = rect.x0;
  const y = rect.y0;
  const w = rect.x1 - rect.x0;
  const h = rect.y1 - rect.y0;
  const b = new Uint8Array(w * h);
  const a = new Uint8Array(w * h);
  for (let row = 0; row < h; row++) {
    const srcOff = (y + row) * width + x;
    const dstOff = row * w;
    b.set(before.subarray(srcOff, srcOff + w), dstOff);
    a.set(after.subarray(srcOff, srcOff + w), dstOff);
  }
  return { x, y, w, h, before: b, after: a };
}

/** Applies a patch in undo ('undo') or redo ('redo') direction and returns its dirty Rect. */
export function applyPatch(labels: Uint8Array, width: number, patch: MaskPatch, dir: 'undo' | 'redo'): Rect {
  const src = dir === 'undo' ? patch.before : patch.after;
  for (let row = 0; row < patch.h; row++) {
    const dstOff = (patch.y + row) * width + patch.x;
    const srcOff = row * patch.w;
    labels.set(src.subarray(srcOff, srcOff + patch.w), dstOff);
  }
  return { x0: patch.x, y0: patch.y, x1: patch.x + patch.w, y1: patch.y + patch.h };
}

export const patchBytes = (patch: MaskPatch) => patch.before.byteLength + patch.after.byteLength;

/**
 * Trims an undo stack from the oldest entries (front) so both `length <= maxSteps` and total byte budget
 * `<= maxBytes` hold.
 */
export function trimUndoStack<T>(
  stack: readonly T[],
  maxSteps: number,
  maxBytes: number,
  bytesOf: (item: T) => number,
): T[] {
  const trimmed = stack.length > maxSteps ? stack.slice(stack.length - maxSteps) : stack.slice();
  let total = 0;
  for (const item of trimmed) total += bytesOf(item);
  let drop = 0;
  while (drop < trimmed.length && total > maxBytes) {
    total -= bytesOf(trimmed[drop]);
    drop++;
  }
  return drop > 0 ? trimmed.slice(drop) : trimmed;
}
