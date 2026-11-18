import type { Presence } from '@plastic-barrel/core';

/** A printer that waits for a person while nobody is at the farm. */
export interface FarewellWait {
  printerId: string;
  name: string;
  /** When it ends and needs a person; in the past for one that already waits. */
  readyAt: Date;
  /** When the next person comes; null when nobody is expected. */
  until: Date | null;
}

/** A print that goes on past the next person's arrival. */
export interface FarewellPrint {
  printerId: string;
  name: string;
  endsAt: Date;
}

/**
 * Whether the farm needs nothing more from the person now (notifications design 5.8): there was
 * work at the location during their stretch, `delayS` has passed since the last of it (the delay of
 * the planned visit's notice, off at 0), no call is live there, and the next visit is after they
 * leave, counting their own tolerance, or none is planned.
 */
export function farewellDue(input: {
  stretch: Presence;
  workAt: Date | null;
  delayS: number;
  now: Date;
  /** The next visit's should-go time; null when none is planned. */
  visitAt: Date | null;
  /** Whether the person is still on shift at `visitAt`. */
  onShiftAtVisit: boolean;
  callLive: boolean;
}): boolean {
  const { workAt } = input;
  if (input.delayS <= 0 || workAt === null || workAt < input.stretch.from) return false;
  if (workAt.getTime() + input.delayS * 1000 > input.now.getTime()) return false;
  if (input.callLive) return false;
  return input.visitAt === null || !input.onShiftAtVisit;
}

/**
 * Who comes to the location after the person leaves at the end of `leaving`: the person whose
 * stretch reaches past that end and is there soonest, someone who stays on counting as there at
 * that end. The staffed hours are nobody (H33). Null when nobody is expected.
 */
export function nextArrival(
  presence: readonly Presence[],
  locationId: string,
  leaving: Presence,
): { userId: string; at: Date } | null {
  let next: { userId: string; at: Date } | null = null;
  for (const stretch of presence) {
    if (stretch.userId === null || stretch.locationId !== locationId) continue;
    if (stretch === leaving || stretch.to <= leaving.to) continue;
    const at = new Date(Math.max(stretch.from.getTime(), leaving.to.getTime()));
    if (next === null || at < next.at) next = { userId: stretch.userId, at };
  }
  return next;
}

/**
 * What happens while nobody is there: the printers that need a person before `nextAt` wait until
 * then, and the rest print on. With nobody expected, every printer waits.
 */
export function overnightOf(
  ready: ReadonlyArray<{ id: string; readyAt: Date }>,
  names: ReadonlyMap<string, string>,
  nextAt: Date | null,
): { waits: FarewellWait[]; printing: FarewellPrint[] } {
  const waits: FarewellWait[] = [];
  const printing: FarewellPrint[] = [];
  const ordered = [...ready].sort((a, b) => a.readyAt.getTime() - b.readyAt.getTime());
  for (const entry of ordered) {
    const name = names.get(entry.id) ?? '';
    if (nextAt === null || entry.readyAt < nextAt) {
      waits.push({ printerId: entry.id, name, readyAt: entry.readyAt, until: nextAt });
    } else {
      printing.push({ printerId: entry.id, name, endsAt: entry.readyAt });
    }
  }
  return { waits, printing };
}
