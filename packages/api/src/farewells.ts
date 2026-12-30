import { localDate, type Presence } from '@plastic-barrel/core';

/** A printer that waits for a person while nobody is at the farm. */
export interface FarewellWait {
  printerId: string;
  name: string;
  /** When it ends and needs a person; in the past for one that already waits. */
  readyAt: Date;
  /**
   * It needs a person because its spool will likely run out at `readyAt`, before its print ends; in
   * the past while the print outlives it.
   */
  runout: boolean;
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
 * the planned visit's notice, off at 0), no call is live there, no spool will likely run out while
 * they are there, and the next visit is after they leave, counting their own tolerance, or none is
 * planned.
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
  /** Whether a likely runout still ahead falls while the person is on shift. */
  onShiftAtRunout: boolean;
  callLive: boolean;
}): boolean {
  const { workAt } = input;
  if (input.delayS <= 0 || workAt === null || workAt < input.stretch.from) return false;
  if (workAt.getTime() + input.delayS * 1000 > input.now.getTime()) return false;
  if (input.callLive || input.onShiftAtRunout) return false;
  return input.visitAt === null || !input.onShiftAtVisit;
}

/**
 * Whether the person comes back to the location later on the same local day in `zone`, after a
 * break or any other gap: then `leaving` is not the end of their day, and its farewell waits for
 * their last stretch.
 */
export function comesBackToday(
  presence: readonly Presence[],
  leaving: Presence,
  zone: string,
): boolean {
  const day = localDate(leaving.to, zone);
  return presence.some(
    (stretch) =>
      stretch !== leaving &&
      stretch.userId === leaving.userId &&
      stretch.locationId === leaving.locationId &&
      stretch.from >= leaving.to &&
      localDate(stretch.from, zone) === day,
  );
}

/**
 * Who comes to the location after the person leaves at the end of `leaving`: the person whose
 * stretch begins then or later, soonest. Someone already there who stays on is no arrival (see
 * `stayingOn`), and the staffed hours are nobody (H33). Null when nobody is expected.
 */
export function nextArrival(
  presence: readonly Presence[],
  locationId: string,
  leaving: Presence,
): { userId: string; at: Date } | null {
  let next: { userId: string; at: Date } | null = null;
  for (const stretch of presence) {
    if (stretch.userId === null || stretch.locationId !== locationId) continue;
    if (stretch === leaving || stretch.from < leaving.to) continue;
    if (next === null || stretch.from < next.at)
      next = { userId: stretch.userId, at: stretch.from };
  }
  return next;
}

/**
 * The people other than the leaving one who are at the location when `leaving` ends and stay on
 * past it, staffed hours aside, in the order they arrived.
 */
export function stayingOn(
  presence: readonly Presence[],
  locationId: string,
  leaving: Presence,
): string[] {
  const staying: Array<{ userId: string; from: Date }> = [];
  for (const stretch of presence) {
    const { userId } = stretch;
    if (userId === null || userId === leaving.userId || stretch.locationId !== locationId) continue;
    if (stretch.from >= leaving.to || stretch.to <= leaving.to) continue;
    if (!staying.some((one) => one.userId === userId)) staying.push({ userId, from: stretch.from });
  }
  return staying.sort((a, b) => a.from.getTime() - b.from.getTime()).map((one) => one.userId);
}

/**
 * What happens while nobody is there: the printers that need a person before `nextAt` wait until
 * then, and the rest print on. With nobody expected, every printer waits. A printer in `runouts`,
 * the likely runouts by printer id, waits from its runout instead of its print's end when that comes
 * before `nextAt`.
 */
export function overnightOf(
  ready: ReadonlyArray<{ id: string; readyAt: Date }>,
  names: ReadonlyMap<string, string>,
  nextAt: Date | null,
  runouts: ReadonlyMap<string, Date>,
): { waits: FarewellWait[]; printing: FarewellPrint[] } {
  const waits: FarewellWait[] = [];
  const printing: FarewellPrint[] = [];
  const short = [...runouts].flatMap(([id, readyAt]) =>
    nextAt === null || readyAt < nextAt ? [{ id, readyAt, runout: true }] : [],
  );
  const ordered = [
    ...ready
      .filter((entry) => !short.some(({ id }) => id === entry.id))
      .map((entry) => ({ ...entry, runout: false })),
    ...short,
  ].sort((a, b) => a.readyAt.getTime() - b.readyAt.getTime());
  for (const { id, readyAt, runout } of ordered) {
    const name = names.get(id) ?? '';
    if (nextAt === null || readyAt < nextAt) {
      waits.push({ printerId: id, name, readyAt, runout, until: nextAt });
    } else {
      printing.push({ printerId: id, name, endsAt: readyAt });
    }
  }
  return { waits, printing };
}
