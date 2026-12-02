import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  countImagePending,
  extractRegionChips,
  firstErrorStep,
  hitVlmRegion,
  insertRegionChip,
  nextMessageId,
  nextRegionId,
  summarizeAction,
  type StepReview,
  type VlmMessage,
  type VlmRegion,
} from './vlm-helpers.ts';

describe('vlm-helpers', () => {
  it('generates unique sequential region and message ids', () => {
    assert.equal(nextRegionId([]), 'r1');
    assert.equal(nextRegionId([{ id: 'r1' }, { id: 'r3' }]), 'r2');
    assert.equal(nextMessageId([{ id: 'm1' }, { id: 'm2' }]), 'm3');
  });

  it('inserts and extracts [rN] region chips without duplicates', () => {
    const m: VlmMessage = { id: 'm1', role: 'assistant', text: 'Click button', regionIds: [] };
    const m2 = insertRegionChip(m, 'r1');
    assert.equal(m2.text, 'Click button [r1]');
    assert.deepEqual(m2.regionIds, ['r1']);
    const m3 = insertRegionChip(m2, 'r1');
    assert.deepEqual(m3.regionIds, ['r1']);
    assert.deepEqual(extractRegionChips('Use [r1] and [r2] not [x9]', new Set(['r1', 'r2'])), ['r1', 'r2']);
  });

  it('hit-tests points before bboxes and picks smallest bbox', () => {
    const regions: VlmRegion[] = [
      { id: 'r1', type: 'bbox', points: [[0, 0], [100, 100]], label: 'big', source: 'manual', review: 'accepted' },
      { id: 'r2', type: 'bbox', points: [[20, 20], [50, 50]], label: 'small', source: 'manual', review: 'accepted' },
      { id: 'r3', type: 'point', points: [[30, 30]], label: 'pt', source: 'manual', review: 'accepted' },
    ];
    assert.equal(hitVlmRegion(regions, [31, 31], 5)?.id, 'r3');
    assert.equal(hitVlmRegion(regions, [45, 45], 5)?.id, 'r2');
    assert.equal(hitVlmRegion(regions, [90, 90], 5)?.id, 'r1');
    assert.equal(hitVlmRegion(regions, [120, 120], 5), null);
  });

  it('summarizes actions, counts pending items, and finds first error step', () => {
    assert.equal(summarizeAction({ type: 'click', point: [120.4, 80.6] }), 'click (120,81)');
    assert.equal(summarizeAction({ type: 'drag', point: [10, 20], to: [50, 60] }), 'drag (10,20) ->(50,60)');
    assert.equal(summarizeAction({ type: 'tool', toolCall: { name: 'search', arguments: '{}' } }), 'tool search()');

    assert.equal(
      countImagePending(
        [{ id: 'r1', type: 'point', points: [[1, 1]], label: 'a', source: 'auto', review: 'pending' }],
        [{ id: 'm1', role: 'assistant', text: 'x', regionIds: [], source: 'auto', review: 'pending' }],
        'cap',
        'pending',
      ),
      3,
    );

    const rev: StepReview[] = [
      { stepIndex: 0, verdict: 'correct', errorType: null, correctedAction: null, note: '' },
      { stepIndex: 1, verdict: 'unsure', errorType: null, correctedAction: null, note: '' },
      { stepIndex: 2, verdict: 'incorrect', errorType: 'wrong_target', correctedAction: null, note: '' },
    ];
    assert.equal(firstErrorStep(rev), 2);
  });
});
