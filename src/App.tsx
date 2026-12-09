import { lazy, Suspense, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import CollapseLayer from './CollapseLayer.tsx';
import { loadSidebarState, saveSidebarState, type SidebarState } from './collapse.ts';
import { LANGS, LOCALES, moduleKey, type Key, type Lang } from './i18n/index.ts';
import { MODULES } from './modules/registry.ts';
import { getAgentSnapshot, subscribeAgents, toggleAgentsEnabled } from './modules/routing/agents/agent-store.ts';
import { CATEGORIES } from './modules/types.ts';
import Placeholder from './Placeholder.tsx';
import { applyLang, applyTheme, type Theme } from './prefs.ts';
import { SCREENS } from './screens.ts';
import Splash from './Splash.tsx';

const AgentLayer = lazy(() => import('./modules/routing/agents/AgentLayer.tsx'));
const moduleFromHash = () => MODULES.find((m) => location.hash === `#/${m.id}`) ?? MODULES[0];

// Shell: sidebar menu grouped by category, language and theme controls, and the active module's screen.
export default function App({ initialLang, initialTheme }: { initialLang: Lang; initialTheme: Theme }) {
  const [lang, setLang] = useState(initialLang);
  const [theme, setTheme] = useState(initialTheme);
  const [active, setActive] = useState(moduleFromHash);
  const [sidebar, setSidebar] = useState<SidebarState>(() => loadSidebarState());
  const [intro, setIntro] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [leaving, setLeaving] = useState(false);
  const { settings: agentSettings } = useSyncExternalStore(subscribeAgents, getAgentSnapshot);
  const t = (key: Key) => LOCALES[lang][key];
  const handleSplashLeave = useCallback(() => setLeaving(true), []);
  const handleSplashDone = useCallback(() => setIntro(false), []);
  const toggleSidebar = () => {
    setSidebar((prev) => {
      const next: SidebarState = prev === 'open' ? 'rail' : 'open';
      saveSidebarState(next);
      return next;
    });
  };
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
  const agentsToggleLabel = t(agentSettings.enabled ? 'screen.routing.toggleHide' : 'screen.routing.toggleShow');
  const sidebarToggleLabel = t(sidebar === 'open' ? 'ui.sidebar.collapse' : 'ui.sidebar.expand');
  const showAgentLayer =
    !intro && agentSettings.enabled && (agentSettings.scope === 'everywhere' || active.id === 'routing');
  const appClass = leaving ? 'app app-enter' : intro ? 'app app-waiting' : 'app';

  return (
    <>
      {intro && <Splash name={t('app.name')} onLeave={handleSplashLeave} onDone={handleSplashDone} />}
      <div className={appClass} data-sidebar={sidebar}>
        <aside className="sidebar" id="app-sidebar">
          <div className="brand-row">
            <p className="brand">
              <svg className="brand-mark" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
                <rect x="3" y="2" width="9" height="4" rx="1" fill="var(--accent)" />
                <rect x="4" y="9" width="16" height="11" fill="none" stroke="var(--accent)" strokeWidth="2" />
                <rect x="2" y="7" width="4" height="4" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.5" />
                <rect x="18" y="7" width="4" height="4" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.5" />
                <rect x="2" y="18" width="4" height="4" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.5" />
                <rect x="18" y="18" width="4" height="4" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.5" />
              </svg>
              <span className="brand-name">{t('app.name')}</span>
            </p>
            <button
              type="button"
              className="sidebar-toggle"
              aria-expanded={sidebar === 'open'}
              aria-controls="app-sidebar"
              aria-label={sidebarToggleLabel}
              title={sidebarToggleLabel}
              onKeyDown={(e) => {
                if (e.key === ' ' || e.key === 'Enter' || e.code === 'Space' || e.code === 'NumpadEnter') {
                  e.stopPropagation();
                }
              }}
              onClick={toggleSidebar}
            >
              <svg className="collapse-chevron" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <path
                  d="M10 4L6 8l4 4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>
          <nav aria-label={t('nav.label')}>
            {CATEGORIES.map((category) => (
              <section key={category}>
                <h2>{t(`category.${category}`)}</h2>
                {MODULES.filter((m) => m.category === category).map((m) => {
                  const title = t(moduleKey(m.id, 'title'));
                  return (
                    <a
                      key={m.id}
                      href={`#/${m.id}`}
                      aria-current={m.id === active.id ? 'page' : undefined}
                      title={title}
                    >
                      <span className="nav-icon" aria-hidden="true">{m.icon}</span>
                      <span className="nav-label">{title}</span>
                    </a>
                  );
                })}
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
            <button
              type="button"
              className="agents-toggle"
              aria-pressed={agentSettings.enabled}
              aria-label={agentsToggleLabel}
              title={agentsToggleLabel}
              onClick={toggleAgentsEnabled}
            >
              <svg
                className="agents-toggle-icon"
                viewBox="0 0 16 16"
                width="18"
                height="18"
                shapeRendering="crispEdges"
                aria-hidden="true"
              >
                <rect x="4" y="3" width="8" height="2" fill="currentColor" />
                <rect x="2" y="5" width="12" height="2" fill="currentColor" />
                <rect x="2" y="7" width="2" height="2" fill="currentColor" />
                <rect x="6" y="7" width="4" height="2" fill="currentColor" />
                <rect x="12" y="7" width="2" height="2" fill="currentColor" />
                <rect x="2" y="9" width="12" height="3" fill="currentColor" />
                <rect x="4" y="12" width="2" height="2" fill="currentColor" />
                <rect x="10" y="12" width="2" height="2" fill="currentColor" />
              </svg>
            </button>
          </div>
        </aside>
        <main className="content">
          {Screen ? (
            <Suspense>
              <Screen key={active.id} t={t} lang={lang} />
            </Suspense>
          ) : (
            <Placeholder key={active.id} manifest={active} t={t} />
          )}
        </main>
        <CollapseLayer lang={lang} moduleId={active.id} />
      </div>
      {showAgentLayer && (
        <Suspense>
          <AgentLayer activeModuleId={active.id} lang={lang} />
        </Suspense>
      )}
    </>
  );
}
