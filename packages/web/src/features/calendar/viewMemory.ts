import type { CalendarView } from './search.ts';

// Apart from `search.ts`, which the router loads with the app: the page alone needs these.
const VIEW_KEY = 'pb.calendar.view';

/** The view this device chose last; storage may be off, so a failure means none. */
export function storedView(): CalendarView | undefined {
  try {
    const value = localStorage.getItem(VIEW_KEY);
    return value === 'month' || value === 'week' || value === 'people' ? value : undefined;
  } catch {
    return undefined;
  }
}

export function storeView(view: CalendarView): void {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // The choice then lasts until the page closes.
  }
}
