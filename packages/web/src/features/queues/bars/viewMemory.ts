import type { Preset } from './scale.ts';

/** The Queues page shows the list or the bars at a preset (time bars, owner 24 November). */
export type QueuesShow = 'list' | Preset;

const KEY = 'pb.queues.show';

/** What this device showed last; storage may be off, so a failure means the list. */
export function storedShow(): QueuesShow {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'day' || value === 'week' || value === 'month' ? value : 'list';
  } catch {
    return 'list';
  }
}

export function storeShow(show: QueuesShow): void {
  try {
    localStorage.setItem(KEY, show);
  } catch {
    // The choice then lasts until the page closes.
  }
}
