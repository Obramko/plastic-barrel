import type { FarmAction } from './farm-action.ts';
import type { VisitPlan, VisitPrinter } from './visit.ts';

/** The states of a channel's one message about a visit (notifications design 5.1, plan R11). */
export type VisitMessageState =
  | 'planned'
  | 'time_to_go'
  | 'on_the_way'
  | 'postponed'
  | 'done'
  | 'nobody_going';

export interface CallOptions {
  /** `visitCallGatherMin` in seconds: how long no other printer may become ready after the group. */
  gatherS: number;
  /** The minimum interval between visits, in seconds. */
  intervalS: number;
  /** How many printers may wait without calling anyone; `Infinity` while clearing is on hold. */
  idleAllowance: number;
  lastVisitAt: Date | null;
}

const byReady = (a: VisitPrinter, b: VisitPrinter) => a.readyAt.getTime() - b.readyAt.getTime();

/**
 * When the next visit calls people (notifications design 5.2): once a first group of its printers
 * is ready, more of them than the idle allowance, and no other printer of it becomes ready within
 * `gatherS`. Never before the minimum interval after the last visit, and never after the visit's
 * should-go time. Null while nothing calls: no visit, or one the idle allowance keeps quiet.
 */
export function callAt(plan: VisitPlan, options: CallOptions): Date | null {
  const visit = plan.next;
  if (visit === null || visit.shouldGoAt === null) return null;
  const printers = [...visit.printers].sort(byReady);
  let group: Date | null = null;
  for (let i = 0; i < printers.length; i++) {
    const readyAt = (printers[i] as VisitPrinter).readyAt;
    const following = printers[i + 1]?.readyAt ?? null;
    const gathered =
      following === null || following.getTime() > readyAt.getTime() + options.gatherS * 1000;
    if (i + 1 > options.idleAllowance && gathered) {
      group = readyAt;
      break;
    }
  }
  if (group === null) return visit.shouldGoAt;
  const earliest =
    options.lastVisitAt === null
      ? group
      : new Date(
          Math.max(group.getTime(), options.lastVisitAt.getTime() + options.intervalS * 1000),
        );
  return new Date(Math.min(earliest.getTime(), visit.shouldGoAt.getTime()));
}

/**
 * The printers of the plan, outside the call, that become ready within `nearS` after it, and when
 * the last of them is ready (notifications design 5.3); null when none does.
 */
export function nextNear(
  plan: VisitPlan,
  calledAt: Date,
  nearS: number,
  calledPrinterIds: readonly string[],
): { at: Date; printerIds: string[] } | null {
  const until = calledAt.getTime() + nearS * 1000;
  const near = [...(plan.next?.printers ?? []), ...(plan.after?.printers ?? [])]
    .filter(
      (entry) =>
        !calledPrinterIds.includes(entry.printer.id) &&
        entry.readyAt.getTime() > calledAt.getTime() &&
        entry.readyAt.getTime() <= until,
    )
    .sort(byReady);
  const last = near.at(-1);
  if (last === undefined) return null;
  return { at: last.readyAt, printerIds: [...new Set(near.map((entry) => entry.printer.id))] };
}

/**
 * Whether "I'll go on the next one" is still offered (notifications design 5.3): not once the
 * oldest ready plate has waited longer than the minimum interval between visits, so a visit cannot
 * be put off without end. With no interval, never.
 */
export function mayPostpone(oldestReadyAt: Date, now: Date, intervalS: number): boolean {
  return now.getTime() - oldestReadyAt.getTime() <= intervalS * 1000 && intervalS > 0;
}

/**
 * Who is called first (notifications design 5.4, plan R11): the person on site who acted last at
 * the location today, else everyone on site. `actionsToday` are the location's actions since the
 * start of its day, in any order.
 */
export function firstWave(
  onSite: readonly string[],
  actionsToday: readonly FarmAction[],
): string[] {
  const latest = [...actionsToday]
    .filter((action) => action.userId !== null && onSite.includes(action.userId))
    .sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  return latest?.userId == null ? [...onSite] : [latest.userId];
}

/** The state of a visit's message from what happened to the visit (notifications design 5.1). */
export function visitMessageState(input: {
  calledAt: Date | null;
  answer: { kind: 'going' | 'postponed' } | null;
  doneAt: Date | null;
  /** Everyone on site declined it (plan R11). */
  nobodyGoing: boolean;
}): VisitMessageState {
  if (input.doneAt !== null) return 'done';
  if (input.calledAt === null) return 'planned';
  if (input.answer?.kind === 'postponed') return 'postponed';
  if (input.answer?.kind === 'going') return 'on_the_way';
  return input.nobodyGoing ? 'nobody_going' : 'time_to_go';
}
