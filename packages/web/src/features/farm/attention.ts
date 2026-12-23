import { ATTENTION_GROUPS, type AttentionGroup, sensorsOf } from '@plastic-barrel/core';
import type { PrinterView } from '../../app/api.ts';

export type { AttentionGroup };

/**
 * Why a printer is on the "Needs you" list. `runout` is a pause without filament (see
 * `pausedWithoutFilament`), `filament_change` a pause at a change the file asks for, and `paused`
 * any other pause. `spool_question` is "Spool replaced?" after a print went on from a runout (main
 * design 4.5.16). `empty` is a printer in auto that a person said is empty (untracked filament
 * design 6.3), or one that starts nothing because of an empty head; one in manual is empty on purpose.
 */
export type AttentionReason =
  | 'check'
  | 'error'
  | 'finished'
  | 'cooling'
  | 'runout'
  | 'filament_change'
  | 'spool_question'
  | 'empty'
  | 'paused'
  | 'overrun';

/** The order of the groups, top to bottom, until a farm or a person sets their own. */
export const ATTENTION_GROUP_ORDER: readonly AttentionGroup[] = ATTENTION_GROUPS;

const GROUP_OF: Record<AttentionReason, AttentionGroup> = {
  check: 'check',
  error: 'check',
  finished: 'clear',
  cooling: 'clear',
  runout: 'load_filament',
  filament_change: 'load_filament',
  spool_question: 'load_filament',
  empty: 'load_filament',
  paused: 'paused',
  overrun: 'overrun',
};

/** The order of the reasons in the default group order; within a group, the first reason leads. */
const RANK: Record<AttentionReason, number> = {
  check: 0,
  error: 1,
  finished: 2,
  cooling: 3,
  runout: 4,
  filament_change: 5,
  spool_question: 6,
  empty: 7,
  paused: 8,
  overrun: 9,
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
  /** The heads that wait for filament, for `empty` of a printer that stands because of some. */
  emptyTools: readonly number[];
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
 * so `endsAt` is only the time of that view; what the job had then run over the whole time the
 * server counted with (from finished prints, else the slicer's) comes on top.
 */
export function overrunS(printer: PrinterView, now: Date): number | null {
  if (printer.state !== 'printing' || printer.endsAt === null) return null;
  const pastEnd = (now.getTime() - Date.parse(printer.endsAt)) / 1000;
  if (pastEnd < 0) return null;
  const { printDurationS, estimatedTotalS } = printer.snapshot.job;
  const totalS = printer.historyTotalS ?? estimatedTotalS;
  const overTotal =
    // The totals are of one pass, and the time printed is of all of them.
    printer.passes != null || printer.remainingS !== 0 || printDurationS === null || totalS === null
      ? 0
      : Math.max(0, printDurationS - totalS);
  const over = Math.round(overTotal + pastEnd);
  return over < GRACE_S ? null : over;
}

/**
 * How far a print is, 0 to 1. With a time from finished prints it is the time printed over that time,
 * so the bar and the end time agree; without one it is the printer's own progress through the file.
 * It stays full once the print runs past that time: the overrun says how far. For a file that repeats
 * its plate it is the share of all the passes, or of the pass under way while their number is open.
 */
export function printProgress(
  printer: Pick<PrinterView, 'snapshot' | 'historyTotalS' | 'passes'>,
): number | null {
  if (printer.passes != null) return printer.passes.printProgress ?? printer.passes.progress;
  const { progress, printDurationS } = printer.snapshot.job;
  const totalS = printer.historyTotalS ?? null;
  if (totalS === null || totalS <= 0 || printDurationS === null) return progress;
  return Math.min(printDurationS / totalS, 1);
}

/**
 * How far the job is by the printer's own count, for lists of many printers. A file that repeats its
 * plate goes back at the end of each pass, so its passes count there.
 */
export function jobProgress(printer: PrinterView): number | null {
  return printer.passes == null ? printer.snapshot.job.progress : printProgress(printer);
}

/** The filament sensors of the head that prints and of the whole printer (per-head design 11.2). */
function printingSensors(printer: PrinterView) {
  return sensorsOf(printer, [printer.snapshot.activeTool ?? 0]);
}

/**
 * Whether a printer is paused for want of filament: it needs a spool. Either the printer reports a
 * runout as the pause cause, which stays until the print resumes even when a PAUSE macro has turned
 * the sensor off, or an enabled filament sensor sees no filament now. An off sensor's reading says
 * nothing (spec 4.10.7), and a print that runs on is left alone whatever its sensor says.
 */
export function pausedWithoutFilament(printer: PrinterView): boolean {
  return (
    printer.state === 'paused' &&
    (printer.snapshot.job.pauseCause === 'runout' ||
      printingSensors(printer).some(
        (sensor) => sensor.kind === 'switch' && sensor.enabled && !sensor.filamentDetected,
      ))
  );
}

/**
 * Whether a printer is paused because its filament stopped moving: the printer reports a jam, or an
 * enabled motion sensor feels no movement now. Filament that is gone wins (`pausedWithoutFilament`).
 */
export function pausedFilamentStuck(printer: PrinterView): boolean {
  return (
    printer.state === 'paused' &&
    !pausedWithoutFilament(printer) &&
    (printer.snapshot.job.pauseCause === 'jam' ||
      printingSensors(printer).some(
        (sensor) => sensor.kind === 'motion' && sensor.enabled && !sensor.filamentDetected,
      ))
  );
}

/** Since when the first of these heads is marked empty; null for one a sensor or a runout says it of. */
function emptySince(printer: PrinterView, tools: readonly number[]): string | null {
  const marks = (printer.tools ?? []).flatMap(({ tool, empty }) =>
    empty !== null && tools.includes(tool) ? [empty.since] : [],
  );
  return marks.sort()[0] ?? null;
}

function reasonOf(
  printer: PrinterView,
  now: Date,
  atChange: ReadonlySet<string>,
  emptyTools: readonly number[],
): AttentionReason | null {
  // Out of service calls nobody; leaving it latches a check (spec 4.1), and then it is listed again.
  if (printer.mode === 'out_of_service') return null;
  // Waiting is only what the server says (`waitingSince`); the app never guesses it.
  if (printer.waitingSince !== null) {
    if (printer.needsCheck !== null) return 'check';
    if (printer.state === 'error') return 'error';
    if (printer.state === 'awaiting_clear') {
      return coolingEnd(printer, now) === null ? 'finished' : 'cooling';
    }
    if (printer.state === 'paused') {
      // The sensor reads empty while a person swaps the filament: that is the change, not a runout.
      if (atChange.has(printer.id)) return 'filament_change';
      return pausedWithoutFilament(printer) ? 'runout' : 'paused';
    }
  }
  if (printer.state === 'error') return 'error';
  // The print ended while the printer printed on after a runout: it needs a spool (F213).
  // One head that ran out calls nobody while the others have plates (per-head design 10.3).
  const outHead = printer.filamentOutTool ?? null;
  if (printer.filamentOut === true && outHead === null && printer.state === 'idle') return 'runout';
  if (printer.spoolQuestion != null) return 'spool_question';
  const empty = printer.empty != null || emptyTools.length > 0;
  if (empty && printer.mode === 'auto' && printer.state === 'idle') return 'empty';
  return overrunS(printer, now) === null ? null : 'overrun';
}

/**
 * The printers that need a person, in the default group order (`ATTENTION_GROUP_ORDER`), leaving out
 * those out of service: a check or a Klipper error, a plate to clear (ready plates, then plates that
 * still cool), a pause without filament or at a filament change (`atChange` holds those printers),
 * any other pause, then prints past their estimate. Within a
 * reason whoever has waited longest comes first, a cooling plate that is ready sooner comes first,
 * and a print further past its estimate comes before one that is only just over. `lacking` holds the
 * empty heads of the printers that start nothing because of them (`useLackingHeads`).
 */
export function attentionList(
  printers: PrinterView[],
  now: Date,
  atChange: ReadonlySet<string> = new Set(),
  lacking: ReadonlyMap<string, readonly number[]> = new Map(),
): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const printer of printers) {
    const emptyTools = lacking.get(printer.id) ?? [];
    const reason = reasonOf(printer, now, atChange, emptyTools);
    if (reason === null) continue;
    const since =
      reason === 'spool_question'
        ? printer.spoolQuestion?.since
        : reason === 'empty'
          ? (printer.empty?.since ?? emptySince(printer, emptyTools))
          : printer.waitingSince;
    items.push({
      printer,
      reason,
      since: since == null ? null : new Date(since),
      overrunS: reason === 'overrun' ? overrunS(printer, now) : null,
      coolingUntil: reason === 'cooling' ? coolingEnd(printer, now) : null,
      emptyTools: reason === 'empty' ? emptyTools : [],
    });
  }
  const turn = (item: AttentionItem) =>
    (item.coolingUntil ?? item.since)?.getTime() ?? Number.POSITIVE_INFINITY;
  return items.sort(
    (a, b) =>
      RANK[a.reason] - RANK[b.reason] ||
      turn(a) - turn(b) ||
      (b.overrunS ?? 0) - (a.overrunS ?? 0) ||
      a.printer.name.localeCompare(b.printer.name),
  );
}

export interface AttentionGroupItems {
  group: AttentionGroup;
  items: AttentionItem[];
}

/**
 * The list split into groups by what a person has to do, in the given order, leaving out empty
 * groups. Items keep their order from `attentionList` within each group.
 */
export function attentionGroups(
  items: AttentionItem[],
  order: readonly AttentionGroup[] = ATTENTION_GROUP_ORDER,
): AttentionGroupItems[] {
  return order
    .map((group) => ({ group, items: items.filter((item) => GROUP_OF[item.reason] === group) }))
    .filter(({ items: inGroup }) => inGroup.length > 0);
}

/** Checks that only say the manager lost sight of the printer: nothing is known to be wrong (spec 4.1.4). */
const SIGHT_LOST: ReadonlySet<string> = new Set([
  'reconnected',
  'restart',
  'restored',
  'unclean_shutdown',
]);

/** Below this many printers of one location, checks after a lost sight stay one row each. */
export const SIGHT_BATCH_MIN = 3;

/** The printers of one location that ask for a check after the manager lost sight of them. */
export interface SightBatch {
  location: PrinterView['location'];
  /** In the list's order: whoever has waited longest first. */
  items: AttentionItem[];
  /** When the last of them came back into sight. */
  since: Date | null;
}

/**
 * Folds the checks of a location that lost its network, or of a manager restart, into one batch per
 * location once there are `SIGHT_BATCH_MIN` of them (load test finding 6): a person back from a power
 * cut sees one task for one cause. Every other item stays in `rest`, in its order.
 */
export function sightBatches(items: readonly AttentionItem[]): {
  batches: SightBatch[];
  rest: AttentionItem[];
} {
  const byLocation = new Map<string, AttentionItem[]>();
  for (const item of items) {
    const reason = item.printer.needsCheck?.reason;
    if (item.reason !== 'check' || reason === undefined || !SIGHT_LOST.has(reason)) continue;
    const list = byLocation.get(item.printer.location.id) ?? [];
    list.push(item);
    byLocation.set(item.printer.location.id, list);
  }
  const batches: SightBatch[] = [];
  const folded = new Set<AttentionItem>();
  for (const list of byLocation.values()) {
    if (list.length < SIGHT_BATCH_MIN) continue;
    const times = list.flatMap((item) => (item.since === null ? [] : [item.since.getTime()]));
    batches.push({
      location: (list[0] as AttentionItem).printer.location,
      items: list,
      since: times.length === 0 ? null : new Date(Math.max(...times)),
    });
    for (const item of list) folded.add(item);
  }
  return { batches, rest: items.filter((item) => !folded.has(item)) };
}
