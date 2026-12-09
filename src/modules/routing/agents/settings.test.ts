import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  defaultSettings,
  loadSettings,
  resolveAgentColor,
  sanitizeSettings,
  saveSettings,
  SETTINGS_STORAGE_KEY,
  type StorageLike,
} from './settings.ts';
import { AGENT_IDS, LOOKS } from './sprites.ts';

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

test('defaultSettings provides expected defaults (size 1.5 = 24 px) for all five agents', () => {
  const s = defaultSettings();
  assert.equal(s.enabled, true);
  assert.equal(s.scope, 'everywhere');
  assert.equal(s.size, 1.5);
  assert.equal(s.speed, 1);
  assert.equal(s.meetings, true);
  assert.equal(s.reactions, true);
  for (const id of AGENT_IDS) {
    assert.deepEqual(s.agents[id], { name: '', color: '', accessory: true, roam: true });
    assert.equal(resolveAgentColor(id, s), LOOKS[id].color);
  }
});

test('sanitizeSettings falls back invalid values field by field and migrates old stored sizes (2, 3, 4)', () => {
  // Legacy stored sizes remain valid: 2 -> medium (2), 3 -> large (3), 4 -> large (3).
  assert.equal(sanitizeSettings({ size: 1.5 }).size, 1.5);
  assert.equal(sanitizeSettings({ size: 2 }).size, 2);
  assert.equal(sanitizeSettings({ size: 3 }).size, 3);
  assert.equal(sanitizeSettings({ size: 4 }).size, 3);

  const cleaned = sanitizeSettings({
    enabled: false,
    scope: 'bogus',
    size: 5,
    speed: 3.5,
    meetings: 'yes',
    reactions: false,
    agents: {
      'image-2d': {
        name: 'Piksel 1',
        color: '#ABCDEF',
        accessory: false,
        roam: 'no',
      },
      audio: {
        name: 'A'.repeat(21), // > 20 chars -> fallback to ''
        color: 'red', // not #rrggbb -> fallback to ''
        accessory: 'true',
        roam: false,
      },
      video: {
        name: '   ', // whitespace only -> ''
        color: '#123456',
        accessory: true,
        roam: true,
      },
    },
  });

  assert.equal(cleaned.enabled, false);
  assert.equal(cleaned.scope, 'everywhere');
  assert.equal(cleaned.size, 1.5);
  assert.equal(cleaned.speed, 1);
  assert.equal(cleaned.meetings, true);
  assert.equal(cleaned.reactions, false);

  assert.deepEqual(cleaned.agents['image-2d'], {
    name: 'Piksel 1',
    color: '#abcdef',
    accessory: false,
    roam: true,
  });
  assert.deepEqual(cleaned.agents.audio, {
    name: '',
    color: '',
    accessory: true,
    roam: false,
  });
  assert.deepEqual(cleaned.agents.video, {
    name: '',
    color: '#123456',
    accessory: true,
    roam: true,
  });
  assert.deepEqual(cleaned.agents['pointcloud-3d'], { name: '', color: '', accessory: true, roam: true });
  assert.deepEqual(cleaned.agents['text-multimodal'], { name: '', color: '', accessory: true, roam: true });
});

test('loadSettings and saveSettings round-trip through localStorage key agents.v1 and survive corrupt JSON', () => {
  const corrupt = memoryStorage({ [SETTINGS_STORAGE_KEY]: '{not json' });
  assert.deepEqual(loadSettings(corrupt), defaultSettings());

  const store = memoryStorage();
  const custom = defaultSettings();
  custom.enabled = false;
  custom.scope = 'agents-page';
  custom.size = 3;
  custom.speed = 1.6;
  custom.meetings = false;
  custom.agents['pointcloud-3d'] = { name: 'Küpik', color: '#14b8a6', accessory: false, roam: true };

  saveSettings(custom, store);
  assert.ok(store.data[SETTINGS_STORAGE_KEY]);
  const loaded = loadSettings(store);
  assert.deepEqual(loaded, custom);
  assert.equal(resolveAgentColor('pointcloud-3d', loaded), '#14b8a6');
});
