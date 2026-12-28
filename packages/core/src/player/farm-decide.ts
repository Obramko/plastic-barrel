import type { Queue, QueueRow } from '../queues.ts';
import { capLeftOf, leftOf, orderKey, type RowLeft, takeLeft } from './candidates.ts';
import { nothingSentence } from './explain.ts';
import type {
  DecideInput,
  DecidePrinter,
  Decision,
  NothingDecision,
  PassedQueue,
  StartDecision,
} from './model.ts';
import { eligible, nothingWhy, walkFrom } from './walk.ts';

/**
 * What a scheduler says for the printers handed to it: decisions now, or later (an outside one),
 * with the starts it has already settled for some of them.
 */
export type PickAnswer =
  | { kind: 'now'; decisions: Decision[] }
  | { kind: 'later'; settled?: StartDecision[] };

/**
 * Asks the scheduler `schedulerId` about the printers of `input`. Each printer's `queueIds` are the
 * queue it reached and the queues right after it on the same scheduler; `walked` says what the
 * farm passed before them.
 */
export type Pick = (schedulerId: string, input: DecideInput) => PickAnswer;

/** A printer handed to a scheduler that answers later, with the queues it was handed. */
export interface PendingPrinter {
  printerId: string;
  schedulerId: string;
  queueIds: string[];
  passedOver: PassedQueue[];
}

export interface FarmDecision {
  decisions: Decision[];
  pending: PendingPrinter[];
}

/** The queue with what its rows still need after the starts of this run (spec 7.4). */
function withLeft(queue: Queue, left: RowLeft): Queue {
  const touched = (row: QueueRow) =>
    left.has(row.id) || (row.orderId !== null && left.has(orderKey(row.orderId)));
  if (!queue.rows.some(touched)) return queue;
  return {
    ...queue,
    rows: queue.rows.map((row): QueueRow => {
      if (!touched(row)) return row;
      const now = leftOf(row, left);
      const own = left.get(row.id);
      const order = row.orderId === null ? undefined : left.get(orderKey(row.orderId));
      const progress = Object.fromEntries(
        Object.entries(row.progress).map(([partId, part]) => {
          const remaining = now[partId] ?? part.left;
          const taken = capLeftOf(part) - (own?.[partId] ?? capLeftOf(part));
          if (part.order === undefined) {
            return [partId, { ...part, printing: part.printing + taken, left: remaining }];
          }
          const orderLeft = order?.[partId] ?? part.order.left;
          const counter = {
            ...part.order,
            printing: part.order.printing + (part.order.left - orderLeft),
            left: orderLeft,
          };
          return [
            partId,
            { ...part, printing: part.printing + taken, left: remaining, order: counter },
          ];
        }),
      );
      return { ...row, progress };
    }),
  };
}

/** Counts a start's plate as printing in its row and its order (spec 7.4, shared counter 5.5). */
export function take(left: RowLeft, decision: StartDecision, input: DecideInput): void {
  const row = input.queues.get(decision.queueId)?.rows.find((one) => one.id === decision.rowId);
  if (row === undefined) return;
  takeLeft(left, row, input.plates.get(decision.plateId)?.yields ?? {});
}

/** Where a printer stands in its walk during a run. */
interface Place {
  /** The queues left to walk. */
  queueIds: string[];
  /** What was passed before them, the schedulers' own reasons included. */
  passedOver: PassedQueue[];
}

/**
 * The farm's decision run (rethink spec 11.6b): every printer a scheduler decides for walks its
 * queues, and the scheduler of the first open queue picks the plate. The printer is handed that
 * queue and the queues right after it on the same scheduler, so with every queue on one scheduler
 * that scheduler walks them all itself. Printers that reach queues of the same scheduler in the
 * first round are asked together, so the scheduler shares the rows between them (7.3a). A start
 * counts against its row before the next printer walks (7.4). A printer its scheduler gave nothing
 * walks on past the queues it was handed, alone, by name. A scheduler that answers later leaves its
 * printers pending. A plate whose filament needs a person is passed over while its printer has
 * anything else to start, and the printers left with nothing walk again for such plates after all the
 * others have chosen (spec 6.5b), so a plate that waits takes nothing from one that can print.
 * `declined` names, per printer, the queues an outside scheduler already gave it
 * nothing for in an earlier run.
 */
export function farmDecide(
  input: DecideInput,
  pick: Pick,
  declined: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): FarmDecision {
  const left: RowLeft = new Map();
  const decisions = new Map<string, Decision>();
  const pending: PendingPrinter[] = [];
  const places = new Map<string, Place>();
  const printers = eligible(input);
  for (const printer of printers) {
    places.set(printer.id, { queueIds: printer.queueIds, passedOver: [] });
  }
  const schedulerOf = (queueId: string) => input.queues.get(queueId)?.schedulerId ?? 'player';

  /** The printers with nothing to start but plates whose filament needs a person. */
  const asking: Array<{ printer: DecidePrinter; passedOver: PassedQueue[] }> = [];
  /** Whether the printer walks again for the plates whose filament needs a person. */
  const asks = (printer: DecidePrinter, passedOver: PassedQueue[]): boolean => {
    if (printer.asksFilament === true) return false;
    if (!passedOver.some((passed) => passed.why === 'filament')) return false;
    asking.push({ printer, passedOver });
    return true;
  };

  const finish = (printer: DecidePrinter, passedOver: PassedQueue[]) => {
    if (asks(printer, passedOver)) return;
    const nothing: NothingDecision = {
      kind: 'nothing',
      printerId: printer.id,
      why: nothingWhy(passedOver),
      passedOver,
      sentence: '',
    };
    decisions.set(printer.id, { ...nothing, sentence: nothingSentence(nothing, printer) });
  };

  /** One round for `group`: returns the printers that walk on. */
  const round = (group: DecidePrinter[]): DecidePrinter[] => {
    const queues = new Map([...input.queues].map(([id, queue]) => [id, withLeft(queue, left)]));
    const now: DecideInput = { ...input, queues };
    const bySchedulers = new Map<string, DecidePrinter[]>();
    for (const printer of group) {
      const place = places.get(printer.id) as Place;
      // The walk reads the stored rows and what this run took, so a row it ran out of reads as taken.
      const walk = walkFrom(
        { ...printer, queueIds: place.queueIds },
        input,
        left,
        declined.get(printer.id),
      );
      const walked = [...place.passedOver, ...walk.passedOver];
      if (walk.queueId === null) {
        finish(printer, walked);
        continue;
      }
      const from = place.queueIds.indexOf(walk.queueId);
      const schedulerId = schedulerOf(walk.queueId);
      let to = from + 1;
      while (to < place.queueIds.length && schedulerOf(place.queueIds[to] ?? '') === schedulerId) {
        to += 1;
      }
      const handed = place.queueIds.slice(from, to);
      places.set(printer.id, { queueIds: place.queueIds.slice(to), passedOver: walked });
      bySchedulers.set(schedulerId, [
        ...(bySchedulers.get(schedulerId) ?? []),
        {
          ...printer,
          queueIds: handed,
          walked,
          // Alike printers share candidates (7.6a) only when the farm walked them alike too.
          kind: JSON.stringify([printer.kind, walked, handed, printer.asksFilament === true]),
        },
      ]);
    }
    const again: DecidePrinter[] = [];
    for (const [schedulerId, handed] of bySchedulers) {
      const answer = pick(schedulerId, { ...now, printers: handed });
      if (answer.kind === 'later') {
        for (const printer of handed) {
          const settled = answer.settled?.find((one) => one.printerId === printer.id);
          if (settled !== undefined) {
            take(left, settled, now);
            decisions.set(printer.id, settled);
            continue;
          }
          pending.push({
            printerId: printer.id,
            schedulerId,
            queueIds: printer.queueIds,
            passedOver: printer.walked ?? [],
          });
        }
        continue;
      }
      for (const printer of handed) {
        const decision = answer.decisions.find((one) => one.printerId === printer.id);
        const original = group.find((one) => one.id === printer.id) ?? printer;
        if (decision?.kind === 'start') {
          take(left, decision, now);
          decisions.set(printer.id, decision);
          continue;
        }
        const place = places.get(printer.id) as Place;
        // The scheduler's own reasons for the queues it was handed; an outside one may give none.
        const own =
          decision !== undefined && decision.passedOver.length > (printer.walked?.length ?? 0)
            ? decision.passedOver
            : [
                ...(printer.walked ?? []),
                ...printer.queueIds.map((queueId) => ({ queueId, why: 'declined' as const })),
              ];
        if (place.queueIds.length === 0) {
          if (decision !== undefined && schedulerId === 'player') {
            if (!asks(original, own)) decisions.set(printer.id, decision);
          } else finish(original, own);
          continue;
        }
        places.set(printer.id, { queueIds: place.queueIds, passedOver: own });
        again.push(original);
      }
    }
    return again;
  };

  // Printers ready together decide together once; a printer that walks on after that decides
  // alone, one after another by name, each with what the others took (7.3a, 7.4).
  const walkOn = (group: DecidePrinter[]) => {
    let again = group;
    while (again.length > 0) {
      const [first, ...rest] = again;
      if (first === undefined) break;
      again = [...round([first]), ...rest];
    }
  };
  walkOn(round(printers));
  const byName = printers.flatMap(({ id }) => asking.filter((one) => one.printer.id === id));
  for (const { printer, passedOver } of byName) {
    const withAsking = passedOver.filter((passed) => passed.why === 'filament');
    places.set(printer.id, {
      queueIds: withAsking.map((passed) => passed.queueId),
      passedOver: passedOver.filter((passed) => passed.why !== 'filament'),
    });
    walkOn([{ ...printer, asksFilament: true }]);
  }
  return {
    decisions: printers.flatMap((printer) => {
      const decision = decisions.get(printer.id);
      return decision === undefined ? [] : [decision];
    }),
    pending,
  };
}
