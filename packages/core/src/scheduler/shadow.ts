import type { LoggedDecision, PersonPick } from './loop.ts';

/** A print that began on a printer, as the shadow comparison needs it. */
export interface ShadowStart {
  printerId: string;
  /** When the run opened: the moment the start was asked for. */
  at: Date;
  /** Null for an external file the catalog does not know. */
  plateId: string | null;
}

/**
 * For each start, the printer's last logged decision at or before the moment of the start, or null
 * without one. Starts come back oldest first.
 */
export function lastDecisionBefore<S extends ShadowStart>(
  starts: readonly S[],
  entries: readonly LoggedDecision[],
): Array<{ start: S; decision: LoggedDecision | null }> {
  const byPrinter = byPrinterOldestFirst(entries);
  return [...starts]
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .map((start) => ({
      start,
      decision:
        (byPrinter.get(start.printerId) ?? [])
          .filter((entry) => entry.decidedAt.getTime() <= start.at.getTime())
          .at(-1) ?? null,
    }));
}

/**
 * How what people did compares with a decision of the scheduler in shadow mode (M3 plan Task 7.6a):
 * `same` and `other` for the plate a person started against the plate the scheduler chose,
 * `would_wait` for a start where the scheduler would have let the printer wait, and
 * `nothing_started` for a plate the scheduler would have started where nobody started anything.
 */
export type ShadowMatch = 'same' | 'other' | 'would_wait' | 'nothing_started';

export interface ShadowRow<S extends ShadowStart> {
  /** The scheduler's decision: a start or a wait, made in shadow mode. */
  decision: LoggedDecision;
  /** The start that followed it; null for `nothing_started`. */
  start: S | null;
  match: ShadowMatch;
  /** People's picks on the printer while the scheduler wanted this, oldest first. */
  picks: PersonPick[];
}

/** A decision the comparison weighs: a start or a wait the scheduler made in shadow mode. */
function compared(entry: LoggedDecision): boolean {
  return entry.mode === 'shadow' && (entry.kind === 'start' || entry.kind === 'wait');
}

/**
 * Pairs each decision the scheduler made in shadow mode with the start that followed it, for the
 * shadow comparison of a printer. A start belongs to the printer's last decision at or before it,
 * as in `lastDecisionBefore`. A start decision that no start followed counts as `nothing_started`
 * once the printer's next entry leaves it out (it went offline, the mode changed, and so on). Left
 * out: a decision that a newer start or wait replaced before anyone started, the printer's current
 * decision while nobody has started anything yet, and a wait that nobody overrode. A row's picks
 * are those from the first of the decisions it stands for (the replaced ones included) up to its
 * start, or up to the entry that closed it. Rows come back oldest first.
 */
export function shadowComparison<S extends ShadowStart>(
  entries: readonly LoggedDecision[],
  starts: readonly S[],
  picks: readonly PersonPick[] = [],
): Array<ShadowRow<S>> {
  const startOf = new Map<LoggedDecision, S>();
  for (const { start, decision } of lastDecisionBefore(starts, entries)) {
    if (decision !== null && !startOf.has(decision)) startOf.set(decision, start);
  }
  const picksBetween = (printerId: string, from: Date, to: Date) =>
    picks
      .filter(
        (pick) =>
          pick.printerId === printerId &&
          pick.pickedAt.getTime() >= from.getTime() &&
          pick.pickedAt.getTime() <= to.getTime(),
      )
      .sort((a, b) => a.pickedAt.getTime() - b.pickedAt.getTime());
  const rows: Array<ShadowRow<S>> = [];
  for (const list of byPrinterOldestFirst(entries).values()) {
    // The first decision of a run of decisions that replaced each other with nothing started.
    let since: Date | null = null;
    list.forEach((entry, index) => {
      if (!compared(entry)) {
        since = null;
        return;
      }
      since ??= entry.decidedAt;
      const start = startOf.get(entry);
      if (start !== undefined) {
        const match =
          entry.kind === 'wait'
            ? 'would_wait'
            : entry.plateId !== null && entry.plateId === start.plateId
              ? 'same'
              : 'other';
        rows.push({
          decision: entry,
          start,
          match,
          picks: picksBetween(entry.printerId, since, start.at),
        });
        since = null;
        return;
      }
      const next = list[index + 1];
      // Still current, or replaced by a newer decision: the row comes from a later entry.
      if (next === undefined || compared(next)) return;
      if (entry.kind === 'start') {
        rows.push({
          decision: entry,
          start: null,
          match: 'nothing_started',
          picks: picksBetween(entry.printerId, since, next.decidedAt),
        });
      }
      since = null;
    });
  }
  return rows.sort((a, b) => a.decision.decidedAt.getTime() - b.decision.decidedAt.getTime());
}

function byPrinterOldestFirst(entries: readonly LoggedDecision[]): Map<string, LoggedDecision[]> {
  const byPrinter = new Map<string, LoggedDecision[]>();
  for (const entry of [...entries].sort((a, b) => a.decidedAt.getTime() - b.decidedAt.getTime())) {
    const list = byPrinter.get(entry.printerId) ?? [];
    list.push(entry);
    byPrinter.set(entry.printerId, list);
  }
  return byPrinter;
}
