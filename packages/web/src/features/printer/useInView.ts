import { type RefObject, useEffect, useState } from 'react';

/**
 * Whether the element is inside the browser's viewport. An environment without
 * `IntersectionObserver` counts it as in view, and so does a missing element (a `ref` of null).
 * Until the observer first reports, an element counts as out of view.
 */
export function useInView(ref: RefObject<Element | null> | null): boolean {
  const [inView, setInView] = useState(ref === null || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const element = ref?.current ?? null;
    if (element === null || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      const last = entries.at(-1);
      if (last !== undefined) setInView(last.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return inView;
}
