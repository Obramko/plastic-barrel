import type { PrinterView } from '../hooks.ts';
import type { BlockedStretch } from './model.ts';

/** A running print that will not end before the next print block's start plus its overrun. */
export interface BlockWarning {
  printerId: string;
  printerName: string;
  /** The first block of the stretch the print runs into. */
  blockId: string;
  note: string;
  /** When the print is expected to end. */
  endsAt: Date;
  /** The latest end that fits: the stretch's start plus its overrun. */
  limit: Date;
}

/**
 * The running prints that will not end before the next window's start plus its overrun (scheduler
 * spec 5.7). The block is about the room, so a print counts whatever the printer's mode (H21); a
 * print without an estimate cannot be judged. A window already in force counts too: a print that
 * began before it still runs on. `stretchesByPrinter` holds each printer's stretches, sorted.
 */
export function printsPastOverrun(
  views: PrinterView[],
  stretchesByPrinter: Map<string, BlockedStretch[]>,
  now: Date,
): BlockWarning[] {
  const warnings: BlockWarning[] = [];
  for (const view of views) {
    if ((view.state !== 'printing' && view.state !== 'paused') || view.endsAt === null) continue;
    const next = (stretchesByPrinter.get(view.id) ?? []).find(
      (stretch) => stretch.to === null || stretch.to.getTime() > now.getTime(),
    );
    const blockId = next?.blockIds[0];
    if (next === undefined || blockId === undefined) continue;
    const limit = new Date(next.from.getTime() + next.policy.overrunMin * 60_000);
    if (view.endsAt.getTime() <= limit.getTime()) continue;
    warnings.push({
      printerId: view.id,
      printerName: view.name,
      blockId,
      note: next.notes[0] ?? '',
      endsAt: view.endsAt,
      limit,
    });
  }
  return warnings;
}
