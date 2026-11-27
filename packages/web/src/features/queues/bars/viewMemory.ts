import type { Preset } from './scale.ts';

// The key kept its name from when the bars shared the Queues page with the list, so a device keeps
// the scale it showed there.
const KEY = 'pb.queues.show';

/** The scale this device showed last; storage may be off, or it showed the list, so then Day. */
export function storedPreset(): Preset {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'week' || value === 'month' ? value : 'day';
  } catch {
    return 'day';
  }
}

export function storePreset(preset: Preset): void {
  try {
    localStorage.setItem(KEY, preset);
  } catch {
    // The choice then lasts until the page closes.
  }
}
