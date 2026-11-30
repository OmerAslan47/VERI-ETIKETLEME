import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AudioRegion } from './timeline.ts';
import {
  MAX_PX_PER_SEC, clampView, fitView, fmtTime, freeSegments, hitRegion, rowsFor, splitRegion, tickStep, waveColumns, zoomAround,
} from './timeline.ts';

const region = (r: Partial<AudioRegion>): AudioRegion => ({
  id: 'a', lane: 'speech', start: 1, end: 2, label: 'S1', text: '', emotion: '', tags: [], source: 'manual', review: 'accepted', ...r,
});

test('fmtTime shows minutes, seconds and milliseconds', () => {
  assert.equal(fmtTime(0), '0:00.000');
  assert.equal(fmtTime(62.3456), '1:02.346');
  assert.equal(fmtTime(3600), '60:00.000');
});

test('zoom keeps the time under the pointer and stays inside the file', () => {
  const fit = fitView(100, 1000);
  assert.deepEqual(fit, { start: 0, pxPerSec: 10 });
  const z = zoomAround(fit, 4, 500, 100, 1000); // pointer at 50 s
  assert.equal(z.pxPerSec, 40);
  assert.equal(z.start + 500 / z.pxPerSec, 50);
  assert.deepEqual(zoomAround(fit, 0.5, 500, 100, 1000), fit); // cannot zoom out past the whole file
  assert.equal(zoomAround(fit, 1e9, 0, 100, 1000).pxPerSec, MAX_PX_PER_SEC);
  assert.deepEqual(clampView({ start: 95, pxPerSec: 40 }, 100, 1000), { start: 75, pxPerSec: 40 }); // not past the end
});

test('rows: one per label, speakers before events, palette order, the active label even when unused', () => {
  const rows = rowsFor(
    [region({ label: 'Zeynep' }), region({ label: 'Ali' }), region({ lane: 'event', label: 'dog' }), region({ label: 'Ali' })],
    { lane: 'event', label: 'car' },
    { speech: ['Zeynep', 'Ali'], event: [] },
  );
  assert.deepEqual(rows, [
    { lane: 'speech', label: 'Zeynep' }, { lane: 'speech', label: 'Ali' }, { lane: 'event', label: 'car' }, { lane: 'event', label: 'dog' },
  ]);
});

test('hitRegion finds edges, bodies and the shortest of overlapping regions', () => {
  const view = { start: 0, pxPerSec: 100 };
  const row = { lane: 'speech' as const, label: 'S1' };
  const regions = [region({ id: 'long', start: 0, end: 10 }), region({ id: 'short', start: 2, end: 3 }), region({ id: 'other', label: 'S2', start: 0, end: 10 })];
  assert.deepEqual(hitRegion(regions, row, 250, view), { id: 'short', part: 'body' });
  assert.deepEqual(hitRegion(regions, row, 203, view), { id: 'short', part: 'start' });
  assert.deepEqual(hitRegion(regions, row, 298, view), { id: 'short', part: 'end' });
  assert.deepEqual(hitRegion(regions, row, 600, view), { id: 'long', part: 'body' });
  assert.equal(hitRegion(regions, row, 1200, view), null);
  assert.equal(hitRegion(regions, undefined, 250, view), null);
});

test('waveColumns gathers the peaks under each pixel and stops at the end of the sound', () => {
  const peaks = { rate: 10, min: Int16Array.from([-1, -5, -2, 0]), max: Int16Array.from([1, 2, 7, 0]) };
  const whole = waveColumns(peaks, { start: 0, pxPerSec: 5 }, 4); // 2 buckets per pixel
  assert.deepEqual([...whole.lo.subarray(0, whole.count)], [-5, -2]);
  assert.deepEqual([...whole.hi.subarray(0, whole.count)], [2, 7]);
  const close = waveColumns(peaks, { start: 0.1, pxPerSec: 20 }, 3); // half a bucket per pixel
  assert.deepEqual([...close.hi], [2, 2, 7]);
});

test('tickStep, splitRegion and freeSegments', () => {
  assert.equal(tickStep(100), 1);
  assert.equal(tickStep(1), 120);
  const [a, b] = splitRegion(region({ text: 'merhaba dünya' }), 1.25, 'n')!;
  assert.deepEqual([a.start, a.end, a.text, b.id, b.start, b.end, b.text], [1, 1.25, 'merhaba dünya', 'n', 1.25, 2, '']);
  assert.equal(splitRegion(region({}), 2, 'n'), null);
  const free = freeSegments([{ start: 0, end: 0.9 }, { start: 1.5, end: 3 }, { start: 5, end: 6 }], [region({}), region({ lane: 'event', start: 5, end: 6 })]);
  assert.deepEqual(free, [{ start: 0, end: 0.9 }, { start: 5, end: 6 }]);
});
