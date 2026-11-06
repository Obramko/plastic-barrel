import { useCallback, useEffect, useRef, useState } from 'react';
import { useClock } from '../../app/clock.ts';
import { useTabShown } from '../printer/Cameras.tsx';

export interface SlideshowOptions {
  playing: boolean;
  intervalS: number;
  /** Called when a countdown ends. */
  onNext: () => void;
}

export interface Slideshow {
  /** When the running countdown would have begun, counted back over a pause; null while none runs. */
  startedAt: number | null;
  durationMs: number;
  /** Starts the countdown again from full. */
  restart: () => void;
}

/**
 * The countdown of the walk-through's slideshow: at each end `onNext` runs and a new one starts, with
 * the interval as it is then. A hidden tab pauses it and keeps what was left.
 */
export function useSlideshow({ playing, intervalS, onNext }: SlideshowOptions): Slideshow {
  const clock = useClock();
  const shown = useTabShown();
  const [countdown, setCountdown] = useState(0);
  const [running, setRunning] = useState<{ startedAt: number; durationMs: number } | null>(null);
  const latest = useRef({ intervalS, onNext });
  latest.current = { intervalS, onNext };
  /** What was left when the tab was hidden. */
  const rest = useRef<number | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `countdown` starts the next one.
  useEffect(() => {
    if (!playing) rest.current = null;
    if (!playing || !shown) {
      setRunning(null);
      return;
    }
    const durationMs = latest.current.intervalS * 1000;
    const left = Math.min(rest.current ?? durationMs, durationMs);
    rest.current = null;
    const startedAt = clock.now().getTime() - (durationMs - left);
    setRunning({ startedAt, durationMs });
    const timer = setTimeout(() => {
      latest.current.onNext();
      setCountdown((count) => count + 1);
    }, left);
    return () => {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') {
        rest.current = Math.max(0, startedAt + durationMs - clock.now().getTime());
      }
    };
  }, [playing, shown, countdown, clock]);

  const restart = useCallback(() => setCountdown((count) => count + 1), []);
  return {
    startedAt: running?.startedAt ?? null,
    durationMs: running?.durationMs ?? intervalS * 1000,
    restart,
  };
}
