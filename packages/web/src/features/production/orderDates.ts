import { nearestDate } from '@plastic-barrel/core';
import type { Order } from './queries.ts';

/** The day of a saved date with its moment, which goes back as it came while the day stays. */
interface SavedDay {
  day: string;
  at: string;
}

/** One date of the order form: how many by which day; both start empty. */
export interface DateRow {
  key: string;
  quantity: number | null;
  /** `2026-12-28`, or an empty text. */
  day: string;
  /** What the order had here when the form opened. */
  saved?: SavedDay | undefined;
}

/** What the order form holds of its quantity and dates. */
export interface DatesDraft {
  /** The typed total; null while the field is empty. */
  total: number | null;
  /** The one deadline, while the order is not split by dates. */
  deadline: string;
  /** The one deadline the order had when the form opened. */
  saved?: SavedDay | undefined;
  /** The dates of a split order; none for an order with one date. */
  rows: DateRow[];
}

/** How the dates add up to the total; without a typed total they are the total. */
export type DatesState =
  | { kind: 'fits' }
  | { kind: 'missing' | 'over'; count: number }
  | { kind: 'sum'; total: number };

export function datesState({ total, rows }: DatesDraft): DatesState {
  const sum = rows.reduce((all, row) => all + (row.quantity ?? 0), 0);
  if (total === null) return { kind: 'sum', total: sum };
  if (rows.length === 0 || sum === total) return { kind: 'fits' };
  return sum < total
    ? { kind: 'missing', count: total - sum }
    : { kind: 'over', count: sum - total };
}

/** Whether a row still holds the moment it was saved with. */
const untouched = (row: DateRow) => row.saved?.day === row.day;

/**
 * What keeps a row from being saved; of two rows with one day the later one is named. Two saved
 * moments of one day may stay as they are.
 */
export function rowProblem(
  { rows }: DatesDraft,
  key: string,
): 'quantity' | 'date' | 'repeat' | null {
  const index = rows.findIndex((row) => row.key === key);
  const row = rows[index];
  if (row === undefined) return null;
  if (row.quantity === null) return 'quantity';
  if (row.day === '') return 'date';
  return rows
    .slice(0, index)
    .some((other) => other.day === row.day && !(untouched(row) && untouched(other)))
    ? 'repeat'
    : null;
}

/**
 * What the form sends, or null while something keeps it from being saved. `endOf` is the moment a
 * day a person chose ends; a day nobody changed keeps the moment the order had.
 */
export function datesBody(
  draft: DatesDraft,
  endOf: (day: string) => string,
): {
  quantity: number;
  deadline: string | null;
  earlier: { deadline: string; quantity: number }[];
} | null {
  const { total, deadline, saved, rows } = draft;
  const momentOf = (day: string, was: SavedDay | undefined) =>
    was?.day === day ? was.at : endOf(day);
  const state = datesState(draft);
  const quantity = state.kind === 'sum' ? state.total : total;
  if (quantity === null || quantity === 0 || state.kind === 'over') return null;
  if (rows.length === 0)
    return {
      quantity,
      deadline: deadline === '' ? null : momentOf(deadline, saved),
      earlier: [],
    };
  if (rows.some((row) => rowProblem(draft, row.key) !== null)) return null;
  const dates = rows
    .map((row) => ({ deadline: momentOf(row.day, row.saved), quantity: row.quantity ?? 0 }))
    .sort((a, b) => a.deadline.localeCompare(b.deadline));
  // What is missing is due by no date, so every row comes before it.
  const last = state.kind === 'missing' ? undefined : dates.pop();
  return { quantity, deadline: last?.deadline ?? null, earlier: dates };
}

/** An order as the form opens it; `dayOf` is the day a moment falls on for the person. */
export function draftOf(
  order: Pick<Order, 'target' | 'deadline' | 'earlier'>,
  dayOf: (at: string) => string,
): DatesDraft {
  const total = order.target.kind === 'product' ? order.target.kits : order.target.count;
  const savedOf = (at: string): SavedDay => ({ day: dayOf(at), at });
  const saved = order.deadline === null ? undefined : savedOf(order.deadline);
  if (order.earlier.length === 0) return { total, deadline: saved?.day ?? '', saved, rows: [] };
  const rows: DateRow[] = order.earlier.map((date, index) => {
    const own = savedOf(date.deadline);
    return { key: `date-${index}`, quantity: date.quantity, day: own.day, saved: own };
  });
  const rest = total - order.earlier.reduce((sum, date) => sum + date.quantity, 0);
  if (saved !== undefined) {
    rows.push({ key: `date-${rows.length}`, quantity: rest, day: saved.day, saved });
  }
  return { total, deadline: '', rows };
}

/** The date an order is worked towards: its first that is not covered, or the last once all are. */
export function nearestDeadline(order: Pick<Order, 'deadline' | 'dates'>): string | null {
  const nearest = nearestDate(order.dates);
  return nearest === null ? order.deadline : nearest.deadline;
}

/** The dates of an order after the nearest one. */
export function laterDates(order: Pick<Order, 'dates'>): Order['dates'] {
  const nearest = nearestDate(order.dates);
  return nearest === null ? [] : order.dates.slice(order.dates.indexOf(nearest) + 1);
}
