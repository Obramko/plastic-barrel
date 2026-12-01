import { useRouter } from '@tanstack/react-router';
import { type MouseEvent, useState } from 'react';

/**
 * Opens an in-app link one frame after the press, for links to pages that take long to render.
 *
 * The router renders the new page inside the click handler, so the browser cannot paint anything
 * until the whole page is built: on a slow phone the tap shows no response for a third of a
 * second. With this the click only marks the link as `opening`, the browser paints that mark,
 * and the page renders in the next task. Give the returned `onClick` to the `Link`; a click with
 * a modifier key, another button or a target other than this tab stays the browser's.
 */
export function useNavigateAfterPaint(): {
  opening: boolean;
  onClick: (event: MouseEvent<HTMLAnchorElement>) => void;
} {
  const router = useRouter();
  const [opening, setOpening] = useState(false);
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    const link = event.currentTarget;
    const target = link.getAttribute('target');
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.altKey ||
      event.ctrlKey ||
      event.shiftKey ||
      (target !== null && target !== '_self')
    ) {
      return;
    }
    // Stops the Link's own handler too: it would render the page before this frame paints.
    event.preventDefault();
    if (opening) return;
    setOpening(true);
    const url = new URL(link.href);
    const href = url.pathname + url.search + url.hash;
    // A frame callback runs before the paint; the timeout after it runs once the frame is out.
    requestAnimationFrame(() => {
      setTimeout(() => {
        void router.navigate({ href });
      }, 0);
    });
  };
  return { opening, onClick };
}
