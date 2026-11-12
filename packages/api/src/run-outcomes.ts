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
  type OrderBook,
  orderAccepts,
  type PlateVersion,
  type PrintRun,
  partCounts,
  proposeAllocation,
  RecountError,
  rejectChange,
  rejectsWithSkipped,
  remaining,
  rolesAtPause,
  runFilaments,
  spreadRejects,
} from '@plastic-barrel/core';
import type {
  OrderBookStore,
  PartRepository,
  PlateRepository,
  PrinterFileRepository,
  PrintRunRepository,
  StockRepository,
  StoredPlateVersion,
  Touched,
} from '@plastic-barrel/db';
import { announceTouched } from './order-events.ts';
import { nameSimilarity } from './plate-names.ts';

export type RunOutcomeProblem =
  | 'not_found'
  | 'run_not_settled'
  | 'run_delivered_nothing'
  | 'reject_above_yield'
  | 'reject_below_skipped'
  | 'no_details_mark'
  | 'run_has_no_details'
  | 'recount_row_invalid'
  | 'run_has_version'
  | 'run_not_external'
  | 'run_not_ended'
  | 'run_not_same_file'
  | 'allocation_invalid'
  | 'version_not_found'
  | 'plate_profile_mismatch';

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
  parts: PartRepository;
  bookStore: OrderBookStore;
  printerFiles: PrinterFileRepository;
  clock: Clock;
  onHookError: (error: unknown, tap: string) => void;
}

/** An allocation line with the names a screen shows beside its ids. */
export interface NamedLine extends AllocationLine {
  orderName: string | null;
  batchNumber: number | null;
  partName: string;
}

/** A plate a run can be bound to, with its versions newest first. */
export interface BindPlate {
  id: string;
  name: string;
  /** How near the plate's name is to the run's file name, 0 to 1. */
  similarity: number;
  latestVersionId: string;
  versions: Array<{
    id: string;
    number: number;
    durationS: number | null;
    /** The print time from the version's finished prints; null without one (scheduler spec 17.7). */
    historyS: number | null;
    parts: Array<{ partId: string; partName: string; count: number }>;
  }>;
}

/** What a person needs to bind an external run: the plates, a proposal, the open batches and the runs of the same file. */
export interface BindOptions {
  run: PrintRun;
  plates: BindPlate[];
  proposal: { versionId: string; allocation: NamedLine[] } | null;
  batches: Array<{
    orderId: string;
    orderName: string;
    batchId: string;
    batchNumber: number;
    partId: string;
    partName: string;
    remaining: number;
    accepted: boolean;
  }>;
  sameFile: PrintRun[];
}

/** What binding asks for: the version, a person's allocation and rejects for the first run, and the runs of the same file bound with it. */
export interface BindRequest {
  versionId: string;
  allocation?: AllocationLine[];
  rejects?: Record<string, number>;
  alsoRunIds?: string[];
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

  /**
   * What a person needs to bind an external run to a plate (M2c spec 9.1): the plates of the
   * printer's profile with the nearest name to the run's file first, each with its versions newest
   * first and the parts they print; the allocation a manual start would propose for `versionId`
   * (the nearest plate's latest version when it is null) with the open batches that could take the
   * parts; and the other external runs of the same file on the printer that have ended and have no
   * version. Refuses an unknown run (404), a run that is not external (`run_not_external`) or has a
   * version (`run_has_version`), and an unknown version (404 `version_not_found`).
   */
  async bindOptions(runId: string, versionId: string | null): Promise<BindOptions> {
    const { runs, plates, parts, bookStore, farm } = this.#deps;
    const run = await runs.get(runId);
    if (run === null) throw new RunOutcomeError('not_found', 404, 'No such run');
    this.#checkBindable(run);
    const profileId = run.printerId === null ? null : (farm.view(run.printerId)?.profileId ?? null);
    const partNames = new Map((await parts.list()).map((part) => [part.id, part.name]));
    const file = run.path ?? '';
    const ranked = (await plates.list({ archived: false }))
      .filter((plate) => plate.printerProfileId === profileId && plate.versions.length > 0)
      .map((plate) => ({ plate, similarity: nameSimilarity(file, plate.name) }))
      .sort((a, b) => b.similarity - a.similarity || a.plate.name.localeCompare(b.plate.name));
    const options: BindPlate[] = ranked.flatMap(({ plate, similarity }) => {
      const versions = [...plate.versions].sort((a, b) => b.number - a.number);
      const latest = versions[0];
      if (latest === undefined) return [];
      return [
        {
          id: plate.id,
          name: plate.name,
          similarity,
          latestVersionId: latest.id,
          versions: versions.map((version) => ({
            id: version.id,
            number: version.number,
            durationS: version.durationS,
            historyS: version.historyS ?? null,
            parts: Object.entries(version.yields).map(([partId, count]) => ({
              partId,
              partName: partNames.get(partId) ?? '',
              count,
            })),
          })),
        },
      ];
    });
    const chosen = versionId ?? options[0]?.latestVersionId ?? null;
    const version = chosen === null ? null : await plates.version(chosen);
    if (version === null && versionId !== null) {
      throw new RunOutcomeError('version_not_found', 404, 'No such plate version');
    }
    const book = await bookStore.read();
    const open = book.batches.filter((batch) => batch.state === 'open').map((batch) => batch.id);
    const running = await runs.forBatches(open);
    const proposal =
      version === null
        ? null
        : {
            versionId: version.id,
            allocation: this.#named(book, partNames, this.#propose(run, version, book, running)),
          };
    const batches = book.batches.flatMap((batch) => {
      const order = book.orders.find((candidate) => candidate.id === batch.orderId);
      if (version === null || batch.state !== 'open' || order?.state !== 'active') return [];
      const filaments = runFilaments(run, version.roles);
      const undecided = rolesAtPause(version.slots, version.roles);
      return Object.keys(version.yields).flatMap((partId) => {
        const left = remaining(book, running, batch.id, partId);
        if (left <= 0) return [];
        return [
          {
            orderId: order.id,
            orderName: order.name,
            batchId: batch.id,
            batchNumber: batch.number,
            partId,
            partName: partNames.get(partId) ?? '',
            remaining: left,
            accepted: orderAccepts(
              book,
              order.id,
              partId,
              filaments[partId] ?? {},
              undecided[partId] ?? [],
            ),
          },
        ];
      });
    });
    return { run, plates: options, proposal, batches, sameFile: await runs.sameFile(runId) };
  }

  /**
   * Binds an external run to a plate version (M2c spec 9.1): the run gets the version, its yields
   * and an allocation, the one given or the one a manual start would propose, and the parts follow
   * the run's state. A run whose plate was cleared already lands its good parts now, the
   * allocation less `rejects` (the last line loses its parts first, and the parts the printer
   * skipped count as rejects); one that still waits for a clear, or still prints, keeps the rejects
   * and lands at the clear like any run. The runs of `alsoRunIds`, which must be ended external runs of
   * the same file on the same printer, are bound to the same version with an allocation each,
   * proposed in turn; their parts land as good with the mark `check_rejects`, since nobody counted
   * their rejects (spec 8.1). All of it is one transaction. The binding is remembered as a
   * `printer_files` row with the origin `bound`, so the next print of the file, while it keeps its
   * size and time, is a `printer` run of this version.
   *
   * Refuses a version of a plate for another printer profile than the run's printer
   * (`plate_profile_mismatch`), a run that is not external (`run_not_external`) or has a version (`run_has_version`),
   * a run of another file or printer in `alsoRunIds` (`run_not_same_file`), one that is still
   * running (`run_not_ended`), an allocation that does not give each part exactly what the version
   * yields (`allocation_invalid`), more rejects of a part than it yields (`reject_above_yield`) and
   * rejects for a run that delivered nothing (`run_delivered_nothing`). Nothing changes on a refusal.
   */
  async bind(runId: string, request: BindRequest, by: string | null): Promise<PrintRun> {
    const { runs, plates, bookStore } = this.#deps;
    const version = await plates.version(request.versionId);
    if (version === null)
      throw new RunOutcomeError('version_not_found', 404, 'No such plate version');
    const ids = [...new Set([runId, ...(request.alsoRunIds ?? [])])];
    const first = await runs.get(runId);
    if (first === null) throw new RunOutcomeError('not_found', 404, 'No such run');
    this.#checkBindable(first);
    await this.#checkProfile(first, version.plateId);
    const rest: PrintRun[] = [];
    for (const other of await Promise.all(ids.slice(1).map((id) => runs.get(id)))) {
      if (other === null) throw new RunOutcomeError('not_found', 404, 'No such run');
      this.#checkBindable(other);
      if (other.printerId !== first.printerId || other.path !== first.path) {
        throw new RunOutcomeError(
          'run_not_same_file',
          400,
          'A run bound along with this one must be of the same file on the same printer',
        );
      }
      if (other.state !== 'ended') {
        throw new RunOutcomeError(
          'run_not_ended',
          409,
          'A run that still prints cannot be bound along with another',
        );
      }
      rest.push(other);
    }
    rest.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    const book = await bookStore.read();
    const open = book.batches.filter((batch) => batch.state === 'open').map((batch) => batch.id);
    const running = await runs.forBatches(open);
    if (request.allocation !== undefined) this.#checkAllocation(request.allocation, version);
    const given = request.allocation;
    // Each proposal sees the parts the runs before it send to the batches.
    const plan = new Map<string, AllocationLine[]>();
    for (const run of [first, ...rest]) {
      const lines =
        run === first && given !== undefined ? given : this.#propose(run, version, book, running);
      plan.set(run.id, lines);
      for (const line of lines) {
        if (line.batchId === null) continue;
        const batch = running.get(line.batchId) ?? {};
        running.set(line.batchId, {
          ...batch,
          [line.partId]: (batch[line.partId] ?? 0) + line.count,
        });
      }
    }
    const done: Array<{ run: PrintRun; written: Written }> = [];
    await runs.lockedMany(ids, async (found, trx) => {
      if (found.length !== ids.length) throw new RunOutcomeError('not_found', 404, 'No such run');
      for (const run of found) this.#checkBindable(run);
      for (const id of ids) {
        const run = found.find((candidate) => candidate.id === id);
        if (run === undefined) continue;
        const written: Written = { touched: [], lines: [] };
        await this.#bindOne(
          run,
          version,
          plan.get(id) ?? [],
          id === runId ? (request.rejects ?? {}) : null,
          by,
          trx,
          written,
        );
        done.push({ run, written });
      }
    });
    await this.#remember(first, version);
    // The orders the new allocations count against hear of it too, though nothing landed.
    await this.#finish(done);
    const after = await runs.get(runId);
    if (after === null) throw new RunOutcomeError('not_found', 404, 'No such run');
    return after;
  }

  /**
   * A plate for another printer profile is not offered for the run (`bindOptions`), so a bind to
   * one is refused too: its parts and filaments are not what this printer made.
   */
  async #checkProfile(run: PrintRun, plateId: string): Promise<void> {
    const { farm, plates } = this.#deps;
    const view = run.printerId === null ? null : farm.view(run.printerId);
    if (view === null) return;
    const plate = await plates.get(plateId);
    if (plate !== null && plate.printerProfileId !== view.profileId) {
      throw new RunOutcomeError(
        'plate_profile_mismatch',
        409,
        'That plate is for another printer profile than the printer of this run',
      );
    }
  }

  /** Gives one locked run its version and lines, and lands what its state asks for. */
  async #bindOne(
    run: PrintRun,
    version: PlateVersion,
    allocation: AllocationLine[],
    rejects: Record<string, number> | null,
    by: string | null,
    trx: Trx,
    written: Written,
  ): Promise<void> {
    const { runs, stock } = this.#deps;
    const made = partCounts(allocation);
    const asked = rejects ?? {};
    for (const [partId, count] of Object.entries(asked)) {
      if (count > (made[partId] ?? 0)) {
        throw new RunOutcomeError(
          'reject_above_yield',
          400,
          'More parts rejected than the run made; nothing was changed.',
        );
      }
    }
    const delivered = run.outcome === 'complete';
    if (!delivered && Object.values(asked).some((count) => count > 0)) {
      throw new RunOutcomeError(
        'run_delivered_nothing',
        409,
        'The run was cancelled or failed and delivered no parts',
      );
    }
    if (!(await runs.bind(run.id, version, allocation, trx))) {
      throw new RunOutcomeError('run_has_version', 409, 'The run has a plate version already');
    }
    const bound = await runs.get(run.id, trx);
    if (bound === null) throw new RunOutcomeError('not_found', 404, 'No such run');
    written.lines = allocation;
    const skipped = (await runs.excludedParts([bound], trx)).get(run.id) ?? {};
    const settled = run.state === 'ended' && run.settledAt !== null;
    if (settled && delivered) {
      // Its plate was cleared with nothing to land, since it knew no parts: they land now.
      const full = rejectsWithSkipped(asked, skipped);
      const kept = Object.fromEntries(Object.entries(full).filter(([, count]) => count > 0));
      await runs.setRejects(run.id, kept, trx);
      if (rejects === null) await runs.setDetails(run.id, 'check_rejects', trx);
      const land = goodLines(allocation, kept);
      if (land.length > 0) {
        written.touched.push(
          await stock.recordGoodParts(
            { runId: run.id, lines: land, filaments: runFilaments(bound, version.roles) },
            { userId: by },
            trx,
          ),
        );
      }
      return;
    }
    if (!delivered) return;
    // It lands at the clear: the settle adds what the printer skipped to the rejects kept here.
    const own = Object.fromEntries(
      Object.entries(asked).flatMap(([partId, count]) => {
        const left = count - (skipped[partId] ?? 0);
        return left > 0 ? [[partId, left]] : [];
      }),
    );
    if (Object.keys(own).length > 0) await runs.setRejects(run.id, own, trx);
    if (rejects === null) await runs.setDetails(run.id, 'check_rejects', trx);
  }

  /** Remembers the run's file as this version while the printer lists it, so its next print is known. */
  async #remember(run: PrintRun, version: PlateVersion & { plateId: string }): Promise<void> {
    const { farm, printerFiles, clock } = this.#deps;
    if (run.printerId === null || run.path === null) return;
    const slash = run.path.lastIndexOf('/');
    const entries = await farm
      .adapter(run.printerId)
      ?.gcodeDirectory?.(slash === -1 ? '' : run.path.slice(0, slash))
      .catch(() => undefined);
    const entry = entries?.find((candidate) => candidate.path === run.path);
    if (entry === undefined) return;
    await printerFiles.record(
      run.printerId,
      {
        path: run.path,
        versionId: version.id,
        plateId: version.plateId,
        sha256: '',
        sizeBytes: entry.sizeBytes,
        modifiedAt: entry.modifiedAt,
        origin: 'bound',
      },
      clock.now(),
    );
  }

  /** The allocation a manual start would propose for this run's version, its known filaments as printed. */
  #propose(
    run: PrintRun,
    version: PlateVersion,
    book: OrderBook,
    running: Map<string, Record<string, number>>,
  ): AllocationLine[] {
    return proposeAllocation(
      book,
      running,
      {
        yields: version.yields,
        filaments: runFilaments(run, version.roles),
        undecided: rolesAtPause(version.slots, version.roles),
      },
      null,
    );
  }

  #named(book: OrderBook, partNames: Map<string, string>, lines: AllocationLine[]): NamedLine[] {
    return lines.map((line) => ({
      ...line,
      orderName: book.orders.find((order) => order.id === line.orderId)?.name ?? null,
      batchNumber: book.batches.find((batch) => batch.id === line.batchId)?.number ?? null,
      partName: partNames.get(line.partId) ?? '',
    }));
  }

  /** A person's allocation must give each part of the version exactly what it yields, and no other part. */
  #checkAllocation(lines: AllocationLine[], version: StoredPlateVersion): void {
    const made = partCounts(lines);
    const same =
      Object.keys(made).length === Object.keys(version.yields).length &&
      Object.entries(version.yields).every(([partId, count]) => made[partId] === count);
    if (!same) {
      throw new RunOutcomeError(
        'allocation_invalid',
        400,
        'The allocation must give each part of the version exactly what one print yields; nothing was changed.',
      );
    }
  }

  /** Only a run that began as a file unknown can be bound, and only once. */
  #checkBindable(run: PrintRun): void {
    if (run.versionId !== null) {
      throw new RunOutcomeError('run_has_version', 409, 'The run has a plate version already');
    }
    if (run.source !== 'external') {
      throw new RunOutcomeError(
        'run_not_external',
        409,
        'Only a print the manager did not start can be bound',
      );
    }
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
