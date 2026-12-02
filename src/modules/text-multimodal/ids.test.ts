import assert from 'node:assert/strict';
import test from 'node:test';
import { nextId } from './ids.ts';

test('nextId skips both existing and reserved span/relation ids', () => {
  assert.equal(nextId('s', []), 's1');
  assert.equal(nextId('s', [{ id: 's1' }], ['s2']), 's3');
  assert.equal(nextId('s', [], new Set(['s1', 's2'])), 's3');
  assert.equal(nextId('s', [{ id: 's1' }, { id: 's3' }], ['s2', 's4']), 's5');
  assert.equal(nextId('r', [], ['r1']), 'r2');
  assert.equal(nextId('r', [{ id: 'r2' }], ['r1', 'r3']), 'r4');
});

test('store nextId never returns reserved ids across edits, undo/redo, predict and file switches', async () => {
  let stampSeq = 10;
  const docs = [
    {
      text: 'Ali went Ankara',
      charLength: 15,
      labels: {
        stamp: 1,
        direction: 'ltr' as const,
        spans: [{ id: 's1', start: 0, end: 3, label: 'PER', text: 'Ali', source: 'manual' as const, review: 'accepted' as const }],
        relations: [],
        kept: 2,
        reserved: { spans: ['s2'], relations: ['r1'] },
        charLength: 21,
      },
    },
    {
      text: 'Veli went Bursa',
      charLength: 15,
      labels: {
        stamp: null,
        direction: 'auto' as const,
        spans: [],
        relations: [],
        kept: 0,
        reserved: { spans: [], relations: [] },
        charLength: null,
      },
    },
  ];

  const textlab = {
    async pickFolder() {
      return {
        folderId: 1,
        name: 'docs',
        files: [{ rel: 'a.txt', labeled: true }, { rel: 'b.txt', labeled: false }],
        truncated: false,
        vocab: { spans: ['PER', 'LOC'], relations: ['visited'] },
      };
    },
    async open(_folderId: number, index: number) {
      return docs[index];
    },
    async save() {
      return { stamp: ++stampSeq };
    },
    async connect() {
      return { schemaVersion: 1 as const, modelId: 'm', modelVersion: '1', tasks: ['ner' as const, 'relation' as const] };
    },
    async disconnect() {},
    async predict() {
      return {
        spans: [
          { id: 'h1', start: 0, end: 3, label: 'PER', text: 'Ali', source: 'auto' as const, review: 'pending' as const },
          { id: 'h2', start: 4, end: 8, label: 'ACT', text: 'went', source: 'auto' as const, review: 'pending' as const },
        ],
        relations: [
          { id: 'hr1', from: 'h1', to: 'h2', label: 'did', direction: 'right' as const, source: 'auto' as const, review: 'pending' as const },
        ],
        droppedSpans: 0,
        droppedRelations: 0,
        dropped: 0,
      };
    },
  };

  const g = globalThis as Record<string, unknown>;
  const prevWindow = g.window;
  const prevAddEventListener = g.addEventListener;
  g.window = { bridge: { textlab } };
  g.addEventListener = () => {};

  try {
    // A non-literal specifier keeps tsconfig.node.json (no DOM lib) from type-checking the page store.
    const storePath = './store.ts';
    const store = await import(storePath);
    await store.openFolder();
    assert.deepEqual(store.getState().reserved, { spans: ['s2'], relations: ['r1'] });

    // Create span & relation: must skip reserved s2 and r1.
    store.createSpan(9, 15, 'LOC');
    assert.deepEqual(store.getState().spans.map((s: { id: string }) => s.id), ['s1', 's3']);
    assert.equal(store.createRelation('s1', 's3', 'visited'), true);
    assert.deepEqual(store.getState().relations.map((r: { id: string }) => r.id), ['r2']);

    // Undo relation + span, then create again: reserved ids still skipped.
    store.undo();
    store.undo();
    assert.deepEqual(store.getState().spans.map((s: { id: string }) => s.id), ['s1']);
    assert.deepEqual(store.getState().reserved, { spans: ['s2'], relations: ['r1'] });
    store.createSpan(9, 15, 'LOC');
    assert.deepEqual(store.getState().spans.map((s: { id: string }) => s.id), ['s1', 's3']);

    // Undo + redo, then predict: reserved span & relation ids still skipped.
    store.undo();
    store.redo();
    await store.connectHook({ transport: 'http', url: 'http://127.0.0.1:8000' });
    await store.predict();
    assert.deepEqual(store.getState().spans.map((s: { id: string }) => s.id), ['s1', 's3', 's4', 's5']);
    assert.deepEqual(store.getState().relations.map((r: { id: string }) => r.id), ['r2']);
    assert.ok(!store.getState().spans.some((s: { id: string }) => s.id === 's2'));
    assert.ok(!store.getState().relations.some((r: { id: string }) => r.id === 'r1'));

    // Flush autosave timer before switching files.
    assert.equal(await store.saveNow(), true);

    // File switch to file 1 (no reserved ids): can allocate s1, s2, r1 cleanly.
    await store.openAt(1, true);
    assert.deepEqual(store.getState().reserved, { spans: [], relations: [] });
    store.createSpan(0, 4, 'PER');
    store.createSpan(10, 15, 'LOC');
    assert.deepEqual(store.getState().spans.map((s: { id: string }) => s.id), ['s1', 's2']);
    assert.equal(store.createRelation('s1', 's2', 'visited'), true);
    assert.deepEqual(store.getState().relations.map((r: { id: string }) => r.id), ['r1']);

    // Switch back to file 0: reserved ids restored and skipped again.
    await store.openAt(0, true);
    assert.deepEqual(store.getState().reserved, { spans: ['s2'], relations: ['r1'] });
    store.createSpan(9, 15, 'LOC');
    assert.deepEqual(store.getState().spans.map((s: { id: string }) => s.id), ['s1', 's3']);
    assert.equal(await store.saveNow(), true);
  } finally {
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
    if (prevAddEventListener === undefined) delete g.addEventListener;
    else g.addEventListener = prevAddEventListener;
  }
});
