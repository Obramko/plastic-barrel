/** The views of the calendar page (presence calendar spec 2.4). */
export type CalendarView = 'month' | 'week' | 'people';

/** What a link to the calendar keeps: the view, the location and the period. */
export interface CalendarSearch {
  view?: CalendarView;
  /** A location's id, or `all`. */
  location?: string;
  /** A local date in the period shown: the month or the week it falls in. */
  from?: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Keeps the parts of the address the calendar understands. */
export function calendarSearch(search: Record<string, unknown>): CalendarSearch {
  return {
    ...(search.view === 'month' || search.view === 'week' || search.view === 'people'
      ? { view: search.view }
      : {}),
    ...(typeof search.location === 'string' && search.location !== ''
      ? { location: search.location }
      : {}),
    ...(typeof search.from === 'string' && DATE.test(search.from) ? { from: search.from } : {}),
  };
}
