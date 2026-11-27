import { candidatesOf, type RowLeft } from './candidates.ts';
import { nothingSentence, queueName } from './explain.ts';
import type { DecideInput, DecidePrinter, Decision, Scheduler } from './model.ts';
import { startOf } from './player.ts';
import { eligible } from './walk.ts';

/**
 * The list order (rethink spec 11.6i): in each printer's queue, the first plate of the first group
 * that fits and passes the conditions. The forecast and the suggestions stand it in for an outside
 * scheduler that gave no answer; it never starts a print and no queue names it.
 */
export const listOrder: Scheduler = {
  id: 'list-order',
  decide: (input) => eligible(input).map((printer) => listOrderFor(printer, input)),
};

/** The list order's decision for one printer, with what earlier decisions took (spec 7.4). */
export function listOrderFor(
  printer: DecidePrinter,
  input: DecideInput,
  left: RowLeft = new Map(),
): Decision {
  const set = candidatesOf(printer, input, left);
  const chosen = set.candidates[0];
  const location = input.locations.get(printer.locationId);
  if (chosen === undefined || location === undefined) {
    const nothing = {
      kind: 'nothing' as const,
      printerId: printer.id,
      why: set.why ?? 'empty',
      passedOver: set.passedOver,
      sentence: '',
    };
    return { ...nothing, sentence: nothingSentence(nothing, printer) };
  }
  const start = startOf(
    {
      printer: { ...printer, measurement: null },
      set,
      choice: { chosen, rule: 'order', visitAt: null, others: [] },
      withPrinterIds: [],
    },
    input,
    location,
  );
  const plate = input.plates.get(chosen.plateId)?.name ?? 'a plate';
  const queue = queueName(input.queues.get(chosen.queueId));
  return { ...start, sentence: `${printer.name} takes ${plate} from ${queue} in list order.` };
}
