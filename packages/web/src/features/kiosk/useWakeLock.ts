import { useEffect } from 'react';

interface WakeLockSentinelLike {
  release(): Promise<void>;
}
interface WakeLockLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

/**
 * Keeps the screen on while the page is visible (kiosk design, section 11), and asks again when the
 * page becomes visible, since a hidden page loses its lock. Browsers allow it only over HTTPS; where
 * there is no Screen Wake Lock this does nothing.
 */
export function useWakeLock(enabled: boolean): void {
  useEffect(() => {
    const wakeLock = (navigator as Navigator & { wakeLock?: WakeLockLike }).wakeLock;
    if (!enabled || wakeLock === undefined) return;
    let sentinel: WakeLockSentinelLike | null = null;
    let alive = true;
    const take = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const next = await wakeLock.request('screen');
        if (alive) sentinel = next;
        else await next.release();
      } catch {
        // Refused (not HTTPS, battery saver): the screen may go dark; nothing else to do.
      }
    };
    void take();
    document.addEventListener('visibilitychange', take);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', take);
      void sentinel?.release().catch(() => {});
    };
  }, [enabled]);
}
