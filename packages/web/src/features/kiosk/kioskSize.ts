import type { KioskSize } from '@plastic-barrel/core';
import { useEffect } from 'react';

/**
 * Draws the page at a kiosk size while the calling screen is shown (kiosk design, section 11): the
 * root font size scales every rem token, and `data-kiosk` turns on the `kiosk:` styles, also in what
 * opens outside the screen's own element, such as lists and dialogs. Both go when the screen goes.
 */
export function useKioskSize(size: KioskSize): void {
  useEffect(() => {
    const root = document.documentElement;
    const before = root.style.fontSize;
    root.style.fontSize = `${size}%`;
    root.dataset.kiosk = '';
    return () => {
      root.style.fontSize = before;
      delete root.dataset.kiosk;
    };
  }, [size]);
}
