import type { SchedulerInput, SchedulerPlate, SchedulerPrinter } from './model.ts';

/** The plate's profile is the printer's (I21) and the printer has its tags. */
function fits(printer: SchedulerPrinter, plate: SchedulerPlate): boolean {
  return (
    printer.profileId !== null &&
    printer.profileId === plate.profileId &&
    plate.requiredTags.every((tag) => printer.tags.includes(tag))
  );
}

/** Several tools or a multi-material unit start by hand only (M2b spec 6.2). */
function startsByHandOnly(plate: SchedulerPlate): boolean {
  const tools = plate.slots.filter((slot) => slot.feed === 'tool').length;
  return tools > 1 || plate.slots.some((slot) => slot.feed === 'unit');
}

/**
 * The versions of the plates queued for these printers now: each plate that fits one of them, does
 * not start by hand only and yields a part an order of that printer's queues still needs. Keeping
 * space free on a printer leaves their files (M2b spec 3.4). The loaded filament is not weighed, so
 * a plate waiting for another colour keeps its file too.
 */
export function queuedVersions(input: SchedulerInput, printerIds: readonly string[]): Set<string> {
  const versions = new Set<string>();
  for (const printer of input.printers) {
    if (!printerIds.includes(printer.id)) continue;
    const needed = new Set<string>();
    for (const order of input.orders) {
      if (!printer.queueIds.includes(order.queueId)) continue;
      if (!input.queues.some((queue) => queue.id === order.queueId)) continue;
      for (const part of order.demand) if (part.count > 0) needed.add(part.partId);
    }
    for (const plate of input.plates) {
      if (!fits(printer, plate) || startsByHandOnly(plate)) continue;
      const serves = Object.entries(plate.yields).some(
        ([partId, count]) => count > 0 && needed.has(partId),
      );
      if (serves) versions.add(plate.versionId);
    }
  }
  return versions;
}
