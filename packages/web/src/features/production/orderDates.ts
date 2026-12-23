import { nearestDate } from '@plastic-barrel/core';
import type { Order } from './queries.ts';

/** One date of the order form: how many by which day; both start empty. */
export interface DateRow {
  key: string;
  quantity: number | null;
  /** `2026-12-28`, or an empty text. */
  day: string;
}

/** What the order form holds of its quantity and dates. */
export interface DatesDraft {
  /** The typed total; null while the field is empty. */
  total: number | null;
  /** The one deadline, while the order is not split by dates. */
  deadline: string;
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

/** What keeps a row from being saved; of two rows with one day the later one is named. */
export function rowProblem(
  { rows }: DatesDraft,
  key: string,
): 'quantity' | 'date' | 'repeat' | null {
  const index = rows.findIndex((row) => row.key === key);
  const row = rows[index];
  if (row === undefined) return null;
  if (row.quantity === null) return 'quantity';
  if (row.day === '') return 'date';
  return rows.slice(0, index).some((other) => other.day === row.day) ? 'repeat' : null;
}

/** What the form sends, or null while something keeps it from being saved. */
export function datesBody(draft: DatesDraft): {
  quantity: number;
  deadline: string | null;
  earlier: { day: string; quantity: number }[];
} | null {
  const { total, deadline, rows } = draft;
  const state = datesState(draft);
  const quantity = state.kind === 'sum' ? state.total : total;
  if (quantity === null || quantity === 0 || state.kind === 'over') return null;
  if (rows.length === 0)
    return { quantity, deadline: deadline === '' ? null : deadline, earlier: [] };
  if (rows.some((row) => rowProblem(draft, row.key) !== null)) return null;
  const dates = rows
    .map((row) => ({ day: row.day, quantity: row.quantity ?? 0 }))
    .sort((a, b) => a.day.localeCompare(b.day));
  // What is missing is due by no date, so every row comes before it.
  const last = state.kind === 'missing' ? undefined : dates.pop();
  return { quantity, deadline: last?.day ?? null, earlier: dates };
}

/** An order as the form opens it; `dayOf` is the day a moment falls on for the person. */
export function draftOf(
  order: Pick<Order, 'target' | 'deadline' | 'earlier'>,
  dayOf: (at: string) => string,
): DatesDraft {
  const total = order.target.kind === 'product' ? order.target.kits : order.target.count;
  const deadline = order.deadline === null ? '' : dayOf(order.deadline);
  if (order.earlier.length === 0) return { total, deadline, rows: [] };
  const rows = order.earlier.map((date, index) => ({
    key: `date-${index}`,
    quantity: date.quantity,
    day: dayOf(date.deadline),
  }));
  const rest = total - order.earlier.reduce((sum, date) => sum + date.quantity, 0);
  if (deadline !== '') rows.push({ key: `date-${rows.length}`, quantity: rest, day: deadline });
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
