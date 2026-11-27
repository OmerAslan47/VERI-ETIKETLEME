import { LANGS, LOCALES, isLang, type Lang } from './i18n/index.ts';

export type Theme = 'light' | 'dark';

// A preference is saved only when the user picks it; otherwise Turkish and the system theme at startup.
export function initialLang(): Lang {
  const saved = localStorage.getItem('lang');
  return isLang(saved) ? saved : 'tr';
}

export function initialTheme(): Theme {
  const saved = localStorage.getItem('theme');
  if (saved === 'light' || saved === 'dark') return saved;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyLang(lang: Lang) {
  const root = document.documentElement;
  root.lang = lang;
  root.dir = LANGS.find((l) => l.code === lang)!.dir;
  document.title = LOCALES[lang]['app.name'];
}

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
}
