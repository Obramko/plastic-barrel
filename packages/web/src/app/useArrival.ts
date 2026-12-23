import { useLocation } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';

/** What makes an element one a link can lead to. */
export interface ArrivalProps {
  ref?: (element: HTMLElement | null) => void;
  tabIndex?: -1;
}

/**
 * Takes the person to one entry of a list that has no page of its own, such as a customer the quick
 * search found: it scrolls there and moves the focus. `id` is null while the list is not here yet.
 * Following the same link again goes there again.
 */
export function useArrival(id: string | null): (entry: string) => ArrivalProps {
  const target = useRef<HTMLElement | null>(null);
  const visit = useLocation({ select: ({ state }) => state.key });
  // biome-ignore lint/correctness/useExhaustiveDependencies: each visit goes there anew
  useEffect(() => {
    if (id === null) return;
    target.current?.scrollIntoView?.({ block: 'center' });
    target.current?.focus({ preventScroll: true });
  }, [id, visit]);
  return (entry) =>
    entry === id
      ? {
          ref: (element) => {
            target.current = element;
          },
          tabIndex: -1,
        }
      : {};
}
