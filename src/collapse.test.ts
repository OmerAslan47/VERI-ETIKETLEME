import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  COLLAPSE_STORAGE_KEY,
  elementIdForKey,
  loadCollapsed,
  loadSidebarState,
  moduleIdFromHash,
  panelKey,
  saveCollapsed,
  saveSidebarState,
  SIDEBAR_STORAGE_KEY,
  sideKey,
  toggleCollapsedKey,
  type StorageLike,
} from './collapse.ts';

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem(key) {
      return Object.hasOwn(data, key) ? data[key] : null;
    },
    setItem(key, value) {
      data[key] = value;
    },
  };
}

test('panelKey uses the most specific non-generic class when present', () => {
  assert.equal(panelKey('image-2d', { classList: ['dock', 'dock-semantic'] }, 0), 'image-2d:dock-semantic');
  assert.equal(panelKey('image-2d', { className: 'dock dock-files' }, 4), 'image-2d:dock-files');
  assert.equal(panelKey('versioning', { classList: ['tool', 'ver-opened'] }, 1), 'versioning:ver-opened');
  assert.equal(panelKey('pointcloud-3d', { classList: ['pc3d-panel', 'pc3d-inspector'] }, 5), 'pointcloud-3d:pc3d-inspector');
});

test('panelKey distinguishes repeated agent cards via data-agent-card', () => {
  assert.equal(
    panelKey('routing', { classList: ['tool', 'routing-card'], dataset: { agentCard: 'audio' } }, 1),
    'routing:routing-card:audio',
  );
  assert.equal(
    panelKey('routing', { classList: ['tool', 'routing-card'], dataset: { agentCard: 'video' } }, 3),
    'routing:routing-card:video',
  );
});

test('panelKey falls back to kind#index for sections with only generic classes', () => {
  assert.equal(panelKey('audio', { classList: ['dock'] }, 0), 'audio:dock#0');
  assert.equal(panelKey('audio', { classList: ['dock'] }, 3), 'audio:dock#3');
  assert.equal(panelKey('data-prep', { classList: ['tool'] }, 2), 'data-prep:tool#2');
  assert.equal(panelKey('pointcloud-3d', { classList: ['pc3d-panel'] }, 1), 'pointcloud-3d:pc3d-panel#1');
  assert.equal(panelKey('image-2d', { classList: ['dock'] }, -4), 'image-2d:dock#0');
});

test('sideKey, moduleIdFromHash, and elementIdForKey produce stable identifiers', () => {
  assert.equal(sideKey('image-2d'), 'image-2d:side');
  assert.equal(sideKey('pointcloud-3d', 'start'), 'pointcloud-3d:side-start');
  assert.equal(moduleIdFromHash('#/versioning'), 'versioning');
  assert.equal(moduleIdFromHash('#/text-multimodal?x=1'), 'text-multimodal');
  assert.equal(moduleIdFromHash('', 'image-2d'), 'image-2d');
  assert.equal(elementIdForKey('image-2d:dock#0'), 'collapse-image-2d-dock-0');
  assert.equal(elementIdForKey('routing:routing-card:audio'), 'collapse-routing-routing-card-audio');
});

test('loadCollapsed and saveCollapsed round-trip deduplicated keys under ui.collapse', () => {
  const store = memoryStorage();
  assert.deepEqual([...loadCollapsed(store)], []);

  saveCollapsed(['image-2d:dock-semantic', 'audio:dock#1', 'image-2d:dock-semantic', '  '], store);
  assert.equal(store.data[COLLAPSE_STORAGE_KEY], JSON.stringify(['image-2d:dock-semantic', 'audio:dock#1']));
  assert.deepEqual([...loadCollapsed(store)], ['image-2d:dock-semantic', 'audio:dock#1']);

  const toggled = toggleCollapsedKey(loadCollapsed(store), 'audio:dock#1');
  assert.deepEqual([...toggled], ['image-2d:dock-semantic']);
  const toggledBack = toggleCollapsedKey(toggled, 'video:side');
  assert.deepEqual([...toggledBack], ['image-2d:dock-semantic', 'video:side']);
});

test('loadCollapsed handles corrupt JSON, non-array payloads, mixed types, and throwing storage', () => {
  assert.deepEqual([...loadCollapsed(memoryStorage({ [COLLAPSE_STORAGE_KEY]: '{broken' }))], []);
  assert.deepEqual([...loadCollapsed(memoryStorage({ [COLLAPSE_STORAGE_KEY]: '{"a":true}' }))], []);
  assert.deepEqual([...loadCollapsed(memoryStorage({ [COLLAPSE_STORAGE_KEY]: 'null' }))], []);
  assert.deepEqual(
    [...loadCollapsed(memoryStorage({ [COLLAPSE_STORAGE_KEY]: JSON.stringify(['ok:tool#0', 42, null, '', '  ', 'ok:side']) }))],
    ['ok:tool#0', 'ok:side'],
  );

  const throwing: StorageLike = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('quota');
    },
  };
  assert.deepEqual([...loadCollapsed(throwing)], []);
  assert.doesNotThrow(() => saveCollapsed(['x:tool#0'], throwing));
});

test('loadSidebarState and saveSidebarState persist open/rail under ui.sidebar with safe fallback', () => {
  const store = memoryStorage();
  assert.equal(loadSidebarState(store), 'open');

  saveSidebarState('rail', store);
  assert.equal(store.data[SIDEBAR_STORAGE_KEY], 'rail');
  assert.equal(loadSidebarState(store), 'rail');

  saveSidebarState('open', store);
  assert.equal(loadSidebarState(store), 'open');

  assert.equal(loadSidebarState(memoryStorage({ [SIDEBAR_STORAGE_KEY]: 'bogus' })), 'open');
  assert.equal(loadSidebarState(null), 'open');
});
