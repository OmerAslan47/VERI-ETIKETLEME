import assert from 'node:assert/strict';
import { test } from 'node:test';
import { suggestFrames } from './suggest.ts';

test('frames per second drop as videos get longer', () => {
  assert.deepEqual(suggestFrames(2, 20), { count: 10, perSecond: 5 });
  assert.deepEqual(suggestFrames(45, 1350), { count: 90, perSecond: 2 });
  assert.deepEqual(suggestFrames(150, 4500), { count: 150, perSecond: 1 });
  assert.deepEqual(suggestFrames(1800, 54000), { count: 900, perSecond: 0.5 });
});

test('the suggestion stays within 1, 1000 and the frames the video has', () => {
  assert.equal(suggestFrames(7200, 216000).count, 1000);
  assert.equal(suggestFrames(2, 4).count, 4);
  assert.equal(suggestFrames(0.1, 3).count, 1);
});
