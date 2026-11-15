/** What registering needs from the page; the browser's window in the app. */
export interface WorkerPage {
  document: { readyState: DocumentReadyState };
  addEventListener(type: 'load', listener: () => void, options?: { once: boolean }): void;
  performance: { getEntriesByType(type: 'resource'): { name: string }[] };
  location: { origin: string };
}

/**
 * Registers the app's service worker once the page has loaded (spec 7.6), and tells it what the page
 * loaded before it took control, such as the farm page on a first visit. The app starts after its
 * first messages have loaded, so the page may have finished loading already.
 */
export function registerServiceWorker(
  container: Pick<ServiceWorkerContainer, 'register' | 'ready'>,
  page: WorkerPage,
): void {
  const register = () => {
    container
      .register('/sw.js')
      .then(() => container.ready)
      .then((registration) => {
        registration.active?.postMessage({ type: 'keep', paths: loadedAssets(page) });
      })
      .catch(() => {});
  };
  if (page.document.readyState === 'complete') register();
  else page.addEventListener('load', register, { once: true });
}

/** The distinct paths of the app's own hashed assets the page has loaded. */
function loadedAssets(page: WorkerPage): string[] {
  const paths = page.performance
    .getEntriesByType('resource')
    .map((entry) => new URL(entry.name))
    .filter((url) => url.origin === page.location.origin && url.pathname.startsWith('/assets/'))
    .map((url) => url.pathname);
  return [...new Set(paths)];
}
