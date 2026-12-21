import { addDays } from '../local-time.ts';

/** How many days before a key's date the first reminder comes (AI key expiry spec). */
export const REMIND_MONTH_DAYS = 30;
/** How many days before a key's date the second reminder replaces the first. */
export const REMIND_WEEK_DAYS = 7;

const DAY_MS = 86_400_000;

function dayMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

/** Whole days from `today` to `validUntil`, both "YYYY-MM-DD"; negative once the date has passed. */
export function daysLeft(validUntil: string, today: string): number {
  return Math.round((dayMs(validUntil) - dayMs(today)) / DAY_MS);
}

/**
 * What to do about the reminder of a key valid until `validUntil` on `today`, given the open
 * reminder about it, if any, and the local day it was raised on: raise the first one, renew it (close
 * it and raise a new one) a week before the date, or nothing. A reminder raised already within the
 * last week is never renewed, so a key past its date is told of once.
 */
export function reminderAction(
  validUntil: string,
  today: string,
  open: { raisedOn: string } | null,
): 'none' | 'raise' | 'renew' {
  if (daysLeft(validUntil, today) > REMIND_MONTH_DAYS) return 'none';
  if (open === null) return 'raise';
  const weekMark = addDays(validUntil, -REMIND_WEEK_DAYS);
  return today >= weekMark && open.raisedOn < weekMark ? 'renew' : 'none';
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The `detail` of an AI key notification: the date it is about, then a space and the uses that pick
 * the connection, joined by commas, when any do.
 */
export function keyDetail(date: string, uses: readonly string[]): string {
  return uses.length === 0 ? date : `${date} ${uses.join(',')}`;
}

/** Reads a `keyDetail`; null for anything else. */
export function parseKeyDetail(
  detail: string | null | undefined,
): { date: string; uses: string[] } | null {
  if (detail == null) return null;
  const [date = '', uses = ''] = detail.split(' ');
  if (!DATE.test(date)) return null;
  return { date, uses: uses === '' ? [] : uses.split(',') };
}
