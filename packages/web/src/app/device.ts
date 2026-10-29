import { useSyncExternalStore } from 'react';

/** A wide screen (a computer or a tablet) or a narrow one (a phone). */
export type Device = 'computer' | 'phone';

/** The `desk` breakpoint of the tokens: from it on the app has the sidebar layout. */
const COMPUTER = '(min-width: 47.5625rem)';

function query(): MediaQueryList | null {
  return typeof window.matchMedia === 'function' ? window.matchMedia(COMPUTER) : null;
}

function subscribe(onChange: () => void): () => void {
  const list = query();
  list?.addEventListener('change', onChange);
  return () => list?.removeEventListener('change', onChange);
}

/**
 * Which kind of screen the app is on, split at the same width as the layout, so settings kept per
 * device follow what the person sees. Without media queries (a test page) it is a computer.
 */
export function useDevice(): Device {
  return useSyncExternalStore(subscribe, () => ((query()?.matches ?? true) ? 'computer' : 'phone'));
}
