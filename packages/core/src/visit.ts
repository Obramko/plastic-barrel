import type { PrinterView } from './hooks.ts';

export interface VisitOptions {
  /**
   * How long after the first ready printer a visit may wait for more to finish (spec 4.3.4). A larger
   * value means fewer trips and longer idle printers.
   */
  toleranceS: number;
}

export const DEFAULT_VISIT_TOLERANCE_S = 20 * 60;

export interface VisitPrinter {
  printer: PrinterView;
  /**
   * When the printer needs a person: since when it waits for a check, a plate or a pause (now when
   * that is unknown), else its print end.
   */
  readyAt: Date;
}

export interface Visit {
  /**
   * When to come: the last ready time in the group, so nobody leaves just before a print ends, or
   * now when everyone in the group already waits.
   */
  at: Date;
  printers: VisitPrinter[];
}

export interface VisitPlan {
  next: Visit | null;
  /** The visit after `next`, so a person can see whether coming back soon is worth it. */
  after: Visit | null;
}

/** Whether the printer waits for a person now: a check, a plate to clear or a paused print. */
export function waitsForPerson(printer: Pick<PrinterView, 'needsCheck' | 'state'>): boolean {
  return (
    printer.needsCheck !== null || printer.state === 'awaiting_clear' || printer.state === 'paused'
  );
}

/**
 * Groups printers into visits (spec 2.1.8). A visit covers the first printer to need a person and
 * every printer that becomes ready within `toleranceS` after it, and is due when the last of them is
 * ready. The window is measured from the first printer, from when it began to wait rather than from
 * `now`, so the window does not slide while it waits and no printer waits longer than the tolerance. Printing printers without an estimate are left out. From M3 the scheduler's rounds
 * (spec 4.3.4) build on the same grouping.
 */
export function nextVisits(views: PrinterView[], now: Date, options: VisitOptions): VisitPlan {
  const ready: VisitPrinter[] = [];
  for (const printer of views) {
    if (waitsForPerson(printer)) {
      ready.push({ printer, readyAt: printer.waitingSince ?? now });
    } else if (printer.state === 'printing' && printer.remainingS !== null) {
      ready.push({ printer, readyAt: new Date(now.getTime() + printer.remainingS * 1000) });
    }
  }
  ready.sort((a, b) => a.readyAt.getTime() - b.readyAt.getTime());

  const visits: Visit[] = [];
  let index = 0;
  while (index < ready.length && visits.length < 2) {
    const first = ready[index] as VisitPrinter;
    const windowEnd = first.readyAt.getTime() + options.toleranceS * 1000;
    const printers: VisitPrinter[] = [];
    while (index < ready.length && (ready[index] as VisitPrinter).readyAt.getTime() <= windowEnd) {
      printers.push(ready[index] as VisitPrinter);
      index += 1;
    }
    const last = (printers.at(-1) as VisitPrinter).readyAt;
    visits.push({ at: last.getTime() < now.getTime() ? now : last, printers });
  }
  return { next: visits[0] ?? null, after: visits[1] ?? null };
}
