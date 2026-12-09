import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  collectKinds,
  filterItems,
  formatBytes,
  formatRelativeTime,
  normalizeBrokenReason,
  normalizeKind,
  parseVersioningError,
  summarizeStatuses,
} from './helpers.ts';

test('summarizeStatuses computes counts and percentages for all four statuses', () => {
  const empty = summarizeStatuses([]);
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.counts, { unlabeled: 0, draft: 0, reviewed: 0, approved: 0 });
  assert.deepEqual(empty.pct, { unlabeled: 0, draft: 0, reviewed: 0, approved: 0 });

  const s = summarizeStatuses([
    { status: 'unlabeled' },
    { status: 'draft' },
    { status: 'draft' },
    { status: 'reviewed' },
    { status: 'approved' },
  ]);
  assert.equal(s.total, 5);
  assert.deepEqual(s.counts, { unlabeled: 1, draft: 2, reviewed: 1, approved: 1 });
  assert.deepEqual(s.pct, { unlabeled: 20, draft: 40, reviewed: 20, approved: 20 });
});

test('filterItems applies status, kind, and case-insensitive rel substring search', () => {
  const items = [
    { rel: 'train/Cat_01.png', kind: 'image', labeled: true, status: 'draft' as const, at: null },
    { rel: 'train/dog_02.png', kind: 'image', labeled: true, status: 'approved' as const, at: null },
    { rel: 'clips/Cat.wav', kind: 'audio', labeled: false, status: 'unlabeled' as const, at: null },
  ];
  assert.deepEqual(collectKinds(items), ['image', 'audio']);
  assert.equal(filterItems(items, { status: 'all', kind: 'all', search: '' }).length, 3);
  assert.deepEqual(
    filterItems(items, { status: 'all', kind: 'all', search: '  CAT ' }).map((i) => i.rel),
    ['train/Cat_01.png', 'clips/Cat.wav'],
  );
  assert.deepEqual(
    filterItems(items, { status: 'draft', kind: 'image', search: 'cat' }).map((i) => i.rel),
    ['train/Cat_01.png'],
  );
  assert.equal(filterItems(items, { status: 'reviewed', kind: 'all', search: '' }).length, 0);
});

test('normalizeKind, normalizeBrokenReason, and parseVersioningError map known and unknown inputs', () => {
  assert.equal(normalizeKind('pointcloud'), 'pointcloud');
  assert.equal(normalizeKind('cloud'), 'pointcloud');
  assert.equal(normalizeKind('series'), 'timeseries');
  assert.equal(normalizeKind('time-series'), 'timeseries');
  assert.equal(normalizeKind('unknown-xyz'), 'other');

  assert.equal(normalizeBrokenReason('empty'), 'empty');
  assert.equal(normalizeBrokenReason('invalid-json'), 'invalidJson');
  assert.equal(normalizeBrokenReason('unreadable'), 'unreadable');
  assert.equal(normalizeBrokenReason('something-else'), 'unknown');

  assert.equal(
    parseVersioningError(new Error('Error invoking remote method: Error: VERSION_CORRUPT')),
    'screen.versioning.error.VERSION_CORRUPT',
  );
  assert.equal(parseVersioningError(new Error('anything else')), 'screen.versioning.error.VERSIONING_FAILED');
});

test('formatRelativeTime and formatBytes format cleanly with Intl', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  assert.ok(formatRelativeTime('2026-12-09T11:55:00Z', 'en', now).includes('5'));
  assert.equal(formatBytes(512, 'en'), '512 B');
  assert.equal(formatBytes(2048, 'en'), '2 KB');
});
