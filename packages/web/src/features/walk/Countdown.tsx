import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useClock } from '../../app/clock.ts';
import { useAnimations } from '../../app/motion.ts';

interface CountdownProps {
  startedAt: number;
  durationMs: number;
}

/** A bar that fills by itself over the rest of the countdown. */
function SmoothBar({ startedAt, durationMs }: CountdownProps) {
  const clock = useClock();
  const bar = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const element = bar.current;
    if (element === null) return;
    const elapsed = clock.now().getTime() - startedAt;
    element.style.transition = 'none';
    element.style.width = `${(elapsed / durationMs) * 100}%`;
    // The browser takes the width above first, or it would not run the transition below.
    void element.offsetWidth;
    element.style.transition = `width ${durationMs - elapsed}ms linear`;
    element.style.width = '100%';
  }, [clock, startedAt, durationMs]);
  return <div ref={bar} className="h-full bg-brass" />;
}

/** A bar that moves once a second, for people who asked for less motion (spec 12.20). */
function SteppedBar({ startedAt, durationMs }: CountdownProps) {
  const clock = useClock();
  const [now, setNow] = useState(() => clock.now().getTime());
  useEffect(() => {
    const timer = setInterval(() => setNow(clock.now().getTime()), 1000);
    return () => clearInterval(timer);
  }, [clock]);
  const done = Math.min(1, Math.max(0, (now - startedAt) / durationMs));
  return <div className="h-full bg-brass" style={{ width: `${done * 100}%` }} />;
}

/** The thin bar at the top of the walk-through that shows the slideshow's countdown (spec 5). */
export function Countdown(props: CountdownProps) {
  const animations = useAnimations();
  return (
    <div data-countdown="" aria-hidden="true" className="absolute inset-x-0 top-0 z-10 h-0.5">
      {animations ? <SmoothBar {...props} /> : <SteppedBar key={props.startedAt} {...props} />}
    </div>
  );
}
