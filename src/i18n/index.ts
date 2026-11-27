import ar from './locales/ar.ts';
import de from './locales/de.ts';
import en from './locales/en.ts';
import hi from './locales/hi.ts';
import ru from './locales/ru.ts';
import tr from './locales/tr.ts';
import type { Dict } from './locales/tr.ts';
import zh from './locales/zh.ts';

export type Lang = 'tr' | 'en' | 'zh' | 'ru' | 'hi' | 'de' | 'ar';
export type Key = keyof Dict;
export type Translate = (key: Key) => string;

// Selector order. Each name is written in its own language; only Arabic is right-to-left.
export const LANGS: readonly { code: Lang; name: string; dir: 'ltr' | 'rtl' }[] = [
  { code: 'tr', name: 'Türkçe', dir: 'ltr' },
  { code: 'en', name: 'English', dir: 'ltr' },
  { code: 'zh', name: '中文', dir: 'ltr' },
  { code: 'ru', name: 'Русский', dir: 'ltr' },
  { code: 'hi', name: 'हिन्दी', dir: 'ltr' },
  { code: 'de', name: 'Deutsch', dir: 'ltr' },
  { code: 'ar', name: 'العربية', dir: 'rtl' },
];

export const LOCALES: Record<Lang, Dict> = { tr, en, zh, ru, hi, de, ar };

export const isLang = (value: unknown): value is Lang => LANGS.some((l) => l.code === value);

// Replaces {name} placeholders, e.g. fill('{count} frames', { count: 5 }); unknown names stay as written.
export const fill = (text: string, values: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));

// Module texts are keyed by registry ids: module.<id>.title / .desc / .slot.<slot>.
// i18n.test.ts checks that every key built here exists.
export const moduleKey = (id: string, part: 'title' | 'desc' | `slot.${string}`) => `module.${id}.${part}` as Key;
