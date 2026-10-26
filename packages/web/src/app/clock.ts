import { type Clock, systemClock } from '@plastic-barrel/core';
import { createContext, useContext, useEffect, useState } from 'react';

/** Where the app reads the time; tests hand in a `FakeClock`. */
export const ClockContext = createContext<Clock>(systemClock);

/** The clock itself, for reading the time at the moment something happens, such as a submit. */
export function useClock(): Clock {
  return useContext(ClockContext);
}

/** The current time, re-read every `everyMs`, so "in 9 min" and end times move on by themselves. */
export function useNow(everyMs = 15_000): Date {
  const clock = useContext(ClockContext);
  const [now, setNow] = useState(() => clock.now());
  useEffect(() => {
    setNow(clock.now());
    const timer = setInterval(() => setNow(clock.now()), everyMs);
    return () => clearInterval(timer);
  }, [clock, everyMs]);
  return now;
}
