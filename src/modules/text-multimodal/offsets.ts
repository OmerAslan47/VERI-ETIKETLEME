// Pure text offset, selection, line-splitting and span-slicing helpers (DOM-free, Node-tested: offsets.test.ts).
// Disk storage, hooks and every export use Unicode code point offsets (Python str indices); the browser DOM uses
// UTF-16 code units. OffsetTable converts between the two in O(1) after a single O(n) pass.

export type TextDirection = 'auto' | 'ltr' | 'rtl';
export type RelationDirection = 'right' | 'left' | 'bi';
export type SourceKind = 'manual' | 'auto';
export type ReviewStatus = 'accepted' | 'pending';

export interface TextSpan {
  id: string;
  start: number;
  end: number;
  label: string;
  text: string;
  source: SourceKind;
  review: ReviewStatus;
  score?: number;
}

export interface TextRelation {
  id: string;
  from: string;
  to: string;
  label: string;
  direction: RelationDirection;
  source: SourceKind;
  review: ReviewStatus;
  score?: number;
}

export interface OffsetTable {
  /** Number of Unicode code points in the document. */
  charLength: number;
  /** Length charLength + 1: code point index -> UTF-16 code unit offset. */
  cpToU16: Int32Array;
  /** Length text.length + 1: UTF-16 code unit offset -> code point index. */
  u16ToCp: Int32Array;
}

export interface DocLine {
  index: number;
  text: string;
  u16Start: number;
  u16End: number;
  cpStart: number;
  cpEnd: number;
}

export const CHUNK_SIZE = 200;
export const ESTIMATED_LINE_HEIGHT = 32.25;
export const EMPTY_SPANS: readonly TextSpan[] = Object.freeze([]);

export interface LineChunk {
  index: number;
  startLine: number;
  endLine: number;
  u16Start: number;
  u16End: number;
}

export interface SpanLocation {
  firstLine: number;
  lastLine: number;
  firstChunk: number;
  lastChunk: number;
}

export interface TextSlice {
  cpStart: number;
  cpEnd: number;
  u16Start: number;
  u16End: number;
  text: string;
  spans: TextSpan[];
}

const WORD_CP = /^[\p{L}\p{M}\p{N}]$/u;
const SPACE_CP = /^\s$/u;

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** Builds bidirectional UTF-16 <-> Unicode code point lookup tables for `text`. */
export function buildOffsetTable(text: string): OffsetTable {
  const len = text.length;
  const u16ToCp = new Int32Array(len + 1);
  // First pass: fill u16ToCp and count code points.
  let cp = 0;
  for (let i = 0; i < len; ) {
    const step = i + 1 < len && isHigh(text.charCodeAt(i)) && isLow(text.charCodeAt(i + 1)) ? 2 : 1;
    u16ToCp[i] = cp;
    if (step === 2) u16ToCp[i + 1] = cp;
    i += step;
    cp++;
  }
  u16ToCp[len] = cp;

  const cpToU16 = new Int32Array(cp + 1);
  let c = 0;
  for (let i = 0; i < len; ) {
    cpToU16[c++] = i;
    const step = i + 1 < len && isHigh(text.charCodeAt(i)) && isLow(text.charCodeAt(i + 1)) ? 2 : 1;
    i += step;
  }
  cpToU16[cp] = len;

  return { charLength: cp, cpToU16, u16ToCp };
}

/**
 * Converts a UTF-16 code unit offset to a Unicode code point offset.
 * If `u16` lands inside a surrogate pair (on its low surrogate), `side: 'start'` moves outward left to the
 * pair's code point and `side: 'end'` moves outward right to the next code point.
 */
export function toCodePoint(table: OffsetTable, u16: number, side: 'start' | 'end' = 'start'): number {
  const maxU16 = table.u16ToCp.length - 1;
  const clamped = Math.max(0, Math.min(maxU16, Math.trunc(u16)));
  if (clamped > 0 && clamped < maxU16 && table.u16ToCp[clamped] === table.u16ToCp[clamped - 1]) {
    return side === 'end' ? table.u16ToCp[clamped] + 1 : table.u16ToCp[clamped];
  }
  return table.u16ToCp[clamped];
}

/** Converts a Unicode code point offset to a UTF-16 code unit offset. */
export function toCodeUnit(table: OffsetTable, cp: number): number {
  const clamped = Math.max(0, Math.min(table.charLength, Math.trunc(cp)));
  return table.cpToU16[clamped];
}

/** Extracts `[cpStart, cpEnd)` from `text` using Unicode code point offsets. */
export function cpSlice(text: string, table: OffsetTable, cpStart: number, cpEnd: number): string {
  return text.slice(toCodeUnit(table, cpStart), toCodeUnit(table, cpEnd));
}

function cpAt(text: string, table: OffsetTable, cp: number): string {
  return text.slice(table.cpToU16[cp], table.cpToU16[cp + 1]);
}

/**
 * Turns a raw DOM UTF-16 selection `[u16Start, u16End]` into a trimmed Unicode code point range.
 * Surrogate pair midpoints snap outward; leading/trailing whitespace is trimmed; when `wordSnap` is on,
 * edges that fall inside a word (`\p{L}\p{M}\p{N}`) expand to full word boundaries.
 * Returns null if the resulting span would be empty.
 */
export function snapSelection(
  text: string,
  table: OffsetTable,
  u16Start: number,
  u16End: number,
  wordSnap: boolean,
): { start: number; end: number } | null {
  const lo = Math.min(u16Start, u16End);
  const hi = Math.max(u16Start, u16End);
  if (hi <= lo) return null;

  let start = toCodePoint(table, lo, 'start');
  let end = toCodePoint(table, hi, 'end');
  if (end <= start) return null;

  // Trim leading and trailing whitespace.
  while (start < end && SPACE_CP.test(cpAt(text, table, start))) start++;
  while (end > start && SPACE_CP.test(cpAt(text, table, end - 1))) end--;
  if (end <= start) return null;

  if (wordSnap) {
    if (WORD_CP.test(cpAt(text, table, start))) {
      while (start > 0 && WORD_CP.test(cpAt(text, table, start - 1))) start--;
    }
    if (WORD_CP.test(cpAt(text, table, end - 1))) {
      while (end < table.charLength && WORD_CP.test(cpAt(text, table, end))) end++;
    }
  }

  return end > start ? { start, end } : null;
}

/**
 * Splits a document into line blocks (`\r\n`, `\n`, or `\r` separators). Each line stores its exact UTF-16
 * and Unicode code point start/end offsets in the original document (excluding the line terminator).
 */
export function splitLines(text: string, table: OffsetTable): DocLine[] {
  const lines: DocLine[] = [];
  const len = text.length;
  const u16ToCp = table.u16ToCp;
  let u16 = 0;
  let index = 0;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13) {
      lines.push({
        index: index++,
        text: text.slice(u16, i),
        u16Start: u16,
        u16End: i,
        cpStart: u16ToCp[u16],
        cpEnd: u16ToCp[i],
      });
      if (c === 13 && i + 1 < len && text.charCodeAt(i + 1) === 10) i++;
      u16 = i + 1;
    }
  }
  lines.push({
    index,
    text: text.slice(u16),
    u16Start: u16,
    u16End: len,
    cpStart: u16ToCp[u16],
    cpEnd: table.charLength,
  });
  return lines;
}

function findSpanLineBounds(
  lines: readonly DocLine[],
  start: number,
  end: number,
): { firstLine: number; lastLine: number } | null {
  if (lines.length === 0 || !(end > start)) return null;
  let lo = 0;
  let hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].cpEnd <= start) lo = mid + 1;
    else hi = mid;
  }
  const first = lines[lo];
  if (!(first.cpEnd > start && first.cpStart < end)) return null;
  const firstLine = lo;
  lo = firstLine;
  hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid].cpStart < end) lo = mid;
    else hi = mid - 1;
  }
  return { firstLine, lastLine: lo };
}

/**
 * Groups valid spans into the line indices they intersect, using binary search so large documents stay fast.
 */
export function spansByLine(lines: readonly DocLine[], spans: readonly TextSpan[]): Map<number, TextSpan[]> {
  const byLine = new Map<number, TextSpan[]>();
  if (lines.length === 0 || spans.length === 0) return byLine;
  for (const s of spans) {
    const bounds = findSpanLineBounds(lines, s.start, s.end);
    if (!bounds) continue;
    for (let i = bounds.firstLine; i <= bounds.lastLine; i++) {
      const line = lines[i];
      if (line.cpEnd > s.start && line.cpStart < s.end) {
        let bucket = byLine.get(line.index);
        if (!bucket) {
          bucket = [];
          byLine.set(line.index, bucket);
        }
        bucket.push(s);
      }
    }
  }
  return byLine;
}

/** Groups document lines into fixed-size chunks for lazy rendering. */
export function buildLineChunks(lines: readonly DocLine[], chunkSize = CHUNK_SIZE): LineChunk[] {
  const size = Math.max(1, Math.trunc(chunkSize));
  const chunks: LineChunk[] = [];
  for (let start = 0; start < lines.length; start += size) {
    const end = Math.min(lines.length, start + size);
    chunks.push({
      index: chunks.length,
      startLine: start,
      endLine: end,
      u16Start: lines[start].u16Start,
      u16End: lines[end - 1].u16End,
    });
  }
  return chunks;
}

/** Returns the chunk index containing `lineIndex`, clamped to `[0, chunkCount - 1]` (or -1 if empty). */
export function chunkForLine(lineIndex: number, chunkCount: number, chunkSize = CHUNK_SIZE): number {
  if (chunkCount <= 0) return -1;
  const size = Math.max(1, Math.trunc(chunkSize));
  return Math.max(0, Math.min(chunkCount - 1, Math.floor(Math.max(0, lineIndex) / size)));
}

/** Estimates a chunk placeholder height in CSS pixels before its lines have been measured. */
export function estimateChunkHeight(lineCount: number, lineHeight = ESTIMATED_LINE_HEIGHT): number {
  return Math.max(0, Math.round(lineCount * lineHeight));
}

/** Maps each valid span id to its first/last line and chunk indices in O(log L) per span. */
export function mapSpansToLines(
  lines: readonly DocLine[],
  spans: readonly TextSpan[],
  chunkSize = CHUNK_SIZE,
): Map<string, SpanLocation> {
  const map = new Map<string, SpanLocation>();
  if (lines.length === 0 || spans.length === 0) return map;
  const size = Math.max(1, Math.trunc(chunkSize));
  for (const s of spans) {
    const bounds = findSpanLineBounds(lines, s.start, s.end);
    if (!bounds) continue;
    map.set(s.id, {
      firstLine: bounds.firstLine,
      lastLine: bounds.lastLine,
      firstChunk: Math.floor(bounds.firstLine / size),
      lastChunk: Math.floor(bounds.lastLine / size),
    });
  }
  return map;
}

/** Compares two per-line span lists by rendered fields so React.memo skips unchanged lines. */
export function sameLineSpans(a: readonly TextSpan[] | undefined, b: readonly TextSpan[] | undefined): boolean {
  if (a === b) return true;
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) return false;
  if (lenA === 0) return true;
  for (let i = 0; i < lenA; i++) {
    const sa = a![i];
    const sb = b![i];
    if (sa === sb) continue;
    if (
      sa.id !== sb.id ||
      sa.start !== sb.start ||
      sa.end !== sb.end ||
      sa.label !== sb.label ||
      sa.review !== sb.review ||
      sa.score !== sb.score
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Slices a single line into flat, non-overlapping visual segments so overlapping/nested spans render cleanly
 * without nested `<mark>` tags or BiDi breakage. Zero-width spans (`end <= start`) are rejected/ignored.
 */
export function sliceLine(line: DocLine, text: string, table: OffsetTable, spans: readonly TextSpan[]): TextSlice[] {
  if (line.cpEnd <= line.cpStart) return [];
  const active = spans.filter((s) => s.end > s.start && s.start < line.cpEnd && s.end > line.cpStart);
  if (active.length === 0) {
    return [{
      cpStart: line.cpStart,
      cpEnd: line.cpEnd,
      u16Start: line.u16Start,
      u16End: line.u16End,
      text: line.text,
      spans: [],
    }];
  }

  const pts = new Set<number>([line.cpStart, line.cpEnd]);
  for (const s of active) {
    pts.add(Math.max(line.cpStart, s.start));
    pts.add(Math.min(line.cpEnd, s.end));
  }
  const sortedPts = [...pts].sort((a, b) => a - b);
  // Deterministic span stacking order: longer/outer spans first, then earlier start, then id.
  const ordered = [...active].sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start || a.id.localeCompare(b.id));

  const slices: TextSlice[] = [];
  for (let i = 0; i < sortedPts.length - 1; i++) {
    const cpStart = sortedPts[i];
    const cpEnd = sortedPts[i + 1];
    if (cpEnd <= cpStart) continue;
    const u16Start = toCodeUnit(table, cpStart);
    const u16End = toCodeUnit(table, cpEnd);
    const covering = ordered.filter((s) => s.start <= cpStart && s.end >= cpEnd);
    slices.push({
      cpStart,
      cpEnd,
      u16Start,
      u16End,
      text: text.slice(u16Start, u16End),
      spans: covering,
    });
  }
  return slices;
}

/** Deterministic vibrant color per label (matching the 2D/audio editors' palette approach). */
export function labelColor(label: string): string {
  let h = 2166136261;
  for (let i = 0; i < label.length; i++) {
    h ^= label.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const hue = Math.abs(h) % 360;
  return `hsl(${hue} 68% 42%)`;
}
