import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { applyLang, applyTheme, initialLang, initialTheme } from './prefs.ts';
import './styles.css';

// Apply the saved (or default) language and theme before React's first render.
const lang = initialLang();
const theme = initialTheme();
applyLang(lang);
applyTheme(theme);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App initialLang={lang} initialTheme={theme} />
  </StrictMode>,
);
