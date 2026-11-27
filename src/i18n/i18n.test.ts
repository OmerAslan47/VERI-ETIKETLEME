import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODULES } from '../modules/registry.ts';
import { CATEGORIES } from '../modules/types.ts';
import { LANGS, LOCALES } from './index.ts';
import tr from './locales/tr.ts';

test('the 7 required languages are offered and only Arabic is right-to-left', () => {
  assert.deepEqual(LANGS.map((l) => l.code), ['tr', 'en', 'zh', 'ru', 'hi', 'de', 'ar']);
  assert.deepEqual(LANGS.filter((l) => l.dir === 'rtl').map((l) => l.code), ['ar']);
});

test('every locale has exactly the keys of tr, none empty', () => {
  const keys = Object.keys(tr).sort();
  for (const { code } of LANGS) {
    const dict: Record<string, string> = LOCALES[code];
    assert.deepEqual(Object.keys(dict).sort(), keys, code);
    for (const key of keys) assert.ok(dict[key].trim(), `${code}: ${key}`);
  }
});

test('every translation keeps the {placeholders} of the Turkish text', () => {
  const names = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const { code } of LANGS) {
    const dict: Record<string, string> = LOCALES[code];
    for (const [key, text] of Object.entries(tr)) assert.deepEqual(names(dict[key]), names(text), `${code}: ${key}`);
  }
});

test('category and module texts match the registry exactly', () => {
  const expected = [
    ...CATEGORIES.map((c) => `category.${c}`),
    ...MODULES.flatMap((m) => [
      `module.${m.id}.title`,
      `module.${m.id}.desc`,
      ...m.slots.map((slot) => `module.${m.id}.slot.${slot}`),
    ]),
  ];
  const actual = Object.keys(tr).filter((k) => k.startsWith('category.') || k.startsWith('module.'));
  assert.deepEqual(actual.sort(), expected.sort());
});
