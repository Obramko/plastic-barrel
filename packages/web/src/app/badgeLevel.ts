import { NOW_WITHIN_S, secondsUntil } from '../features/farm/time.ts';
import type { PrinterView, VisitPlan } from './api.ts';

/** From quiet to urgent; the highest one that applies is the one shown. */
export const BADGE_LEVELS = ['quiet', 'canGo', 'timeToGo', 'trouble'] as const;
export type BadgeLevel = (typeof BADGE_LEVELS)[number];

/**
 * What the tab badge says (favicon badge spec 2), from the same data as the farm overview: a printer
 * in service in the `error` state is trouble, whatever the visit schedule says; a visit whose
 * should-go time has come is time to go; one whose can-go time has come is can go. A latched check is
 * not trouble: it only counts toward the visit. Data that has not loaded counts as quiet.
 */
export function badgeLevel(
  printers: readonly PrinterView[] | undefined,
  plan: VisitPlan | undefined,
  now: Date,
): BadgeLevel {
  if (printers?.some((printer) => printer.state === 'error' && printer.mode !== 'out_of_service')) {
    return 'trouble';
  }
  const next = plan?.next;
  if (next === null || next === undefined) return 'quiet';
  // The same one-minute margin as the overview, so the tab and the page never disagree.
  if (next.shouldGoAt !== null && secondsUntil(new Date(next.shouldGoAt), now) < NOW_WITHIN_S) {
    return 'timeToGo';
  }
  return secondsUntil(new Date(next.canGoAt), now) < NOW_WITHIN_S ? 'canGo' : 'quiet';
}
