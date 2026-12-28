import type { RowLeft } from './candidates.ts';
import { lands } from './choose.ts';
import type { DecideInput, DecidePrinter, Decision } from './model.ts';
import { startOf } from './player.ts';
import { type PlateRefusal, plateRefusal, queueCandidates } from './walk.ts';

/** What an outside scheduler answers for one printer (spec 11.6f). */
export type OutsideAnswer =
  | { kind: 'start'; rowId: string; plateId: string; sentence: string }
  | { kind: 'nothing'; sentence: string };

/** Why the server refuses an answer before any start check (spec 11.6f, 11.6g). */
export type AnswerRefusal = PlateRefusal | 'wrong_queue' | 'row_gone' | 'row_mismatch';

/**
 * An outside scheduler's answer for a printer it was handed, as a decision of the farm (spec
 * 11.6f): the server fills in the row's queue and order, the version, when the print begins and
 * ends and is ready, and why it waits for a person. A start must name a row of a queue the printer
 * was handed (`handed.queueIds`) and a plate the printer may start now under the hard fits and the
 * queue's conditions (11.6g); otherwise the answer is refused with the reason.
 */
export function answerOf(
  input: DecideInput,
  handed: DecidePrinter,
  answer: OutsideAnswer,
  left: RowLeft = new Map(),
): { ok: true; decision: Decision } | { ok: false; reason: AnswerRefusal } {
  // The scheduler may insist on a plate whose filament needs a person: that start then waits (6.5b).
  const printer: DecidePrinter = { ...handed, asksFilament: true };
  if (answer.kind === 'nothing') {
    return {
      ok: true,
      decision: {
        kind: 'nothing',
        printerId: printer.id,
        why: 'empty',
        passedOver: [
          ...(printer.walked ?? []),
          ...printer.queueIds.map((queueId) => ({ queueId, why: 'declined' as const })),
        ],
        sentence: answer.sentence,
      },
    };
  }
  const queue = printer.queueIds
    .map((id) => input.queues.get(id))
    .find((one) => one?.rows.some((row) => row.id === answer.rowId));
  if (queue === undefined) {
    const elsewhere = [...input.queues.values()].some((one) =>
      one.rows.some((row) => row.id === answer.rowId),
    );
    return { ok: false, reason: elsewhere ? 'wrong_queue' : 'row_gone' };
  }
  const row = queue.rows.find((one) => one.id === answer.rowId);
  if (row === undefined) return { ok: false, reason: 'row_gone' };
  if (!row.plateIds.includes(answer.plateId)) return { ok: false, reason: 'row_mismatch' };
  const refusal = plateRefusal(queue, row, answer.plateId, printer, input, left);
  if (refusal !== null) return { ok: false, reason: refusal };
  const candidates = queueCandidates(queue, printer, input, left);
  const chosen = candidates.find(
    (one) => one.rowId === answer.rowId && one.plateId === answer.plateId,
  );
  const location = input.locations.get(printer.locationId);
  if (chosen === undefined || location === undefined) return { ok: false, reason: 'no_fit' };
  const visit = lands(chosen.readyAt, location);
  const start = startOf(
    {
      // No bed measurement goes in front of an outside scheduler's start yet (11.6f).
      printer: { ...printer, measurement: null },
      set: {
        queueId: queue.id,
        group: chosen.group,
        candidates,
        passedOver: printer.walked ?? [],
        why: null,
      },
      choice: { chosen, rule: 'order', visitAt: visit?.at ?? null, others: [] },
      withPrinterIds: [],
    },
    input,
    location,
  );
  return { ok: true, decision: { ...start, sentence: answer.sentence } };
}
