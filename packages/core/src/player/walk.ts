import { conditionsHold, evaluateConditions } from '../queue-conditions.ts';
import { type Queue, type QueueRow, rowNeedsPlate } from '../queues.ts';
import {
  type Candidate,
  leftOf,
  passes,
  plateReadyAt,
  printStart,
  type RowLeft,
} from './candidates.ts';
import {
  type DecideInput,
  type DecidePlate,
  type DecidePrinter,
  type NothingWhy,
  type PassedQueue,
  pausedAt,
  type StartDecision,
  type TriedConditions,
} from './model.ts';

/** The printers a scheduler decides for now: ready, or under a block whose pre-heat lead began (7.7). */
export function eligible(input: DecideInput): DecidePrinter[] {
  const now = input.now.getTime();
  return input.printers
    .filter(
      (printer) =>
        printer.block === null ||
        now >= printer.block.endsAt.getTime() - printer.block.preheatS * 1000,
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function needsPlate(row: QueueRow, left: RowLeft): boolean {
  return Object.values(leftOf(row, left)).some((count) => count > 0);
}

function rowOpen(row: QueueRow, input: DecideInput): boolean {
  if (row.done) return false;
  return row.orderId === null || input.orders.get(row.orderId) === 'active';
}

/** Whether the row, a part it makes or its order's product is paused now (spec 11.7a). */
export function rowPaused(row: QueueRow, input: DecideInput): boolean {
  const paused = input.paused;
  if (paused === undefined) return false;
  const now = input.now;
  if (pausedAt(paused.rows, row.id, now)) return true;
  if (Object.keys(row.targets).some((partId) => pausedAt(paused.parts, partId, now))) return true;
  return row.productId != null && pausedAt(paused.products, row.productId, now);
}

/** Whether the queue is paused now (spec 11.7a). */
export function queuePaused(queue: Pick<Queue, 'id'>, input: DecideInput): boolean {
  return input.paused !== undefined && pausedAt(input.paused.queues, queue.id, input.now);
}

function fitsPrinter(plate: DecidePlate | undefined, printer: DecidePrinter): plate is DecidePlate {
  return (
    plate !== undefined &&
    plate.versionId !== null &&
    plate.printS !== null &&
    plate.profileId === printer.profileId &&
    plate.requiredTags.every((tag) => printer.tags.includes(tag))
  );
}

/**
 * Whether a person has to say first that the printer's filament suits the plate (spec 6.5b), and the
 * printer still has other plates to look for. A pass of the file it prints goes on with the filament
 * its first pass had.
 */
function asksFilament(row: QueueRow, plate: DecidePlate, printer: DecidePrinter): boolean {
  if (printer.asksFilament === true || printer.confirmedPlateId === plate.id) return false;
  const { loop } = printer;
  if (loop !== undefined && loop.versionId === plate.versionId && loop.refilled !== true) {
    return false;
  }
  return (printer.confirms?.(row, plate.id) ?? []).length > 0;
}

/** Whether a start waits for a person to say that the filament suits its plate (spec 6.5b). */
export function waitsForFilament(start: Pick<StartDecision, 'awaitsConfirmation'>): boolean {
  return start.awaitsConfirmation.some(
    (reason) => reason === 'filament_unmapped' || reason === 'filament_not_linked',
  );
}

type QueueVerdict =
  | { kind: 'found'; group: number; candidates: Candidate[] }
  | { kind: Exclude<PassedQueue['why'], 'declined' | 'conditions'>; misfits?: number[] }
  | { kind: 'conditions'; tried: TriedConditions; misfits?: number[] };

/**
 * What a queue holds for a printer now: the candidates of its first group with any, or why it has
 * none. With `everyGroup`, the candidates of every group, the group of the first one named.
 */
function judge(
  queue: Queue,
  printer: DecidePrinter,
  input: DecideInput,
  left: RowLeft,
  everyGroup = false,
): QueueVerdict {
  if (queuePaused(queue, input)) return { kind: 'paused' };
  const unpaused = queue.rows.filter((row) => rowOpen(row, input));
  const open = unpaused.filter((row) => !rowPaused(row, input));
  const needing = open.filter((row) => needsPlate(row, left));
  if (needing.length === 0) {
    if (open.some((row) => rowNeedsPlate(row.progress))) return { kind: 'taken' };
    const held = unpaused.some((row) => rowPaused(row, input) && needsPlate(row, left));
    return { kind: held ? 'paused' : 'empty' };
  }
  const location = input.locations.get(printer.locationId);
  let colour = false;
  let filament = false;
  let tried: TriedConditions | undefined;
  const tools = new Set<number>();
  const all: Candidate[] = [];
  const groups = [...new Set(needing.map((row) => row.group))].sort((a, b) => a - b);
  for (const group of groups) {
    const rows = needing
      .filter((row) => row.group === group)
      .sort((a, b) => a.position - b.position);
    const candidates: Candidate[] = [];
    rows.forEach((row, rowIndex) => {
      row.plateIds.forEach((plateId, variantIndex) => {
        const plate = input.plates.get(plateId);
        if (!fitsPrinter(plate, printer)) return;
        if (!printer.takes(row, plateId)) {
          colour = true;
          for (const tool of printer.misfits?.(row, plateId) ?? []) tools.add(tool);
          return;
        }
        const printAt = printStart(printer, input.now, plate);
        const endsAt = new Date(printAt.getTime() + (plate.printS ?? 0) * 1000);
        if (!printer.fits(printAt, endsAt)) return;
        const readyAt = plateReadyAt(printer, plate, endsAt);
        const ctx = { plateId, printAt, endsAt, readyAt, location, printer, teams: queue.teams };
        if (!conditionsHold(queue.conditions, ctx)) {
          tried ??= { printAt, endsAt, readyAt, result: evaluateConditions(queue.conditions, ctx) };
          return;
        }
        if (asksFilament(row, plate, printer)) {
          filament = true;
          return;
        }
        candidates.push({
          row,
          rowId: row.id,
          queueId: queue.id,
          group,
          plateId,
          versionId: plate.versionId ?? '',
          yields: plate.yields,
          printAt,
          endsAt,
          readyAt,
          rowIndex,
          variantIndex,
        });
      });
    });
    if (candidates.length > 0 && !everyGroup) return { kind: 'found', group, candidates };
    all.push(...candidates);
  }
  const first = all[0];
  if (first !== undefined) return { kind: 'found', group: first.group, candidates: all };
  const misfits = tools.size === 0 ? {} : { misfits: [...tools].sort((a, b) => a - b) };
  if (filament) return { kind: 'filament', ...misfits };
  if (tried !== undefined) return { kind: 'conditions', tried, ...misfits };
  if (colour) return { kind: 'colour', ...misfits };
  return { kind: 'no_fit' };
}

/** The reason a printer gets nothing, from the queues it passed over: the most telling one. */
export function nothingWhy(passedOver: PassedQueue[]): NothingWhy {
  if (passedOver.length === 0) return 'no_queues';
  for (const why of ['conditions', 'colour', 'no_fit', 'taken', 'paused', 'declined'] as const) {
    if (passedOver.some((queue) => queue.why === why)) return why === 'declined' ? 'empty' : why;
  }
  return 'empty';
}

/** Where a printer's walk ends: an open queue with its first group's candidates, or nothing. */
export type Walk =
  | {
      queueId: string;
      group: number;
      candidates: Candidate[];
      passedOver: PassedQueue[];
    }
  | { queueId: null; passedOver: PassedQueue[]; why: NothingWhy };

/**
 * The farm's walk of a printer's queues (rethink spec 7.2, 11.6b): in the order of its `queueIds`,
 * the first queue with a row that still needs parts and a plate that fits the printer (6.5) and
 * passes the queue's conditions (6.1) is open. The queues in `declined`, whose scheduler gave the
 * printer nothing, are passed over as `declined`.
 */
export function walkFrom(
  printer: DecidePrinter,
  input: DecideInput,
  left: RowLeft,
  declined: ReadonlySet<string> = new Set(),
): Walk {
  const passedOver: PassedQueue[] = [];
  for (const queueId of printer.queueIds) {
    const queue = input.queues.get(queueId);
    if (queue === undefined) continue;
    if (declined.has(queueId)) {
      passedOver.push({ queueId, why: 'declined' });
      continue;
    }
    const verdict = judge(queue, printer, input, left);
    if (verdict.kind === 'found') {
      return { queueId, group: verdict.group, candidates: verdict.candidates, passedOver };
    }
    const { kind, ...reasons } = verdict;
    passedOver.push({ queueId, why: kind, ...reasons });
  }
  return { queueId: null, passedOver, why: nothingWhy(passedOver) };
}

/**
 * Every plate of a queue the printer could start now, in every group, by group, row and variant:
 * what an outside scheduler chooses from (spec 11.6e).
 */
export function queueCandidates(
  queue: Queue,
  printer: DecidePrinter,
  input: DecideInput,
  left: RowLeft,
): Candidate[] {
  const verdict = judge(queue, printer, input, left, true);
  return verdict.kind === 'found' ? verdict.candidates : [];
}

/**
 * The plates of a queue that fit the printer and whose rows still need parts, by group, row and
 * variant, whatever filament the printer has and whatever the queue's conditions say: what a person
 * who changes the filament may prepare the printer for.
 */
export function openPlates(
  queue: Queue,
  printer: DecidePrinter,
  input: DecideInput,
): Array<{ row: QueueRow; plateId: string; versionId: string }> {
  if (queuePaused(queue, input)) return [];
  return queue.rows
    .filter((row) => rowOpen(row, input) && !rowPaused(row, input) && needsPlate(row, new Map()))
    .sort((a, b) => a.group - b.group || a.position - b.position)
    .flatMap((row) =>
      row.plateIds.flatMap((plateId) => {
        const plate = input.plates.get(plateId);
        if (!fitsPrinter(plate, printer) || plate.versionId === null) return [];
        return [{ row, plateId, versionId: plate.versionId }];
      }),
    );
}

/** Why a printer cannot start a plate of a row now (spec 6.5, 11.6g); null when it can. */
export type PlateRefusal =
  | 'row_done'
  | 'row_closed'
  | 'paused'
  | 'no_fit'
  | 'colour'
  | 'print_blocked'
  | 'conditions'
  | 'filament';

/**
 * Why the printer may not start `plateId` of `row` in `queue` now, read in the order the walk
 * reads it: the row still needs parts and its order is active, the plate fits the printer's
 * profile and tags, its spools meet the row's colour rule, no print block covers the print, the
 * plate passes the queue's conditions, and nobody has to look at its filament first. Null when it may.
 */
export function plateRefusal(
  queue: Queue,
  row: QueueRow,
  plateId: string,
  printer: DecidePrinter,
  input: DecideInput,
  left: RowLeft = new Map(),
): PlateRefusal | null {
  if (row.done || !needsPlate(row, left)) return 'row_done';
  if (!rowOpen(row, input)) return 'row_closed';
  if (queuePaused(queue, input) || rowPaused(row, input)) return 'paused';
  const plate = input.plates.get(plateId);
  if (!fitsPrinter(plate, printer)) return 'no_fit';
  if (!printer.takes(row, plateId)) return 'colour';
  const printAt = printStart(printer, input.now, plate);
  const endsAt = new Date(printAt.getTime() + (plate.printS ?? 0) * 1000);
  if (!printer.fits(printAt, endsAt)) return 'print_blocked';
  const readyAt = plateReadyAt(printer, plate, endsAt);
  const location = input.locations.get(printer.locationId);
  if (!passes(queue, plateId, printAt, endsAt, readyAt, location, printer)) return 'conditions';
  if (asksFilament(row, plate, printer)) return 'filament';
  return null;
}
