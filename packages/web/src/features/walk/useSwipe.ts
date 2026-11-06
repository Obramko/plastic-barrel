import { useEffect, useRef } from 'react';
import { useClock } from '../../app/clock.ts';

/** How far sideways a finger moves for a swipe, in pixels. */
const MIN_DISTANCE = 60;

/** How long a swipe may take, in milliseconds. */
const MAX_DURATION_MS = 800;

export interface SwipeHandlers {
  onNext: () => void;
  onPrevious: () => void;
}

/**
 * A swipe on the element by finger or pen: to the left is next, to the right previous. A move counts
 * when it goes far enough, quickly, and more than twice as far sideways as up or down, so scrolling
 * the page stays scrolling. The element comes as a value: it appears later than the hook, once the
 * printers have loaded.
 */
export function useSwipe(element: HTMLElement | null, handlers: SwipeHandlers) {
  const clock = useClock();
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(() => {
    if (element === null) return;
    let start: { id: number; x: number; y: number; at: number } | null = null;

    const onDown = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return;
      start = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        at: clock.now().getTime(),
      };
    };
    const onUp = (event: PointerEvent) => {
      if (start === null || event.pointerId !== start.id) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      const quick = clock.now().getTime() - start.at <= MAX_DURATION_MS;
      start = null;
      if (!quick || Math.abs(dx) < MIN_DISTANCE || Math.abs(dx) <= 2 * Math.abs(dy)) return;
      if (dx < 0) latest.current.onNext();
      else latest.current.onPrevious();
    };
    const onCancel = () => {
      start = null;
    };

    element.addEventListener('pointerdown', onDown);
    element.addEventListener('pointerup', onUp);
    element.addEventListener('pointercancel', onCancel);
    return () => {
      element.removeEventListener('pointerdown', onDown);
      element.removeEventListener('pointerup', onUp);
      element.removeEventListener('pointercancel', onCancel);
    };
  }, [element, clock]);
}
