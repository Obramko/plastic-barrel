import type { PrinterView } from '../../app/api.ts';

/** Why a printer is on the "Needs you" list, from the most urgent. */
export type AttentionReason = 'check' | 'error' | 'finished' | 'paused' | 'overrun' | 'cooling';

const RANK: Record<AttentionReason, number> = {
  check: 0,
  error: 1,
  finished: 2,
  paused: 3,
  overrun: 4,
  cooling: 5,
};

export interface AttentionItem {
  printer: PrinterView;
  reason: AttentionReason;
  /** Since when the server says the printer waits for a person, or null. */
  since: Date | null;
  /** How far a print has run past its estimate, for `overrun`; otherwise null. */
  overrunS: number | null;
  /** When the plate is cool enough to clear, for `cooling`; otherwise null. */
  coolingUntil: Date | null;
}

/**
 * When a finished plate that still cools is ready to clear (spec 4.1.8), or null when it is not
 * cooling. The end of cooling is the server's (`coolingUntil`); the app only compares it with now.
 */
export function coolingEnd(printer: PrinterView, now: Date): Date | null {
  if (printer.state !== 'awaiting_clear' || printer.needsCheck !== null) return null;
  if (printer.coolingUntil === null) return null;
  const until = new Date(printer.coolingUntil);
  return until.getTime() > now.getTime() ? until : null;
}

/** A print this close to its end time is still on time: clocks and estimates are rough. */
const GRACE_S = 60;

/**
 * How many seconds a running print is past its estimate, or null while it is not: the time since the
 * server's `endsAt`. A view with nothing left (`remainingS` 0) was sent after the estimate ran out,
 * so `endsAt` is only the time of that view; what the job had then run over the slicer's estimate
 * comes on top.
 */
export function overrunS(printer: PrinterView, now: Date): number | null {
  if (printer.state !== 'printing' || printer.endsAt === null) return null;
  const pastEnd = (now.getTime() - Date.parse(printer.endsAt)) / 1000;
  if (pastEnd < 0) return null;
  const { printDurationS, estimatedTotalS } = printer.snapshot.job;
  const overSlicer =
    printer.remainingS !== 0 || printDurationS === null || estimatedTotalS === null
      ? 0
      : Math.max(0, printDurationS - estimatedTotalS);
  const over = Math.round(overSlicer + pastEnd);
  return over < GRACE_S ? null : over;
}

function reasonOf(printer: PrinterView, now: Date): AttentionReason | null {
  // Out of service calls nobody; leaving it latches a check (spec 4.1), and then it is listed again.
  if (printer.mode === 'out_of_service') return null;
  // Waiting is only what the server says (`waitingSince`); the app never guesses it.
  if (printer.waitingSince !== null) {
    if (printer.needsCheck !== null) return 'check';
    if (printer.state === 'error') return 'error';
    if (printer.state === 'awaiting_clear') {
      return coolingEnd(printer, now) === null ? 'finished' : 'cooling';
    }
    if (printer.state === 'paused') return 'paused';
  }
  if (printer.state === 'error') return 'error';
  return overrunS(printer, now) === null ? null : 'overrun';
}

/**
 * The printers that need a person, most urgent first, leaving out those out of service: a check, a Klipper error, a plate to clear, a
 * pause, prints past their estimate, then plates that still cool. Within a reason whoever has waited longest comes first; a
 * print further past its estimate comes before one that is only just over.
 */
export function attentionList(printers: PrinterView[], now: Date): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const printer of printers) {
    const reason = reasonOf(printer, now);
    if (reason === null) continue;
    items.push({
      printer,
      reason,
      since: printer.waitingSince === null ? null : new Date(printer.waitingSince),
      overrunS: reason === 'overrun' ? overrunS(printer, now) : null,
      coolingUntil: reason === 'cooling' ? coolingEnd(printer, now) : null,
    });
  }
  const waited = (item: AttentionItem) => item.since?.getTime() ?? Number.POSITIVE_INFINITY;
  return items.sort(
    (a, b) =>
      RANK[a.reason] - RANK[b.reason] ||
      waited(a) - waited(b) ||
      (b.overrunS ?? 0) - (a.overrunS ?? 0) ||
      a.printer.name.localeCompare(b.printer.name),
  );
}
