import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { MODULES } from './registry.ts';
import { CATEGORIES } from './types.ts';

const kebab = /^[a-z0-9]+(-[a-z0-9]+)*$/;

test('module ids are unique kebab-case', () => {
  const ids = MODULES.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, kebab);
});

test('slots are unique kebab-case within each module', () => {
  for (const m of MODULES) {
    assert.equal(new Set(m.slots).size, m.slots.length, m.id);
    for (const slot of m.slots) assert.match(slot, kebab, `${m.id}/${slot}`);
  }
});

test('every module folder is registered under its own id', () => {
  const folders = readdirSync(import.meta.dirname, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  assert.deepEqual(MODULES.map((m) => m.id).sort(), folders.sort());
});

test('every category has at least one module', () => {
  for (const c of CATEGORIES) assert.ok(MODULES.some((m) => m.category === c), c);
});

test('routing has one agent slot per labeling module', () => {
  const labeling = MODULES.filter((m) => m.category === 'labeling').map((m) => m.id);
  assert.deepEqual(MODULES.find((m) => m.id === 'routing')?.slots, labeling);
});
