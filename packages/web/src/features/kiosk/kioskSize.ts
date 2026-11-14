import type { KioskSize } from '@plastic-barrel/core';
import { useEffect } from 'react';

/**
 * Draws the page at a kiosk size while the calling screen is shown (kiosk design, section 11): the
 * root font size scales every rem token. The size before goes back when the screen goes.
 */
export function useKioskSize(size: KioskSize): void {
  useEffect(() => {
    const root = document.documentElement;
    const before = root.style.fontSize;
    root.style.fontSize = `${size}%`;
    return () => {
      root.style.fontSize = before;
    };
  }, [size]);
}
