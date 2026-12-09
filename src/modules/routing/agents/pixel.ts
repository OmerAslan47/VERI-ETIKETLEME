// Pure, DOM-free pixel sprite composition and horizontal run-length merging.

import {
  ACCESSORIES,
  BODIES,
  EYES,
  FACES,
  FIXED_COLORS,
  LEGS,
  LOOKS,
  MOUTHS,
  SIZE,
  type AgentId,
  type Mood,
} from './sprites.ts';

export type LegFrame = 0 | 1 | 2;
export type FaceKey = Mood | 'blink';

export interface PixelRun {
  x: number;
  y: number;
  w: number;
  fill: string;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

function parseHex(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16) / 255,
      parseInt(clean.slice(2, 4), 16) / 255,
      parseInt(clean.slice(4, 6), 16) / 255,
    ];
  }
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return [
      parseInt(clean[0] + clean[0], 16) / 255,
      parseInt(clean[1] + clean[1], 16) / 255,
      parseInt(clean[2] + clean[2], 16) / 255,
    ];
  }
  return [0.5, 0.5, 0.5];
}

const toHexByte = (v: number): string => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0');

/** Shift a hex color's HSL lightness by `dl` (e.g. +0.12 lighter, -0.15 darker), clamped to [0, 1]. */
export function shade(hex: string, dl: number): string {
  const [r, g, b] = parseHex(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;

  let h = 0;
  let s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) {
      h = ((g - b) / d) % 6;
      if (h < 0) h += 6;
    } else if (max === g) {
      h = (b - r) / d + 2;
    } else {
      h = (r - g) / d + 4;
    }
  }

  const l2 = clamp01(l + dl);
  const c = (1 - Math.abs(2 * l2 - 1)) * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l2 - c / 2;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 1) [r1, g1, b1] = [c, x, 0];
  else if (h < 2) [r1, g1, b1] = [x, c, 0];
  else if (h < 3) [r1, g1, b1] = [0, c, x];
  else if (h < 4) [r1, g1, b1] = [0, x, c];
  else if (h < 5) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];

  return `#${toHexByte(r1 + m)}${toHexByte(g1 + m)}${toHexByte(b1 + m)}`;
}

/** Resolve pixel keys for an agent given its body color: B body, L +0.12, D -0.15, others FIXED_COLORS. */
export function colorForBody(bodyColor: string): (key: string) => string | null {
  const light = shade(bodyColor, 0.12);
  const dark = shade(bodyColor, -0.15);
  return (key: string): string | null => {
    if (key === '.') return null;
    if (key === 'B') return bodyColor;
    if (key === 'L') return light;
    if (key === 'D') return dark;
    return FIXED_COLORS[key] ?? null;
  };
}

/** Resolve pixel keys for emote icons using FIXED_COLORS. */
export function emoteColor(key: string): string | null {
  return key === '.' ? null : (FIXED_COLORS[key] ?? null);
}

/** Compose a 16×16 character grid for an agent: body + legs + mirrored eyes + mouth + optional accessory. */
export function composeGrid(
  agent: AgentId,
  face: FaceKey,
  legs: LegFrame,
  accessory: boolean,
): string[] {
  const body = BODIES[LOOKS[agent].body];
  const grid: string[][] = body.map((row) => [...row]);

  // Legs occupy rows 14–15.
  const legRows = LEGS[legs];
  for (let r = 0; r < legRows.length; r++) {
    const row = legRows[r];
    for (let c = 0; c < SIZE; c++) {
      const ch = row[c];
      if (ch !== '.') grid[14 + r][c] = ch;
    }
  }

  // Face: left eye 3×3 at x 3–5, rows 7–9; right eye horizontally mirrored at x 10–12.
  const [eyeKey, mouthKey] = FACES[face];
  const eyeGlyph = EYES[eyeKey];
  for (let r = 0; r < 3; r++) {
    const row = eyeGlyph[r];
    for (let c = 0; c < 3; c++) {
      const leftCh = row[c];
      if (leftCh !== '.') grid[7 + r][3 + c] = leftCh;
      const rightCh = row[2 - c];
      if (rightCh !== '.') grid[7 + r][10 + c] = rightCh;
    }
  }

  // Mouth: 4×2 at x 6–9, rows 10–11.
  const mouthGlyph = MOUTHS[mouthKey];
  for (let r = 0; r < 2; r++) {
    const row = mouthGlyph[r];
    for (let c = 0; c < 4; c++) {
      const ch = row[c];
      if (ch !== '.') grid[10 + r][6 + c] = ch;
    }
  }

  // Optional accessory drawn from top-left (0, 0).
  if (accessory) {
    const acc = ACCESSORIES[agent];
    for (let r = 0; r < acc.length && r < SIZE; r++) {
      const row = acc[r];
      for (let c = 0; c < row.length && c < SIZE; c++) {
        const ch = row[c];
        if (ch !== '.') grid[r][c] = ch;
      }
    }
  }

  return grid.map((row) => row.join(''));
}

/** Merge contiguous horizontal runs of identical resolved colors into SVG rects. */
export function runs(
  grid: readonly string[],
  colorOf: (key: string) => string | null | undefined,
): PixelRun[] {
  const out: PixelRun[] = [];
  for (let y = 0; y < grid.length; y++) {
    const row = grid[y];
    let x = 0;
    while (x < row.length) {
      const fill = colorOf(row[x]);
      if (!fill) {
        x++;
        continue;
      }
      let end = x + 1;
      while (end < row.length && colorOf(row[end]) === fill) {
        end++;
      }
      out.push({ x, y, w: end - x, fill });
      x = end;
    }
  }
  return out;
}
