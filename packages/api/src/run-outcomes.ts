import {
  type AllocationLine,
  type Clock,
  callSafely,
  type FarmHooks,
  type FarmRuntime,
  filamentKey,
  forgiveUntaken,
  goodLines,
  landingLines,
  type PrintRun,
  partCounts,
  RecountError,
  rejectChange,
  rejectsWithSkipped,
  runFilaments,
  spreadRejects,
} from '@plastic-barrel/core';
import type {
  PlateRepository,
  PrintRunRepository,
  StockRepository,
  Touched,
} from '@plastic-barrel/db';
import { announceTouched } from './order-events.ts';

export type RunOutcomeProblem =
  | 'not_found'
  | 'run_not_settled'
  | 'run_delivered_nothing'
  | 'reject_above_yield'
  | 'reject_below_skipped'
  | 'no_details_mark'
  | 'run_has_no_details'
  | 'recount_row_invalid';

/** A change of a run's outcome that was refused before anything changed. */
export class RunOutcomeError extends Error {
  readonly code: RunOutcomeProblem;
  readonly status: 400 | 404 | 409;

  constructor(code: RunOutcomeProblem, status: 400 | 404 | 409, message: string) {
    super(message);
    this.name = 'RunOutcomeError';
    this.code = code;
    this.status = status;
  }
}

export interface RunOutcomesDeps {
  farm: FarmRuntime;
  hooks: FarmHooks;
  runs: PrintRunRepository;
  stock: StockRepository;
  plates: PlateRepository;
  clock: Clock;
  onHookError: (error: unknown, tap: string) => void;
}

/** What a change did to the stock book, and which of the run's orders it touches. */
interface Written {
  touched: Touched[];
  lines: AllocationLine[];
}

/** What a person counted for one part and filament of a pile: the rejected parts or the good ones. */
export interface RecountRow {
  partId: string;
  filamentKey: string;
  rejected?: number;
  good?: number;
}

/** What a recount asks for: the ticked runs, the counted rows, and whether to only look. */
export interface RecountRequest {
  runIds: string[];
  rows: RecountRow[];
  preview: boolean;
}

/** What the ticked runs yield and what each run gets of the rejects. */
export interface RecountResult {
  rows: Array<{ partId: string; filamentKey: string; printed: number }>;
  spread: Record<string, Record<string, number>>;
}

/** The transaction a change of one or more runs is written in. */
type Trx = NonNullable<Parameters<PrintRunRepository['setRejects']>[2]>;

/** How many of each part the printer skipped on a run, by part id. */
type Skipped = Record<string, number>;

type Decide = (
  run: PrintRun,
  lines: AllocationLine[],
  skipped: Skipped,
  write: (change: {
    rejects: Record<string, number>;
    land: AllocationLine[];
    takeBack: Record<string, number>;
    /** Rejects that took no parts out of stock and are now cancelled, by part id. */
    forgiven?: Record<string, number>;
  }) => Promise<void>,
) => Promise<void>;

/** The parts of one filament set the ticked runs yield, and the runs that yield them. */
interface PileRow {
  partId: string;
  filamentKey: string;
  printed: number;
  runs: Array<{ id: string; createdAt: Date; count: number }>;
}

function invalidRow(row: { partId: string; filamentKey: string }, why: string): RunOutcomeError {
  return new RunOutcomeError(
    'recount_row_invalid',
    400,
    `Row for part ${row.partId} (filament ${row.filamentKey}): ${why}; nothing was changed.`,
  );
}

/**
 * Changes what a settled run delivered (M2c spec 4): its rejects after the clear, and the details a
 * run waits for. Every change locks the run row first and the stock book second (the order the
 * settle uses), reads the rejects it changes from under the lock and writes the run and the stock
 * in one transaction, so two changes of one run take turns and a part lands or leaves once.
 */
export class RunOutcomes {
  readonly #deps: RunOutcomesDeps;

  constructor(deps: RunOutcomesDeps) {
    this.#deps = deps;
  }

  /**
   * Gives the run these rejects, the full count of each part (the skipped objects of the clear
   * among them), and clears its mark. A run that waited for details lands its good lines now; any
   * other settled run lands what it rejects less and takes back what it rejects more, from the
   * lots it printed, never from boxed parts, and remembers the rejects whose parts it did not find
   * (`PrintRun.rejectsUntaken`) so a later drop of the rejects does not land those parts again.
   * Refuses a run not settled yet (`run_not_settled`), a cancelled or failed one
   * (`run_delivered_nothing`) and more rejects of a part than it made (`reject_above_yield`).
   */
  async changeRejects(
    runId: string,
    rejects: Record<string, number>,
    by: string | null,
  ): Promise<PrintRun> {
    return this.#change(runId, by, this.#giveRejects(rejects));
  }

  /**
   * Spreads the rejects a person counted in a pile over the ticked runs (M2c spec 4.3). A row is a
   * part in one filament set: the person enters the rejected count or the good one (`good` makes
   * `rejected` the printed count less it), no row means no rejects of that part, and each run gets a
   * share in proportion to what it yielded (`spreadRejects`). Every ticked run must wait for details
   * (`run_has_no_details` otherwise); a row naming a part or filament no ticked run yields, a count
   * above what was printed and a row twice are refused (`recount_row_invalid`). The runs are locked
   * in id order, then each is written the way a change of its rejects is, all in one transaction, and
   * every ticked run loses its mark. A preview does the same sums and writes nothing.
   */
  async recount(request: RecountRequest, by: string | null): Promise<RecountResult> {
    const { runs, plates } = this.#deps;
    const ids = [...new Set(request.runIds)];
    const done: Array<{ run: PrintRun; written: Written }> = [];
    const result = await runs.lockedMany(ids, async (found, trx) => {
      if (found.length !== ids.length) throw new RunOutcomeError('not_found', 404, 'No such run');
      for (const run of found) {
        this.#check(run, false);
        if (run.details === null) {
          throw new RunOutcomeError(
            'run_has_no_details',
            409,
            'A ticked run waits for no details, so it cannot take part in a recount',
          );
        }
      }
      const skippedOf = await runs.excludedParts(found, trx);
      const pile = await this.#pile(found, plates, skippedOf, trx);
      const asked = this.#asked(pile, request.rows);
      const shares = new Map<string, Record<string, number>>(found.map((run) => [run.id, {}]));
      for (const row of pile) {
        const rejected = asked.get(rowKey(row)) ?? 0;
        let spread: Record<string, number>;
        try {
          spread = spreadRejects(row.runs, rejected);
        } catch (error) {
          if (error instanceof RecountError) throw invalidRow(row, error.message);
          throw error;
        }
        for (const [runId, count] of Object.entries(spread)) {
          const share = shares.get(runId);
          if (share !== undefined) share[row.partId] = count;
        }
      }
      const answer: RecountResult = {
        rows: pile.map(({ partId, filamentKey: key, printed }) => ({
          partId,
          filamentKey: key,
          printed,
        })),
        spread: Object.fromEntries(shares),
      };
      if (request.preview) return answer;
      for (const run of found) {
        // A recount replaces the number of the parts the run yields and leaves its other parts alone.
        // What the printer skipped stays rejected: the share is on top of it.
        const skipped = skippedOf.get(run.id) ?? {};
        const rejects = { ...run.rejects };
        for (const [partId, count] of Object.entries(shares.get(run.id) ?? {})) {
          const total = (skipped[partId] ?? 0) + count;
          if (total > 0) rejects[partId] = total;
          else delete rejects[partId];
        }
        const written: Written = { touched: [], lines: [] };
        await this.#apply(run, trx, by, this.#giveRejects(rejects), written);
        done.push({ run, written });
      }
      return answer;
    });
    await this.#finish(done);
    return result;
  }

  /**
   * The parts and filament sets the runs printed, with who printed how many, in a stable order. A
   * run printed what it yielded less the parts its printer skipped, so those are not in the pile.
   */
  async #pile(
    found: PrintRun[],
    plates: PlateRepository,
    skippedOf: Map<string, Skipped>,
    trx: Trx,
  ): Promise<PileRow[]> {
    const rows = new Map<string, PileRow>();
    for (const run of found) {
      const version = run.versionId === null ? null : await plates.version(run.versionId, trx);
      const filaments = runFilaments(run, version?.roles ?? []);
      const skipped = skippedOf.get(run.id) ?? {};
      for (const [partId, yielded] of Object.entries(partCounts(landingLines(run)))) {
        const count = yielded - (skipped[partId] ?? 0);
        if (count <= 0) continue;
        const key = filamentKey(filaments[partId]);
        const row = rows.get(rowKey({ partId, filamentKey: key })) ?? {
          partId,
          filamentKey: key,
          printed: 0,
          runs: [],
        };
        row.printed += count;
        row.runs.push({ id: run.id, createdAt: run.createdAt, count });
        rows.set(rowKey(row), row);
      }
    }
    return [...rows.values()].sort(
      (a, b) => a.partId.localeCompare(b.partId) || a.filamentKey.localeCompare(b.filamentKey),
    );
  }

  /** The rejected count of each row the person sent, checked against what the pile printed. */
  #asked(pile: PileRow[], rows: RecountRow[]): Map<string, number> {
    const printed = new Map(pile.map((row) => [rowKey(row), row.printed]));
    const asked = new Map<string, number>();
    for (const row of rows) {
      const key = rowKey(row);
      const total = printed.get(key);
      if (total === undefined)
        throw invalidRow(row, 'no ticked run yields this part in this filament');
      if (asked.has(key)) throw invalidRow(row, 'the row is given twice');
      const fromGood = row.good === undefined ? undefined : total - row.good;
      if (row.good !== undefined && row.good > total) {
        throw invalidRow(row, `${row.good} good parts counted but only ${total} were printed`);
      }
      if (fromGood !== undefined && row.rejected !== undefined && row.rejected !== fromGood) {
        throw invalidRow(row, 'the rejected and good counts do not agree');
      }
      const rejected = row.rejected ?? fromGood ?? 0;
      if (!Number.isInteger(rejected) || rejected < 0 || rejected > total) {
        throw invalidRow(row, `${rejected} rejected parts of ${total} printed is not possible`);
      }
      asked.set(key, rejected);
    }
    return asked;
  }

  /** Gives the run these full reject counts; see `changeRejects`. */
  #giveRejects(rejects: Record<string, number>): Decide {
    return async (run, lines, skipped, write) => {
      const made = partCounts(lines);
      const over = Object.entries(rejects).some(([partId, count]) => count > (made[partId] ?? 0));
      if (over) {
        throw new RunOutcomeError(
          'reject_above_yield',
          400,
          'More parts rejected than the run made; nothing was changed.',
        );
      }
      const floored = rejectsWithSkipped(rejects, skipped);
      for (const [partId, count] of Object.entries(floored)) {
        if (count > (rejects[partId] ?? 0)) {
          throw new RunOutcomeError(
            'reject_below_skipped',
            400,
            `Part ${partId}: ${rejects[partId] ?? 0} rejected but the printer skipped ${count}; nothing was changed.`,
          );
        }
      }
      const after = Object.fromEntries(Object.entries(rejects).filter(([, count]) => count > 0));
      if (run.details === 'needs_details') {
        // It landed nothing at the clear: all its good lines land now.
        await write({ rejects: after, land: goodLines(lines, after), takeBack: {} });
        return;
      }
      // Rejects that took nothing back (the parts were boxed) cancel first, so those parts do not
      // land a second time (spec 4.1).
      const change = rejectChange(lines, run.rejects, after);
      const { land, forgiven } = forgiveUntaken(change.land, run.rejectsUntaken);
      await write({ rejects: after, land, takeBack: change.takeBack, forgiven });
    };
  }

  /**
   * Says the rejects are right as they are: a run that waited for details keeps the rejects it has
   * (usually none) and lands its good lines; a run whose recovered rejects wait for a check only
   * loses the mark, its parts having landed. Refuses a run with no mark (`no_details_mark`).
   */
  async allGood(runId: string, by: string | null): Promise<PrintRun> {
    return this.#change(
      runId,
      by,
      async (run, lines, _skipped, write) => {
        if (run.details === 'needs_details') {
          await write({
            rejects: run.rejects,
            land: goodLines(lines, run.rejects),
            takeBack: {},
          });
        } else {
          await write({ rejects: run.rejects, land: [], takeBack: {} });
        }
      },
      true,
    );
  }

  async #change(
    runId: string,
    by: string | null,
    decide: Decide,
    needsMark = false,
  ): Promise<PrintRun> {
    const { runs } = this.#deps;
    const written: Written = { touched: [], lines: [] };
    const changed = await runs.locked(runId, async (run, trx) => {
      this.#check(run, needsMark);
      await this.#apply(run, trx, by, decide, written);
      return run;
    });
    if (changed === null) throw new RunOutcomeError('not_found', 404, 'No such run');
    await this.#finish([{ run: changed, written }]);
    const after = await runs.get(changed.id);
    if (after === null) throw new RunOutcomeError('not_found', 404, 'No such run');
    return after;
  }

  /** Writes one locked run and its stock inside the caller's transaction. */
  async #apply(
    run: PrintRun,
    trx: Trx,
    by: string | null,
    decide: Decide,
    written: Written,
  ): Promise<void> {
    const { runs, stock, plates } = this.#deps;
    const lines = landingLines(run);
    written.lines = lines;
    const skipped = (await runs.excludedParts([run], trx)).get(run.id) ?? {};
    await decide(run, lines, skipped, async ({ rejects, land, takeBack, forgiven = {} }) => {
      // The run first, so the book's settle reads the new rejects and no mark.
      await runs.setRejects(run.id, rejects, trx);
      await runs.setDetails(run.id, null, trx);
      const actor = { userId: by };
      // What the run remembers as rejected without taking parts: the forgiven ones go, and the parts
      // the stock could not find stay on the run (spec 4.1).
      const untaken = { ...run.rejectsUntaken };
      for (const [partId, count] of Object.entries(forgiven))
        untaken[partId] = (untaken[partId] ?? 0) - count;
      for (const [partId, count] of Object.entries(takeBack)) {
        const back = await stock.takeBack({ runId: run.id, partId, count }, actor, trx);
        written.touched.push(back);
        untaken[partId] = (untaken[partId] ?? 0) + (count - back.taken);
      }
      const kept = Object.fromEntries(Object.entries(untaken).filter(([, count]) => count > 0));
      if (JSON.stringify(kept) !== JSON.stringify(run.rejectsUntaken)) {
        await runs.setRejectsUntaken(run.id, kept, trx);
      }
      if (land.length > 0) {
        const version = run.versionId === null ? null : await plates.version(run.versionId, trx);
        written.touched.push(
          await stock.recordGoodParts(
            { runId: run.id, lines: land, filaments: runFilaments(run, version?.roles ?? []) },
            actor,
            trx,
          ),
        );
      }
    });
  }

  /** After the commit: tells the orders and stock, closes the notice of finished printers, and says the runs changed. */
  async #finish(done: Array<{ run: PrintRun; written: Written }>): Promise<void> {
    const { runs, hooks, farm, onHookError } = this.#deps;
    const orderIds = new Set<string>();
    const partIds = new Set<string>();
    for (const { written } of done) {
      for (const touched of written.touched) {
        for (const id of touched.orderIds) orderIds.add(id);
        for (const id of touched.partIds) partIds.add(id);
      }
      // A run that waited for details counted as running work for its orders until now.
      for (const line of written.lines) if (line.orderId !== null) orderIds.add(line.orderId);
    }
    await announceTouched(hooks, { orderIds: [...orderIds], partIds: [...partIds] }, onHookError);
    const printers = new Set<string>();
    for (const { run } of done) {
      if (run.details === 'needs_details' && run.printerId !== null) printers.add(run.printerId);
    }
    for (const printerId of printers) {
      if ((await runs.countWithDetails({ printerId, details: 'needs_details' })) === 0) {
        await farm.closeAbout('run_needs_details', printerId, 'details_entered');
      }
    }
    for (const { run } of done) {
      await callSafely(hooks.runChanged, { runId: run.id, printerId: run.printerId }, onHookError);
    }
  }

  #check(run: PrintRun, needsMark: boolean): void {
    if (needsMark) {
      if (run.details === null) {
        throw new RunOutcomeError('no_details_mark', 409, 'The run waits for no details');
      }
      return;
    }
    if (run.state !== 'ended' || run.settledAt === null) {
      throw new RunOutcomeError(
        'run_not_settled',
        409,
        'The run has not been settled yet: clear its plate first',
      );
    }
    if (run.outcome !== 'complete') {
      throw new RunOutcomeError(
        'run_delivered_nothing',
        409,
        'The run was cancelled or failed and delivered no parts',
      );
    }
  }
}

/** A row of the pile as one map key. */
function rowKey(row: { partId: string; filamentKey: string }): string {
  return JSON.stringify([row.partId, row.filamentKey]);
}
