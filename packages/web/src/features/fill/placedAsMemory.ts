import type { PlacedAs } from '@plastic-barrel/fill';

const KEY = 'pb.fillPlacedAs';

/** What a person chose the parts of a project to be last in this browser; copies at first. */
export function storedPlacedAs(): PlacedAs {
  try {
    return localStorage.getItem(KEY) === 'instances' ? 'instances' : 'copies';
  } catch {
    return 'copies';
  }
}

export function storePlacedAs(as: PlacedAs): void {
  try {
    localStorage.setItem(KEY, as);
  } catch {
    // The choice then lasts until the page closes.
  }
}
