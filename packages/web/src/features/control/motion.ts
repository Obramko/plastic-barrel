import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { controlKey } from './queries.ts';

export type Axis = 'X' | 'Y' | 'Z';

/** What a person set in motion: an axis one way, homing, or the motors going off. */
export type MotionKey = 'home' | 'motors_off' | `${Axis}${'+' | '-'}`;

/** How long a person's own motion may last before the page says what else may hold the printer. */
const SLOW_MS = 15_000;

export interface Motion {
  /** The person's own motion under way, until it ends and the printer's new state is read. */
  moving: MotionKey | null;
  /** Whether it has lasted so long that Klipper may be busy with something else. */
  slow: boolean;
  /** Runs one motion; false when it failed, or when another one is under way and it was not sent. */
  run: (key: MotionKey, send: () => Promise<boolean>) => Promise<boolean>;
}

/**
 * The one motion a person has under way on a printer, shared by everything on the page that moves it.
 * A request for a heater may answer in the middle of a move, so this keeps its own state beside the
 * request's.
 */
export function useMotion(printerId: string): Motion {
  const queryClient = useQueryClient();
  const current = useRef<MotionKey | null>(null);
  const [moving, setMoving] = useState<MotionKey | null>(null);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (moving === null) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [moving]);

  const run = useCallback(
    async (key: MotionKey, send: () => Promise<boolean>): Promise<boolean> => {
      if (current.current !== null) return false;
      current.current = key;
      setMoving(key);
      try {
        return await send();
      } finally {
        // The arrows come back together with the new position, and what the printer said during the
        // move is gone by then. The request has asked for it already, so this only waits.
        await queryClient.invalidateQueries(
          { queryKey: controlKey(printerId) },
          { cancelRefetch: false },
        );
        current.current = null;
        setMoving(null);
      }
    },
    [queryClient, printerId],
  );

  return { moving, slow, run };
}
