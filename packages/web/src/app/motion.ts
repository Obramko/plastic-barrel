import { useQuery } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { useApi } from './api.ts';
import { printersQuery } from './printers.ts';
import { settingsQuery } from './settings.ts';

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** The reduced-motion query, or null where the browser has no media queries (tests, old engines). */
function reducedMotionQuery(): MediaQueryList | null {
  return typeof window.matchMedia === 'function' ? window.matchMedia(REDUCED_MOTION) : null;
}

function subscribeReducedMotion(onChange: () => void): () => void {
  const query = reducedMotionQuery();
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
}

/** Whether the system asks for less motion (`prefers-reduced-motion: reduce`). */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    () => reducedMotionQuery()?.matches ?? false,
    () => false,
  );
}

/**
 * Whether the app animates (kiosk spec section 11): the Animations setting is on, and the system
 * does not ask for less motion. Until the settings have loaded, and on the sign-in page where they
 * never load, the default (on) applies. While it is off the hook sets `motion-off` on `<html>`,
 * which the stylesheet reads to stop the other animations the app owns.
 */
export function useAnimations(): boolean {
  // Reads the settings the signed-in app loads for itself and never fetches them, so the sign-in
  // page makes no request that the server would refuse.
  const settings = useQuery({ ...settingsQuery(useApi()), enabled: false }).data;
  const reduced = useReducedMotion();
  const on = settings?.effective.animations !== 'off' && !reduced;
  useEffect(() => {
    document.documentElement.classList.toggle('motion-off', !on);
  }, [on]);
  return on;
}

/** Whether a printer in the farm is printing now, read from the printers the farm page shows. */
export function useFarmPrinting(enabled = true): boolean {
  const printers = useQuery({ ...printersQuery(useApi()), enabled });
  return printers.data?.some((printer) => printer.state === 'printing') ?? false;
}
