import type { AllocationLine } from '../production/order-book.ts';
import { freeStockLines, type PrintRun, runCountsAsRunning } from './run.ts';

/**
 * What a person says about the parts on a plate when they clear it (M2c spec). `good` and `repeat`
 * need no numbers; `rejects` names how many of each part failed, by part id.
 */
export type ClearOutcome =
  | 'good'
  | 'all_rejected'
  | 'some_rejected'
  | 'repeat'
  | { rejects: Record<string, number> };

/**
 * Why a plate is to be checked or a run needs the numbers of its rejects (M2c spec): `needs_details`
 * means a person said some parts are rejected and has not said how many; `check_rejects` means the
 * numbers were recovered by the manager and a person should confirm them.
 */
export type RunDetails = 'needs_details' | 'check_rejects';

/** Why a recount of rejects could not be spread over the runs. */
export type RecountProblem = 'too_many' | 'invalid_count';

const RECOUNT_MESSAGES: Record<RecountProblem, string> = {
  too_many: 'More parts rejected than the runs yielded',
  invalid_count: 'The number of rejected parts must be a whole number, zero or more',
};

/** A recount names more rejected parts than the runs yielded. */
export class RecountError extends Error {
  readonly code: RecountProblem;

  constructor(code: RecountProblem, message = RECOUNT_MESSAGES[code]) {
    super(message);
    this.name = 'RecountError';
    this.code = code;
  }
}

/**
 * How many objects a printer skipped, per part: the excluded names through the version's object list.
 * A name the list does not know and an object with no part count for nothing. Klipper upper-cases the
 * names it is given, so names match without regard to case.
 */
export function excludedParts(
  excluded: string[] | null,
  objects: Array<{ name: string; partId: string | null }>,
): Record<string, number> {
  const partOf = new Map(objects.map(({ name, partId }) => [name.toUpperCase(), partId]));
  const counts: Record<string, number> = {};
  for (const name of excluded ?? []) {
    const partId = partOf.get(name.toUpperCase()) ?? null;
    if (partId !== null) counts[partId] = (counts[partId] ?? 0) + 1;
  }
  return counts;
}

/**
 * Rejects with the parts the printer skipped as their floor: a part is never rejected fewer times
 * than the printer skipped its objects, so a person's number below that is raised to it. Parts the
 * printer skipped nothing of keep their number.
 */
export function rejectsWithSkipped(
  rejects: Record<string, number>,
  skipped: Record<string, number>,
): Record<string, number> {
  const floored = { ...rejects };
  for (const [partId, count] of Object.entries(skipped)) {
    if (count > (floored[partId] ?? 0)) floored[partId] = count;
  }
  return floored;
}

/**
 * What each line keeps after rejects, by position: a part's rejects are taken from its last line
 * first, so the order that came last in the allocation loses its parts first (M2a 9.2).
 */
function goodCounts(allocation: AllocationLine[], rejects: Record<string, number>): number[] {
  const left = new Map(Object.entries(rejects));
  const counts = allocation.map(({ count }) => count);
  for (let index = allocation.length - 1; index >= 0; index -= 1) {
    const line = allocation[index];
    const owed = left.get(line?.partId ?? '') ?? 0;
    if (line === undefined || owed <= 0) continue;
    const taken = Math.min(owed, line.count);
    counts[index] = line.count - taken;
    left.set(line.partId, owed - taken);
  }
  return counts;
}

/** The allocation minus the rejected parts (R5); lines that drop to nothing are left out. */
export function goodLines(
  allocation: AllocationLine[],
  rejects: Record<string, number>,
): AllocationLine[] {
  const counts = goodCounts(allocation, rejects);
  return allocation.flatMap((line, index) => {
    const count = counts[index] ?? 0;
    return count > 0 ? [{ ...line, count }] : [];
  });
}

/**
 * What a change of rejects does to the parts already landed: parts rejected less than before land on
 * the lines that took the loss, later lines first back; parts rejected more are taken back by what
 * the allocation stops counting, so a reject beyond what it yielded takes back nothing.
 *
 * `takeBack` is what the change asks for, not what the books will give: the stock takes back only the
 * parts it finds, never boxed ones, and a run remembers the rest as `rejectsUntaken` (M2c spec 4.1,
 * **[default, owner to confirm]**). When rejects are lowered, `forgiveUntaken` first cancels those
 * remembered rejects, whose parts never left stock, and only the remainder of `land` lands.
 */
export function rejectChange(
  allocation: AllocationLine[],
  before: Record<string, number>,
  after: Record<string, number>,
): { land: AllocationLine[]; takeBack: Record<string, number> } {
  const was = goodCounts(allocation, before);
  const now = goodCounts(allocation, after);
  const land = allocation.flatMap((line, index) => {
    const count = (now[index] ?? 0) - (was[index] ?? 0);
    return count > 0 ? [{ ...line, count }] : [];
  });
  const takeBack: Record<string, number> = {};
  allocation.forEach((line, index) => {
    const lost = (was[index] ?? 0) - (now[index] ?? 0);
    if (lost > 0) takeBack[line.partId] = (takeBack[line.partId] ?? 0) + lost;
  });
  return { land, takeBack };
}

/**
 * Takes the rejects a run remembers as untaken off the lines that would land, first lines first:
 * those parts never left stock, so nothing lands for them. Returns the lines left to land and how
 * many untaken rejects of each part were forgiven, which is at most what would land.
 */
export function forgiveUntaken(
  land: AllocationLine[],
  untaken: Record<string, number>,
): { land: AllocationLine[]; forgiven: Record<string, number> } {
  const left = new Map(Object.entries(untaken));
  const forgiven: Record<string, number> = {};
  const rest = land.flatMap((line) => {
    const owed = left.get(line.partId) ?? 0;
    const skip = Math.min(owed, line.count);
    if (skip > 0) {
      left.set(line.partId, owed - skip);
      forgiven[line.partId] = (forgiven[line.partId] ?? 0) + skip;
    }
    return line.count - skip > 0 ? [{ ...line, count: line.count - skip }] : [];
  });
  return { land: rest, forgiven };
}

/**
 * The lines a run's parts land on: its allocation, or its yields as free stock for a print started
 * from the printer (M2b R29); none for a run without a version, which knows no parts.
 */
export function landingLines(
  run: Pick<PrintRun, 'versionId' | 'source' | 'yields' | 'allocation'>,
): AllocationLine[] {
  if (run.versionId === null) return [];
  return run.source === 'printer' ? freeStockLines(run.yields) : run.allocation;
}

/** How many of each part these lines make. */
export function partCounts(lines: AllocationLine[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { partId, count } of lines) counts[partId] = (counts[partId] ?? 0) + count;
  return counts;
}

/** Rejects of the parts the lines make, each at most what they make; zeros are left out. */
function withinYield(
  lines: AllocationLine[],
  rejects: Record<string, number>,
): Record<string, number> {
  const made = partCounts(lines);
  return Object.fromEntries(
    Object.entries(rejects).flatMap(([partId, count]) => {
      const kept = Math.min(count, made[partId] ?? 0);
      return kept > 0 ? [[partId, kept]] : [];
    }),
  );
}

/** What clearing a plate with an outcome does to the run that made it. */
export interface Settlement {
  /** The rejects the run keeps, by part id. */
  rejects: Record<string, number>;
  /** The mark the run gets; null leaves it as it is. */
  details: RunDetails | null;
  /** The good lines that land now. */
  land: AllocationLine[];
}

/**
 * Settles a run by its clearing outcome (M2c spec 4): `lines` are the lines its parts land on,
 * `known` the rejects known before the clear, the printer's exclusions among them, and `skipped` the
 * parts the printer skipped, which numbers never go below (`rejectsWithSkipped`). A plain clear and
 * a repeat land what the known rejects leave; "all rejected" rejects every part; "some rejected"
 * lands nothing and waits for the numbers, while its parts keep counting as running work; numbers
 * are the full count, exclusions included, and replace the known rejects; the rest lands. Rejects
 * never exceed what the lines make.
 *
 * The `rejects` returned are what the run keeps: after the settle they hold the full count of each
 * part, the exclusions at the moment of the clear among them, and readers use them alone. Before
 * the settle exclusions live only in the run's excluded objects. The settle takes nothing back, so
 * the run starts with no `rejectsUntaken`; see `rejectChange` for how they come to be.
 */
export function settlement(
  lines: AllocationLine[],
  outcome: ClearOutcome,
  known: Record<string, number>,
  skipped: Record<string, number> = {},
): Settlement {
  if (outcome === 'all_rejected') {
    return { rejects: partCounts(lines), details: null, land: [] };
  }
  if (outcome === 'some_rejected') {
    const details = lines.length > 0 ? 'needs_details' : null;
    return { rejects: withinYield(lines, known), details, land: [] };
  }
  const rejects = withinYield(
    lines,
    typeof outcome === 'object' ? rejectsWithSkipped(outcome.rejects, skipped) : known,
  );
  return { rejects, details: null, land: goodLines(lines, rejects) };
}

/**
 * The lines of a run that still count as parts on their way (R6): the allocation minus the parts the
 * printer skipped. A run counts while `runCountsAsRunning` says so, or while it is settled and still
 * waits for the numbers of its rejects.
 */
export function runningLines(
  run: Pick<PrintRun, 'allocation' | 'state' | 'outcome' | 'settledAt' | 'details'>,
  excluded: Record<string, number>,
): AllocationLine[] {
  const waitsForDetails =
    run.state === 'ended' && run.settledAt !== null && run.details === 'needs_details';
  if (!runCountsAsRunning(run) && !waitsForDetails) return [];
  return goodLines(run.allocation, excluded);
}

/**
 * Spreads rejected parts over the runs that made them, in proportion to what each yielded: each run
 * gets the floor of its share, the rest goes one by one to the largest remainder, the oldest run first
 * on a tie, and no run gets more than it yielded.
 */
export function spreadRejects(
  runs: Array<{ id: string; createdAt: Date; count: number }>,
  rejected: number,
): Record<string, number> {
  if (!Number.isInteger(rejected) || rejected < 0) throw new RecountError('invalid_count');
  const total = runs.reduce((sum, { count }) => sum + count, 0);
  if (rejected > total) throw new RecountError('too_many');
  const shares = runs
    .map((run) => {
      const share = total === 0 ? 0 : rejected * run.count;
      return {
        ...run,
        rejects: total === 0 ? 0 : Math.floor(share / total),
        remainder: total === 0 ? 0 : share % total,
      };
    })
    .sort(
      (a, b) =>
        b.remainder - a.remainder ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    );
  let left = rejected - shares.reduce((sum, { rejects }) => sum + rejects, 0);
  for (const share of shares) {
    if (left <= 0) break;
    if (share.rejects >= share.count) continue;
    share.rejects += 1;
    left -= 1;
  }
  return Object.fromEntries(shares.map(({ id, rejects }) => [id, rejects]));
}
