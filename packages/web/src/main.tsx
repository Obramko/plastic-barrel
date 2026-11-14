import '@fontsource/geist/400.css';
import '@fontsource/geist/500.css';
import '@fontsource/geist/600.css';
import '@fontsource/geist-mono/400.css';
import '@fontsource/geist-mono/500.css';
import './styles/app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App.tsx';
import { activateLocale, initialLocale, loadLocale } from './i18n/i18n.ts';

// Before sign-in the screen speaks the farm language unless this browser remembers a choice. Only
// that language's messages load, and nothing renders before they are here.
const locale = await initialLocale();
await loadLocale(locale);
activateLocale(locale);

// The app shell works without a network once installed (spec 7.6). Browsers offer service workers
// only over HTTPS or on localhost; elsewhere the app simply runs without one.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then(() => navigator.serviceWorker.ready)
      // What loaded before the worker took control, such as the farm page on a first visit.
      .then((registration) => {
        registration.active?.postMessage({ type: 'keep', paths: loadedAssets() });
      })
      .catch(() => {});
  });
}

/** The distinct paths of the app's own hashed assets this page has loaded. */
function loadedAssets(): string[] {
  const paths = performance
    .getEntriesByType('resource')
    .map((entry) => new URL(entry.name))
    .filter((url) => url.origin === location.origin && url.pathname.startsWith('/assets/'))
    .map((url) => url.pathname);
  return [...new Set(paths)];
}

const root = document.getElementById('root');
if (root === null) throw new Error('index.html has no #root element');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
