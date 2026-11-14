import { useEffect, useRef } from 'react';

/**
 * Calls `onIdle` after `minutes` without a touch, a click or a key; 0 never calls it. Each touch
 * starts the count again. `active` false holds the count, as while the screen saver is up.
 */
export function useIdle(minutes: number, onIdle: () => void, active = true): void {
  const callback = useRef(onIdle);
  callback.current = onIdle;
  useEffect(() => {
    if (minutes <= 0 || !active) return;
    let timer = setTimeout(() => callback.current(), minutes * 60_000);
    const restart = () => {
      clearTimeout(timer);
      timer = setTimeout(() => callback.current(), minutes * 60_000);
    };
    const events = ['pointerdown', 'keydown'] as const;
    for (const name of events) window.addEventListener(name, restart, { capture: true });
    return () => {
      clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, restart, { capture: true });
    };
  }, [minutes, active]);
}
