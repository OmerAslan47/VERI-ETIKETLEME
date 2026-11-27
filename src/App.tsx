import { Suspense, useEffect, useState } from 'react';
import { LANGS, LOCALES, moduleKey, type Key, type Lang } from './i18n/index.ts';
import { MODULES } from './modules/registry.ts';
import { CATEGORIES } from './modules/types.ts';
import Placeholder from './Placeholder.tsx';
import { applyLang, applyTheme, type Theme } from './prefs.ts';
import { SCREENS } from './screens.ts';

const moduleFromHash = () => MODULES.find((m) => location.hash === `#/${m.id}`) ?? MODULES[0];

// Shell: sidebar menu grouped by category, language and theme controls, and the active module's screen.
export default function App({ initialLang, initialTheme }: { initialLang: Lang; initialTheme: Theme }) {
  const [lang, setLang] = useState(initialLang);
  const [theme, setTheme] = useState(initialTheme);
  const [active, setActive] = useState(moduleFromHash);
  const t = (key: Key) => LOCALES[lang][key];
  // Only an explicit choice is saved, so an untouched app keeps using the system theme at startup.
  const chooseLang = (next: Lang) => {
    setLang(next);
    applyLang(next);
    localStorage.setItem('lang', next);
  };
  const chooseTheme = (next: Theme) => {
    setTheme(next);
    applyTheme(next);
    localStorage.setItem('theme', next);
  };

  useEffect(() => {
    const onHashChange = () => setActive(moduleFromHash());
    addEventListener('hashchange', onHashChange);
    return () => removeEventListener('hashchange', onHashChange);
  }, []);

  const Screen = SCREENS[active.id];
  const nextTheme = theme === 'dark' ? 'light' : 'dark';
  const themeLabel = t(nextTheme === 'dark' ? 'theme.toDark' : 'theme.toLight');

  return (
    <div className="app">
      <aside className="sidebar">
        <p className="brand">{t('app.name')}</p>
        <nav aria-label={t('nav.label')}>
          {CATEGORIES.map((category) => (
            <section key={category}>
              <h2>{t(`category.${category}`)}</h2>
              {MODULES.filter((m) => m.category === category).map((m) => (
                <a key={m.id} href={`#/${m.id}`} aria-current={m.id === active.id ? 'page' : undefined}>
                  <span aria-hidden="true">{m.icon}</span>
                  {t(moduleKey(m.id, 'title'))}
                </a>
              ))}
            </section>
          ))}
        </nav>
        <div className="controls">
          <select aria-label={t('lang.label')} value={lang} onChange={(e) => chooseLang(e.target.value as Lang)}>
            {LANGS.map((l) => (
              <option key={l.code} value={l.code} lang={l.code}>
                {l.name}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => chooseTheme(nextTheme)} aria-label={themeLabel} title={themeLabel}>
            {nextTheme === 'dark' ? '☾' : '☀'}
          </button>
        </div>
      </aside>
      <main className="content">
        {Screen ? (
          <Suspense>
            <Screen t={t} lang={lang} />
          </Suspense>
        ) : (
          <Placeholder manifest={active} t={t} />
        )}
      </main>
    </div>
  );
}
