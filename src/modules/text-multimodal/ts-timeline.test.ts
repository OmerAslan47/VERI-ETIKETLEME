import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampTsView,
  fitTsView,
  fmtTsTime,
  hitTsRegion,
  nextTsRegionId,
  parseTzOffsetMin,
  snapToGrid,
  splitTsRegion,
  tsRowsFor,
  zoomTsAround,
  type TsRegion,
} from './ts-timeline.ts';

function reg(partial: Partial<TsRegion> & { id: string; start: number; end: number; label: string }): TsRegion {
  return {
    kind: 'segment',
    channels: [],
    note: '',
    source: 'manual',
    review: 'accepted',
    ...partial,
  };
}

test('fitTsView, clampTsView, and zoomTsAround keep anchor time fixed and stay in bounds', () => {
  const view = fitTsView(100, 200, 500, 'seconds');
  assert.equal(view.start, 100);
  assert.equal(view.pxPerUnit, 5);

  // Zoom 2x around pixel 250 (which is time = 150)
  const zoomed = zoomTsAround(view, 2, 250, 100, 200, 500, 'seconds');
  assert.equal(zoomed.pxPerUnit, 10);
  assert.equal(zoomed.start + 250 / zoomed.pxPerUnit, 150);

  // Clamping past left and right bounds
  const clampedLeft = clampTsView({ start: 50, pxPerUnit: 10 }, 100, 200, 500, 'seconds');
  assert.equal(clampedLeft.start, 100);
  const clampedRight = clampTsView({ start: 190, pxPerUnit: 10 }, 100, 200, 500, 'seconds');
  assert.equal(clampedRight.start, 150);
});

test('hitTsRegion hits point within 5 px, chooses shortest overlapping segment, and distinguishes edges vs body', () => {
  const view = { start: 0, pxPerUnit: 10 }; // 1 unit = 10 px
  const regions: TsRegion[] = [
    reg({ id: 'long', start: 10, end: 25, label: 'walk' }), // x: 100..250
    reg({ id: 'short', start: 14, end: 16, label: 'walk' }), // x: 140..160
    reg({ id: 'pt', kind: 'point', start: 20, end: 20, label: 'walk' }), // x: 200
  ];

  // Inside both long and short -> shortest wins
  assert.deepEqual(hitTsRegion(regions, 'walk', 150, view), { id: 'short', part: 'body' });
  // Edge of short segment
  assert.deepEqual(hitTsRegion(regions, 'walk', 141, view), { id: 'short', part: 'start' });
  assert.deepEqual(hitTsRegion(regions, 'walk', 159, view), { id: 'short', part: 'end' });
  // Point within 5 px wins over enclosing long segment
  assert.deepEqual(hitTsRegion(regions, 'walk', 204, view), { id: 'pt', part: 'point' });
  assert.deepEqual(hitTsRegion(regions, 'walk', 196, view), { id: 'pt', part: 'point' });
  // 6 px away from point -> falls back to enclosing long segment body
  assert.deepEqual(hitTsRegion(regions, 'walk', 206, view), { id: 'long', part: 'body' });
  // Wrong row -> null
  assert.equal(hitTsRegion(regions, 'other', 150, view), null);
});

test('splitTsRegion splits segments and rejects points or out-of-bounds split time', () => {
  const seg = reg({ id: 'r1', start: 10, end: 20, label: 'walk', note: 'hello' });
  const parts = splitTsRegion(seg, 14, 'r2');
  assert.ok(parts);
  assert.equal(parts[0].start, 10);
  assert.equal(parts[0].end, 14);
  assert.equal(parts[0].note, 'hello');
  assert.equal(parts[1].id, 'r2');
  assert.equal(parts[1].start, 14);
  assert.equal(parts[1].end, 20);
  assert.equal(parts[1].note, '');

  assert.equal(splitTsRegion(seg, 10, 'r2'), null);
  assert.equal(splitTsRegion(seg, 25, 'r2'), null);
  assert.equal(splitTsRegion(reg({ id: 'p1', kind: 'point', start: 12, end: 12, label: 'hit' }), 12, 'r2'), null);
});

test('calendar formatting with timezone offset, row ordering, and reserved id skipping', () => {
  const utcMs = Date.UTC(2026, 4, 1, 10, 0, 5);
  assert.equal(parseTzOffsetMin('+03:00'), 180);
  assert.equal(parseTzOffsetMin('-05:30'), -330);
  assert.equal(fmtTsTime(utcMs, 'epoch_ms', 'utc', utcMs, 180, 1000), '10:00:05');
  assert.equal(fmtTsTime(utcMs, 'epoch_ms', 'file', utcMs, 180, 1000), '13:00:05');
  assert.equal(fmtTsTime(utcMs + 2500, 'epoch_ms', 'relative', utcMs, 180, 1000), '+2.5s');

  const rows = tsRowsFor([reg({ id: 'r1', start: 0, end: 1, label: 'b' })], 'a', ['a', 'b']);
  assert.deepEqual(rows, ['a', 'b']);
  assert.equal(nextTsRegionId([{ id: 'r1' }], ['r2']), 'r3');
});

test('snapToGrid rounds to whole ms / 1 µs and never leaves fractional file bounds', () => {
  const lo = 1767225600000.4;
  const hi = 1767225610000.6;
  assert.equal(snapToGrid(1767225605000.7, lo, hi, 1), 1767225605001);
  assert.equal(snapToGrid(lo, lo, hi, 1), 1767225600001);
  assert.equal(snapToGrid(hi, lo, hi, 1), 1767225610000);
  assert.equal(snapToGrid(0.0000004, 0.0000004, 10.0000006, 1e6), 0.000001);
  assert.equal(snapToGrid(10.0000006, 0.0000004, 10.0000006, 1e6), 10);
  assert.equal(snapToGrid(12.3456789, 0, 20, 1e6), 12.345679);
  // No grid point inside the range: clamp only.
  assert.equal(snapToGrid(0.5, 0.4, 0.6, 1), 0.5);
  assert.equal(snapToGrid(0.9, 0.4, 0.6, 1), 0.6);
});
