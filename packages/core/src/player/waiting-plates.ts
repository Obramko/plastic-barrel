import type { ConfirmReason, DecideInput, DecidePrinter } from './model.ts';
import { openPlates } from './walk.ts';

/** A plate of a row that prints nowhere until a person settles its filament (spec 6.5b). */
export interface WaitingPlate {
  queueId: string;
  rowId: string;
  plateId: string;
  versionId: string;
  /** The printers it could print on, each with why the filament on it needs a person. */
  printers: Array<{ printerId: string; reasons: ConfirmReason[] }>;
}

/**
 * The plates the printers pass over because a person has to say first whether their filament suits
 * (spec 6.5b), whatever each printer does now and whatever the queue's conditions say. A row that
 * one of the printers can print without a person, with this plate or another, waits for nobody.
 */
export function waitingPlates(
  printers: readonly DecidePrinter[],
  input: DecideInput,
): WaitingPlate[] {
  const waiting: WaitingPlate[] = [];
  for (const queue of input.queues.values()) {
    const rows = new Map<string, Map<string, WaitingPlate>>();
    const printed = new Set<string>();
    for (const printer of printers) {
      if (!printer.queueIds.includes(queue.id)) continue;
      for (const { row, plateId, versionId } of openPlates(queue, printer, input)) {
        if (printed.has(row.id) || !printer.takes(row, plateId)) continue;
        const reasons = printer.confirms?.(row, plateId) ?? [];
        if (reasons.length === 0) {
          printed.add(row.id);
          continue;
        }
        const plates = rows.get(row.id) ?? new Map<string, WaitingPlate>();
        const plate = plates.get(plateId) ?? {
          queueId: queue.id,
          rowId: row.id,
          plateId,
          versionId,
          printers: [],
        };
        plate.printers.push({ printerId: printer.id, reasons });
        rows.set(row.id, plates.set(plateId, plate));
      }
    }
    for (const [rowId, plates] of rows) {
      if (!printed.has(rowId)) waiting.push(...plates.values());
    }
  }
  return waiting;
}
