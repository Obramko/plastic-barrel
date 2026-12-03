import { type AllocationLine, type PrintRun, yieldLines } from './run.ts';

/**
 * What a person says about the parts on a plate when they clear it (M2c spec). `good` and `repeat`
 * need no numbers; `rejects` names how many of each part failed, by part id. `repair_all_rejected`
 * rejects every part, as `all_rejected` does, and sends the printer to repair in the same step
 * (clear-to-repair spec 5).
 */
export type ClearOutcome =
  | 'good'
  | 'all_rejected'
  | 'repair_all_rejected'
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
 * The lines of the parts a run made: its allocation, or its yields for a print started from the
 * printer (M2b R29); none for a run without a version, which knows no parts.
 */
export function madeLines(
  run: Pick<PrintRun, 'versionId' | 'source' | 'yields' | 'allocation'>,
): AllocationLine[] {
  if (run.versionId === null) return [];
  return run.source === 'printer' ? yieldLines(run.yields) : run.allocation;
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
}

/**
 * Settles a run by its clearing outcome (M2c spec 4): `lines` are the lines of the parts it made,
 * `known` the rejects known before the clear, the printer's exclusions among them, and `skipped` the
 * parts the printer skipped, which numbers never go below (`rejectsWithSkipped`). A plain clear and
 * a repeat keep the known rejects; "all rejected" rejects every part; "some rejected" waits for the
 * numbers; "repair, all rejected" settles as "all rejected"; numbers are the full count, exclusions included, and replace the known rejects. Rejects
 * never exceed what the lines make.
 *
 * The `rejects` returned are what the run keeps: after the settle they hold the full count of each
 * part, the exclusions at the moment of the clear among them, and readers use them alone. Before
 * the settle exclusions live only in the run's excluded objects.
 */
export function settlement(
  lines: AllocationLine[],
  outcome: ClearOutcome,
  known: Record<string, number>,
  skipped: Record<string, number> = {},
): Settlement {
  if (outcome === 'all_rejected' || outcome === 'repair_all_rejected')
    return { rejects: partCounts(lines), details: null };
  if (outcome === 'some_rejected') {
    const details = lines.length > 0 ? 'needs_details' : null;
    return { rejects: withinYield(lines, known), details };
  }
  const rejects = withinYield(
    lines,
    typeof outcome === 'object' ? rejectsWithSkipped(outcome.rejects, skipped) : known,
  );
  return { rejects, details: null };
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
