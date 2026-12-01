import { useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';

/** How long a page waits for the browser to be idle before it loads the code anyway. */
const IDLE_TIMEOUT_MS = 5_000;
/** Where the browser cannot say when it is idle: a moment after the screen has drawn. */
const FALLBACK_DELAY_MS = 1_000;

/**
 * Loads the code of a page this screen most often leads to while the browser has nothing else to
 * do, so a tap that opens the page does not wait for it. On a phone the router's preload on touch
 * starts only a moment before the tap's click and saves nothing. A failed load keeps quiet: the
 * tap loads the code again and shows the error if it still fails.
 */
export function usePreloadPage(path: string): void {
  const router = useRouter();
  useEffect(() => {
    const route = (
      router.routesByPath as Record<string, Parameters<typeof router.loadRouteChunk>[0]>
    )[path];
    if (route === undefined) return;
    const load = () => {
      void Promise.resolve(router.loadRouteChunk(route)).catch(() => {});
    };
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(load, { timeout: IDLE_TIMEOUT_MS });
      return () => cancelIdleCallback(id);
    }
    const id = setTimeout(load, FALLBACK_DELAY_MS);
    return () => clearTimeout(id);
  }, [router, path]);
}
