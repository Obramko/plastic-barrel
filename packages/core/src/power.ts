/** A power source of a location, in abstract units (scheduler spec 7.1). */
export interface PowerSource {
  id: string;
  locationId: string;
  name: string;
  capacity: number;
}

/** Power held by one heating printer, from the start of pre-heat until the bed stops drawing. */
export interface PowerHold {
  sourceId: string;
  cost: number;
  from: Date;
  to: Date;
}

/** The most units held at once on a source between `from` and `to`, in epoch milliseconds. */
function peakLoadAt(holds: PowerHold[], sourceId: string, fromMs: number, toMs: number): number {
  const overlapping = holds
    .filter((h) => h.sourceId === sourceId && h.from.getTime() < toMs && h.to.getTime() > fromMs)
    .map((h) => ({ from: h.from.getTime(), to: h.to.getTime(), cost: h.cost }));
  // The load only rises where a hold begins, so the peak is at `from` or at one of those starts.
  const points = [fromMs, ...overlapping.map((h) => h.from).filter((at) => at > fromMs)];
  let peak = 0;
  for (const point of points) {
    const load = overlapping
      .filter((h) => h.from <= point && h.to > point)
      .reduce((sum, h) => sum + h.cost, 0);
    peak = Math.max(peak, load);
  }
  return peak;
}

/** The most units held at once on a source between `from` and `to`. */
export function peakLoad(holds: PowerHold[], sourceId: string, from: Date, to: Date): number {
  return peakLoadAt(holds, sourceId, from.getTime(), to.getTime());
}

/**
 * The earliest time at or after `from` when a printer costing `cost` can hold its source for
 * `durationS` without going over capacity (spec 4.4.1), or null when its cost alone is too much.
 */
export function earliestSlot(
  holds: PowerHold[],
  source: PowerSource,
  cost: number,
  from: Date,
  durationS: number,
): Date | null {
  if (cost > source.capacity) return null;
  const fromMs = from.getTime();
  const durationMs = durationS * 1000;
  // A slot opens either right away or when some hold ends.
  const starts = [
    fromMs,
    ...holds.filter((h) => h.sourceId === source.id).map((h) => h.to.getTime()),
  ]
    .filter((at) => at >= fromMs)
    .sort((a, b) => a - b);
  for (const at of starts) {
    if (peakLoadAt(holds, source.id, at, at + durationMs) + cost <= source.capacity) {
      return new Date(at);
    }
  }
  return null;
}
