import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLineChunks,
  buildOffsetTable,
  CHUNK_SIZE,
  chunkForLine,
  cpSlice,
  EMPTY_SPANS,
  estimateChunkHeight,
  mapSpansToLines,
  sameLineSpans,
  sliceLine,
  snapSelection,
  spansByLine,
  splitLines,
  toCodePoint,
  toCodeUnit,
  type TextSpan,
} from './offsets.ts';

function span(id: string, start: number, end: number, label: string, text = ''): TextSpan {
  return { id, start, end, label, text, source: 'manual', review: 'accepted' };
}

test('UTF-16 <-> Unicode code point round-trip with emoji', () => {
  const doc = 'Ali 😀 Ankara';
  const table = buildOffsetTable(doc);
  assert.equal(table.charLength, 12); // A l i ' ' 😀 ' ' A n k a r a
  assert.equal(doc.length, 13); // emoji is 2 UTF-16 code units

  // "Ankara" is UTF-16 [7, 13) and Unicode code points [6, 12).
  assert.equal(doc.slice(7, 13), 'Ankara');
  assert.equal(toCodePoint(table, 7, 'start'), 6);
  assert.equal(toCodePoint(table, 13, 'end'), 12);
  assert.equal(toCodeUnit(table, 6), 7);
  assert.equal(toCodeUnit(table, 12), 13);
  assert.equal(toCodeUnit(table, toCodePoint(table, 7)), 7);
  assert.equal(cpSlice(doc, table, 6, 12), 'Ankara');

  // Surrogate pair midpoint (UTF-16 index 5 is low surrogate of 😀 at 4..6) moves outward.
  assert.equal(toCodePoint(table, 5, 'start'), 4);
  assert.equal(toCodePoint(table, 5, 'end'), 5);
  assert.equal(cpSlice(doc, table, toCodePoint(table, 5, 'start'), toCodePoint(table, 5, 'end')), '😀');
});

test('Windows CRLF line splitting and offsets', () => {
  const doc = 'Satır1\r\nAnkara';
  const table = buildOffsetTable(doc);
  assert.equal(table.charLength, 14);
  const lines = splitLines(doc, table);
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], { index: 0, text: 'Satır1', u16Start: 0, u16End: 6, cpStart: 0, cpEnd: 6 });
  assert.deepEqual(lines[1], { index: 1, text: 'Ankara', u16Start: 8, u16End: 14, cpStart: 8, cpEnd: 14 });
  assert.equal(cpSlice(doc, table, 8, 14), 'Ankara');

  // Emoji + CRLF combined (report 8.2 case 3).
  const mixed = 'Ali 😀\r\nAnkara';
  const t2 = buildOffsetTable(mixed);
  const l2 = splitLines(mixed, t2);
  assert.equal(l2[1].u16Start, 8);
  assert.equal(l2[1].cpStart, 7);
  assert.equal(l2[1].cpEnd, 13);
  assert.equal(cpSlice(mixed, t2, 7, 13), 'Ankara');
});

test('selection trimming, surrogate outward snap, and word snap', () => {
  const doc = 'Ali 😀 Ankara\'da çalışıyor.';
  const table = buildOffsetTable(doc);

  // Leading/trailing whitespace trimmed.
  const s1 = snapSelection(doc, table, 3, 17, false); // " 😀 Ankara'da " -> "😀 Ankara'da"
  assert.deepEqual(s1, { start: 4, end: 15 });
  assert.equal(cpSlice(doc, table, s1!.start, s1!.end), "😀 Ankara'da");

  // Mid-surrogate selection snaps outward to whole emoji.
  const s2 = snapSelection(doc, table, 5, 7, false); // low surrogate + space -> just emoji
  assert.deepEqual(s2, { start: 4, end: 5 });
  assert.equal(cpSlice(doc, table, s2!.start, s2!.end), '😀');

  // Whitespace-only selection returns null.
  assert.equal(snapSelection(doc, table, 3, 4, false), null);

  // Word snap expands partial word to full word boundaries, stopping at apostrophe.
  const u16Ank = doc.indexOf('nka');
  const s3 = snapSelection(doc, table, u16Ank, u16Ank + 3, true);
  assert.ok(s3);
  assert.equal(cpSlice(doc, table, s3.start, s3.end), 'Ankara');

  // Character-precise when wordSnap is false.
  const s4 = snapSelection(doc, table, u16Ank, u16Ank + 3, false);
  assert.ok(s4);
  assert.equal(cpSlice(doc, table, s4.start, s4.end), 'nka');
});

test('overlapping and nested span slicing produces flat slices and ignores zero-width', () => {
  const doc = 'Ankara Üniversitesi';
  const table = buildOffsetTable(doc);
  const lines = splitLines(doc, table);
  const spans = [
    span('s1', 0, 6, 'LOC', 'Ankara'),
    span('s2', 0, 19, 'ORG', 'Ankara Üniversitesi'),
    span('s3', 3, 3, 'BAD', ''), // zero-width must be ignored
  ];
  const slices = sliceLine(lines[0], doc, table, spans);
  assert.equal(slices.length, 2);
  assert.equal(slices[0].cpStart, 0);
  assert.equal(slices[0].cpEnd, 6);
  assert.equal(slices[0].text, 'Ankara');
  assert.deepEqual(slices[0].spans.map((s) => s.label), ['ORG', 'LOC']);

  assert.equal(slices[1].cpStart, 6);
  assert.equal(slices[1].cpEnd, 19);
  assert.equal(slices[1].text, ' Üniversitesi');
  assert.deepEqual(slices[1].spans.map((s) => s.label), ['ORG']);
});

test('spansByLine maps multi-line and single-line spans efficiently', () => {
  const doc = 'Satır 1\nSatır 2\nSatır 3';
  const table = buildOffsetTable(doc);
  const lines = splitLines(doc, table);
  const spans = [
    span('s1', 0, 5, 'A'),
    span('s2', 5, 13, 'B'), // crosses line 0 -> line 1
    span('s3', 16, 23, 'C'), // line 2
  ];
  const map = spansByLine(lines, spans);
  assert.deepEqual(map.get(0)?.map((s) => s.id), ['s1', 's2']);
  assert.deepEqual(map.get(1)?.map((s) => s.id), ['s2']);
  assert.deepEqual(map.get(2)?.map((s) => s.id), ['s3']);
});

test('buildLineChunks and chunkForLine group lines into fixed-size chunks', () => {
  assert.deepEqual(buildLineChunks([], 200), []);
  assert.equal(chunkForLine(0, 0), -1);

  const doc = Array.from({ length: 405 }, (_, i) => `line-${i}`).join('\r\n');
  const table = buildOffsetTable(doc);
  const lines = splitLines(doc, table);
  assert.equal(lines.length, 405);

  const chunks = buildLineChunks(lines);
  assert.equal(CHUNK_SIZE, 200);
  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks[0], {
    index: 0,
    startLine: 0,
    endLine: 200,
    u16Start: lines[0].u16Start,
    u16End: lines[199].u16End,
  });
  assert.deepEqual(chunks[1], {
    index: 1,
    startLine: 200,
    endLine: 400,
    u16Start: lines[200].u16Start,
    u16End: lines[399].u16End,
  });
  assert.deepEqual(chunks[2], {
    index: 2,
    startLine: 400,
    endLine: 405,
    u16Start: lines[400].u16Start,
    u16End: lines[404].u16End,
  });

  assert.equal(chunkForLine(-5, chunks.length), 0);
  assert.equal(chunkForLine(0, chunks.length), 0);
  assert.equal(chunkForLine(199, chunks.length), 0);
  assert.equal(chunkForLine(200, chunks.length), 1);
  assert.equal(chunkForLine(404, chunks.length), 2);
  assert.equal(chunkForLine(9999, chunks.length), 2);
});

test('mapSpansToLines locates single-line, multi-chunk, and invalid spans', () => {
  const doc = Array.from({ length: 405 }, (_, i) => `L${String(i).padStart(3, '0')}`).join('\n');
  const table = buildOffsetTable(doc);
  const lines = splitLines(doc, table);

  const spans: TextSpan[] = [
    span('s1', lines[0].cpStart, lines[0].cpEnd, 'A'),
    // Crosses chunk 0 -> chunk 1 boundary (lines 199..201).
    span('s2', lines[199].cpStart + 1, lines[201].cpEnd - 1, 'B'),
    // Last line in chunk 2.
    span('s3', lines[404].cpStart, lines[404].cpEnd, 'C'),
    // Zero-width and newline-only spans must be skipped.
    span('z', 10, 10, 'BAD'),
    span('nl', lines[0].cpEnd, lines[1].cpStart, 'NL'),
  ];

  const locs = mapSpansToLines(lines, spans);
  assert.deepEqual(locs.get('s1'), { firstLine: 0, lastLine: 0, firstChunk: 0, lastChunk: 0 });
  assert.deepEqual(locs.get('s2'), { firstLine: 199, lastLine: 201, firstChunk: 0, lastChunk: 1 });
  assert.deepEqual(locs.get('s3'), { firstLine: 404, lastLine: 404, firstChunk: 2, lastChunk: 2 });
  assert.equal(locs.has('z'), false);
  assert.equal(locs.has('nl'), false);
});

test('sameLineSpans checks rendered fields and handles empty/identical references', () => {
  const a = span('s1', 0, 5, 'PER', 'Ahmet');
  const b: TextSpan = { ...a };
  assert.equal(sameLineSpans(EMPTY_SPANS, undefined), true);
  assert.equal(sameLineSpans([], EMPTY_SPANS), true);
  assert.equal(sameLineSpans([a], [b]), true);
  assert.equal(sameLineSpans([a], [{ ...a, id: 's2' }]), false);
  assert.equal(sameLineSpans([a], [{ ...a, start: 1 }]), false);
  assert.equal(sameLineSpans([a], [{ ...a, end: 6 }]), false);
  assert.equal(sameLineSpans([a], [{ ...a, label: 'ORG' }]), false);
  assert.equal(sameLineSpans([a], [{ ...a, review: 'pending' }]), false);
  assert.equal(sameLineSpans([a], [{ ...a, score: 0.9 }]), false);
  assert.equal(sameLineSpans([a], [a, b]), false);
});

test('estimateChunkHeight scales linearly and handles non-positive counts', () => {
  assert.equal(estimateChunkHeight(0), 0);
  assert.equal(estimateChunkHeight(-10), 0);
  assert.equal(estimateChunkHeight(200), 6450);
  assert.equal(estimateChunkHeight(10, 30), 300);
});

test('80,000-line document splits, chunks, and maps last-line span cleanly', () => {
  const lineText = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const doc = Array.from({ length: 80000 }, () => lineText).join('\n');
  const table = buildOffsetTable(doc);
  const lines = splitLines(doc, table);
  assert.equal(lines.length, 80000);
  const chunks = buildLineChunks(lines);
  assert.equal(chunks.length, 400);
  assert.equal(chunks[399].startLine, 79800);
  assert.equal(chunks[399].endLine, 80000);

  const last = lines[79999];
  const lastSpan = span('last', last.cpStart, last.cpStart + 10, 'END');
  const locs = mapSpansToLines(lines, [lastSpan]);
  assert.deepEqual(locs.get('last'), { firstLine: 79999, lastLine: 79999, firstChunk: 399, lastChunk: 399 });
  assert.deepEqual(spansByLine(lines, [lastSpan]).get(79999)?.map((s) => s.id), ['last']);
});
