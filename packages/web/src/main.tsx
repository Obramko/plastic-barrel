import '@fontsource/geist/400.css';
import '@fontsource/geist/500.css';
import '@fontsource/geist/600.css';
import '@fontsource/geist-mono/400.css';
import '@fontsource/geist-mono/500.css';
import './styles/app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App.tsx';
import { markStaleOnPreloadError } from './app/build.ts';
import { activateLocale, initialLocale, loadLocale } from './i18n/i18n.ts';
import { registerServiceWorker } from './serviceWorker.ts';

// A chunk of an older build that the server no longer has says a new build is out.
markStaleOnPreloadError(window);

// Before sign-in the screen speaks the farm language unless this browser remembers a choice. Only
// that language's messages load, and nothing renders before they are here.
const locale = await initialLocale();
await loadLocale(locale);
activateLocale(locale);

// The app shell works without a network once installed (spec 7.6). Browsers offer service workers
// only over HTTPS or on localhost; elsewhere the app simply runs without one.
if (import.meta.env.PROD && 'serviceWorker' in navigator)
  registerServiceWorker(navigator.serviceWorker, window);

const root = document.getElementById('root');
if (root === null) throw new Error('index.html has no #root element');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
