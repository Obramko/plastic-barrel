/** The reasons a new farm starts with, in order; the web app translates them by these keys. */
export const REJECT_REASON_KEYS = [
  'off_bed',
  'stringing',
  'layer_shift',
  'wrong_colour',
  'other',
] as const;
export type RejectReasonKey = (typeof REJECT_REASON_KEYS)[number];

/** Why the parts of a print were rejected: one entry of the farm's list (reject reasons spec 2). */
export interface RejectReason {
  id: string;
  /** Which of the reasons a farm starts with it is; null for one the farm added. */
  key: RejectReasonKey | null;
  /** The name a person gave it; null shows the translated name of `key`. */
  name: string | null;
  /** Taken off the list: no longer offered, kept for the prints that have it. */
  archived: boolean;
}

/** One print that ended complete and was cleared, as the reject statistics count it. */
export interface RejectRun {
  printerId: string | null;
  /** The plate it printed; null for a print without one. */
  plateId: string | null;
  /** Every Spoolman filament it printed with; empty when the farm knows none. */
  filamentIds: string[];
  made: number;
  rejected: number;
  reasonId: string | null;
}

export interface RejectCounts {
  prints: number;
  rejectedPrints: number;
  parts: number;
  rejected: number;
}

/** How many prints with rejects had a reason, and their rejected parts; null for no reason given. */
export interface RejectReasonCount {
  reasonId: string | null;
  prints: number;
  rejected: number;
}

/** The rejects of one printer, plate or filament. */
export interface RejectGroup extends RejectCounts {
  id: string;
  reasons: RejectReasonCount[];
}

export interface RejectStats extends RejectCounts {
  reasons: RejectReasonCount[];
  printers: RejectGroup[];
  plates: RejectGroup[];
  filaments: RejectGroup[];
}

function counts(runs: readonly RejectRun[]): RejectCounts {
  return {
    prints: runs.length,
    rejectedPrints: runs.filter((run) => run.rejected > 0).length,
    parts: runs.reduce((sum, run) => sum + run.made, 0),
    rejected: runs.reduce((sum, run) => sum + run.rejected, 0),
  };
}

/** The reasons of these runs' rejects, the most frequent first and "no reason" last. */
function reasonsOf(runs: readonly RejectRun[]): RejectReasonCount[] {
  const byReason = new Map<string | null, RejectReasonCount>();
  for (const { reasonId, rejected } of runs) {
    if (rejected === 0) continue;
    const count = byReason.get(reasonId) ?? { reasonId, prints: 0, rejected: 0 };
    count.prints += 1;
    count.rejected += rejected;
    byReason.set(reasonId, count);
  }
  return [...byReason.values()].sort(
    (a, b) =>
      Number(a.reasonId === null) - Number(b.reasonId === null) ||
      b.prints - a.prints ||
      b.rejected - a.rejected ||
      String(a.reasonId).localeCompare(String(b.reasonId)),
  );
}

/** Groups with rejects only: the most rejected parts first, then the largest share. */
function groupsOf(
  runs: readonly RejectRun[],
  idsOf: (run: RejectRun) => readonly string[],
): RejectGroup[] {
  const byId = new Map<string, RejectRun[]>();
  for (const run of runs) {
    for (const id of new Set(idsOf(run))) byId.set(id, [...(byId.get(id) ?? []), run]);
  }
  return [...byId]
    .map(([id, own]) => ({ id, ...counts(own), reasons: reasonsOf(own) }))
    .filter((group) => group.rejected > 0)
    .sort(
      (a, b) =>
        b.rejected - a.rejected ||
        b.rejected / b.parts - a.rejected / a.parts ||
        a.id.localeCompare(b.id),
    );
}

const one = (id: string | null): string[] => (id === null ? [] : [id]);

/**
 * Counts rejects in all and per printer, plate and filament (reject reasons spec 6). A print of
 * several filaments counts for each of them and once in the totals.
 */
export function rejectStats(runs: readonly RejectRun[]): RejectStats {
  return {
    ...counts(runs),
    reasons: reasonsOf(runs),
    printers: groupsOf(runs, (run) => one(run.printerId)),
    plates: groupsOf(runs, (run) => one(run.plateId)),
    filaments: groupsOf(runs, (run) => run.filamentIds),
  };
}
