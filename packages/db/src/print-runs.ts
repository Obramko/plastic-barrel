import {
  type ActionVia,
  type AllocationLine,
  excludedParts,
  type ManualFilament,
  type NozzleTargets,
  type PrintRun,
  type RunDetails,
  type RunningWork,
  type RunOutcome,
  type RunOverrides,
  type RunSlot,
  type RunSource,
  type RunSpoolChange,
  type RunState,
  runningLines,
} from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql, type Transaction } from 'kysely';
import type { Database, PrintRunsTable } from './database.ts';

/** A run about to be created. A one-off print has no version, no yields and no allocation. */
export interface NewRun {
  printerId: string;
  printerName: string;
  versionId: string | null;
  /** The one-off upload a run without a version prints (plain printing 5.1); null for any other. */
  uploadId?: string | null;
  source: RunSource;
  startedBy: string | null;
  /**
   * Where the start came from: an action channel, or the slicer for a file sent with a printer
   * chosen; left out for a start the scheduler made.
   */
  startedVia?: ActionVia | 'slicer';
  path: string | null;
  state: RunState;
  yields: Record<string, number>;
  allocation: AllocationLine[];
  slots: RunSlot[];
  overrides: RunOverrides;
  /** When the print began; the run is created at this time. */
  at: Date;
  /** Moonraker's id of the job, when it is known. */
  jobId?: string;
  /**
   * A run made from a job that has ended already, as a history shows it: the run is created ended,
   * with this outcome, and never open.
   */
  ended?: { outcome: RunOutcome; reason?: string; at: Date; printedS?: number };
}

/** A run with the names a screen shows beside its ids. */
export interface LabelledRun extends Omit<PrintRun, 'allocation'> {
  plate: { id: string; name: string; versionNumber: number } | null;
  /**
   * Whether the one-off file the run printed is still kept as one, so it can print again (plain
   * printing 5.4); false for a run of no one-off file and once the file is deleted or linked.
   */
  uploadKept: boolean;
  startedByName: string | null;
  /** How many of each part the printer skipped, by part id; the objects of the run's version name them. */
  excludedParts: Record<string, number>;
  allocation: Array<
    AllocationLine & { orderName: string | null; batchNumber: number | null; partName: string }
  >;
}

/** The printer already has a run that has not ended (M2b plan R9). */
export class OpenRunError extends Error {}

function isOpenRunClash(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505' &&
    'constraint' in error &&
    error.constraint === 'print_runs_one_open'
  );
}

/** Print runs with their allocations and filaments (M2b spec 4). */
export class PrintRunRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** Stores a run with its lines; rejects with `OpenRunError` while the printer has an open run. */
  async create(input: NewRun): Promise<PrintRun> {
    const id = await this.#db
      .transaction()
      .execute(async (trx) => {
        const { id } = await trx
          .insertInto('print_runs')
          .values({
            printer_id: input.printerId,
            printer_name: input.printerName,
            version_id: input.versionId,
            upload_id: input.uploadId ?? null,
            source: input.source,
            started_by: input.startedBy,
            started_via: input.startedVia ?? null,
            path: input.path,
            state: input.ended === undefined ? input.state : 'ended',
            yields: JSON.stringify(input.yields),
            overrides: JSON.stringify(input.overrides),
            reached_at: JSON.stringify({
              [input.state]: input.at.toISOString(),
              ...(input.ended === undefined ? {} : { ended: input.ended.at.toISOString() }),
            }),
            created_at: input.at,
            ...(input.jobId === undefined ? {} : { job_id: input.jobId }),
            ...(input.ended === undefined
              ? {}
              : {
                  outcome: input.ended.outcome,
                  reason: input.ended.reason ?? null,
                  printed_s: input.ended.printedS ?? null,
                }),
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        if (input.allocation.length > 0) {
          await trx
            .insertInto('print_run_allocations')
            .values(
              input.allocation.map((line, position) => ({
                run_id: id,
                position,
                order_id: line.orderId,
                batch_id: line.batchId,
                part_id: line.partId,
                count: line.count,
              })),
            )
            .execute();
        }
        if (input.slots.length > 0) {
          await trx
            .insertInto('print_run_slots')
            .values(
              input.slots.map((slot) => ({
                run_id: id,
                slot: slot.slot,
                spool_id: slot.spoolId,
                filament_id: slot.filamentId,
                manual: slot.manual === null ? null : JSON.stringify(slot.manual),
              })),
            )
            .execute();
        }
        return id;
      })
      .catch((error: unknown) => {
        if (isOpenRunClash(error)) throw new OpenRunError('The printer has an open run');
        throw error;
      });
    return this.#readOrThrow(id);
  }

  /** Moves a run on and records when; an ended run stays as it is and answers null. */
  async setState(
    id: string,
    state: RunState,
    at: Date,
    extra: { outcome?: RunOutcome; reason?: string; path?: string; printedS?: number } = {},
  ): Promise<PrintRun | null> {
    const reached = JSON.stringify({ [state]: at.toISOString() });
    const updated = await this.#db
      .updateTable('print_runs')
      .set({
        state,
        reached_at: sql<string>`reached_at || ${reached}::jsonb`,
        ...(extra.outcome === undefined ? {} : { outcome: extra.outcome }),
        ...(extra.reason === undefined ? {} : { reason: extra.reason }),
        ...(extra.path === undefined ? {} : { path: extra.path }),
        ...(extra.printedS === undefined ? {} : { printed_s: extra.printedS }),
      })
      .where('id', '=', id)
      .where('state', '<>', 'ended')
      .returning('id')
      .executeTakeFirst();
    return updated === undefined ? null : this.#readOrThrow(id);
  }

  async setJobId(id: string, jobId: string): Promise<void> {
    await this.#db.updateTable('print_runs').set({ job_id: jobId }).where('id', '=', id).execute();
  }

  /** Keeps how long a run printed, as read back from the printer's job history. */
  async setPrintedS(id: string, printedS: number): Promise<void> {
    await this.#db
      .updateTable('print_runs')
      .set({ printed_s: printedS })
      .where('id', '=', id)
      .execute();
  }

  /**
   * The printer's runs of a plate version that ended complete with a job id and no print time,
   * oldest first: those whose time can still be read back from the printer's job history.
   */
  async missingPrintTimes(
    printerId: string,
  ): Promise<Array<{ id: string; jobId: string; createdAt: Date }>> {
    const rows = await this.#db
      .selectFrom('print_runs')
      .select(['id', 'job_id', 'created_at'])
      .where('printer_id', '=', printerId)
      .where('state', '=', 'ended')
      .where('outcome', '=', 'complete')
      .where('version_id', 'is not', null)
      .where('job_id', 'is not', null)
      .where('printed_s', 'is', null)
      .orderBy('created_at')
      .execute();
    return rows.map((row) => ({ id: row.id, jobId: row.job_id ?? '', createdAt: row.created_at }));
  }

  async setOverrides(id: string, overrides: RunOverrides): Promise<void> {
    await this.#db
      .updateTable('print_runs')
      .set({ overrides: JSON.stringify(overrides) })
      .where('id', '=', id)
      .execute();
  }

  /** The printer's run that has not ended, `unclear` included. */
  async open(printerId: string): Promise<PrintRun | null> {
    const rows = await this.#db
      .selectFrom('print_runs')
      .selectAll()
      .where('printer_id', '=', printerId)
      .where('state', '<>', 'ended')
      .execute();
    return (await this.#withLines(rows))[0] ?? null;
  }

  /**
   * The nozzle temperature each filament slot of the printer's latest run with a plate version
   * prints at, by slot number, which is its tool (printer control spec 4.2); empty without one.
   */
  async lastNozzleTemps(printerId: string): Promise<Record<number, number>> {
    const run = await this.#db
      .selectFrom('print_runs')
      .select('version_id')
      .where('printer_id', '=', printerId)
      .where('version_id', 'is not', null)
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (run?.version_id == null) return {};
    const slots = await this.#db
      .selectFrom('plate_version_slots')
      .select(['slot', 'nozzle_c'])
      .where('version_id', '=', run.version_id)
      .where('nozzle_c', 'is not', null)
      .execute();
    return Object.fromEntries(slots.map((slot) => [slot.slot, Number(slot.nozzle_c)]));
  }

  /**
   * The first-layer bed temperature of the printer's last print from a plate version, in °C; null
   * when there is none or its version does not say.
   */
  async lastBedTemp(printerId: string): Promise<number | null> {
    const row = await this.#db
      .selectFrom('print_runs')
      .innerJoin('plate_versions', 'plate_versions.id', 'print_runs.version_id')
      .select('plate_versions.bed_temp_c')
      .where('print_runs.printer_id', '=', printerId)
      .orderBy('print_runs.created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row?.bed_temp_c ?? null;
  }

  /** When a run on each path last started on any of these printers (M2b spec 3.4). */
  async lastStarts(printerIds: readonly string[]): Promise<Map<string, Date>> {
    if (printerIds.length === 0) return new Map();
    const rows = await this.#db
      .selectFrom('print_runs')
      .select(['path', (eb) => eb.fn.max('created_at').as('started_at')])
      .where('printer_id', 'in', printerIds)
      .where('path', 'is not', null)
      .groupBy('path')
      .execute();
    return new Map(rows.map((row) => [row.path as string, new Date(row.started_at)]));
  }

  /** The one-off uploads that a run of these printers has open, so their files stay on the printers. */
  async openUploadIds(printerIds: readonly string[]): Promise<Set<string>> {
    if (printerIds.length === 0) return new Set();
    const rows = await this.#db
      .selectFrom('print_runs')
      .select('upload_id')
      .where('printer_id', 'in', printerIds)
      .where('state', '<>', 'ended')
      .where('upload_id', 'is not', null)
      .execute();
    return new Set(rows.flatMap((row) => (row.upload_id === null ? [] : [row.upload_id])));
  }

  async openRuns(): Promise<PrintRun[]> {
    const rows = await this.#db
      .selectFrom('print_runs')
      .selectAll()
      .where('state', '<>', 'ended')
      .orderBy('created_at')
      .execute();
    return this.#withLines(rows);
  }

  /** One run by its id, read in the caller's transaction when it passes one. */
  async get(id: string, within?: Transaction<Database>): Promise<PrintRun | null> {
    const row = await (within ?? this.#db)
      .selectFrom('print_runs')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : ((await this.#withLines([row], within))[0] ?? null);
  }

  /** Runs, newest first. */
  async list(filter: {
    printerId?: string;
    versionId?: string;
    plateId?: string;
    orderId?: string;
    batchId?: string;
    /** Runs created at or after this instant. */
    from?: Date;
    limit: number;
  }): Promise<PrintRun[]> {
    let query = this.#db.selectFrom('print_runs').selectAll('print_runs');
    if (filter.printerId !== undefined) query = query.where('printer_id', '=', filter.printerId);
    if (filter.from !== undefined) query = query.where('created_at', '>=', filter.from);
    if (filter.versionId !== undefined) query = query.where('version_id', '=', filter.versionId);
    if (filter.plateId !== undefined) {
      const versions = this.#db
        .selectFrom('plate_versions')
        .select('id')
        .where('plate_id', '=', filter.plateId);
      query = query.where('version_id', 'in', versions);
    }
    const { orderId, batchId } = filter;
    if (orderId !== undefined || batchId !== undefined) {
      query = query.where((eb) =>
        eb.exists(
          eb
            .selectFrom('print_run_allocations as line')
            .select('line.run_id')
            .whereRef('line.run_id', '=', 'print_runs.id')
            .$if(orderId !== undefined, (lines) => lines.where('line.order_id', '=', orderId ?? ''))
            .$if(batchId !== undefined, (lines) =>
              lines.where('line.batch_id', '=', batchId ?? ''),
            ),
        ),
      );
    }
    const rows = await query.orderBy('created_at', 'desc').limit(filter.limit).execute();
    return this.#withLines(rows);
  }

  /**
   * The run whose plate waits to be cleared on each printer: its newest ended run, whatever its
   * outcome, while that run has not settled. Its id is the token a clear names (M2c R3).
   */
  async waitingForClear(): Promise<PrintRun[]> {
    const rows = await this.#db
      .selectFrom('print_runs')
      .selectAll()
      .distinctOn('printer_id')
      .where('printer_id', 'is not', null)
      .where('state', '=', 'ended')
      .orderBy('printer_id')
      .orderBy('created_at', 'desc')
      .execute();
    return this.#withLines(rows.filter((row) => row.settled_at === null));
  }

  /** The run waiting for a clear on this printer, as `waitingForClear` finds it; null when none. */
  async waitingRun(printerId: string): Promise<PrintRun | null> {
    const row = await this.#db
      .selectFrom('print_runs')
      .selectAll()
      .where('printer_id', '=', printerId)
      .where('state', '=', 'ended')
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (row === undefined || row.settled_at !== null) return null;
    return (await this.#withLines([row]))[0] ?? null;
  }

  /**
   * The printer's ended runs that have not settled (M2b plan R13, M2c), oldest first, whatever their
   * outcome: a clear settles them all.
   */
  async unsettled(printerId: string): Promise<PrintRun[]> {
    const rows = await this.#db
      .selectFrom('print_runs')
      .selectAll()
      .where('printer_id', '=', printerId)
      .where('state', '=', 'ended')
      .where('settled_at', 'is', null)
      .orderBy('created_at')
      .execute();
    return this.#withLines(rows);
  }

  async recordSpoolChange(id: string, change: RunSpoolChange): Promise<void> {
    await this.#db
      .insertInto('print_run_spool_changes')
      .values({
        run_id: id,
        position: sql<number>`(select coalesce(max("position"), -1) + 1 from print_run_spool_changes where run_id = ${id})`,
        slot: change.slot,
        at: change.at,
        spool_id: change.spoolId,
        filament_id: change.filamentId,
        manual: change.manual === null ? null : JSON.stringify(change.manual),
      })
      .execute();
  }

  /** The print waits at this filament change (M2b spec 6.1); `index` counts those before it. */
  async markAtChange(id: string, index: number): Promise<PrintRun> {
    await this.#db
      .updateTable('print_runs')
      .set({ at_change: true, changes_passed: index })
      .where('id', '=', id)
      .execute();
    return this.#readOrThrow(id);
  }

  /** A person said this pause is no change: the print goes on with the change still ahead. */
  async declineChange(id: string): Promise<PrintRun> {
    await this.#db
      .updateTable('print_runs')
      .set({ at_change: false })
      .where('id', '=', id)
      .execute();
    return this.#readOrThrow(id);
  }

  /** The print went on from a filament change. */
  async passChange(id: string): Promise<PrintRun> {
    await this.#db
      .updateTable('print_runs')
      .set({ at_change: false, changes_passed: sql<number>`changes_passed + 1` })
      .where('id', '=', id)
      .where('at_change', '=', true)
      .execute();
    return this.#readOrThrow(id);
  }

  /**
   * The spool for the slot a pause change leads to, in place of one picked since `since`: a person
   * who corrects a pick leaves one filament on the run, not two.
   */
  async pickForChange(id: string, change: RunSpoolChange, since: Date): Promise<void> {
    await this.#db
      .deleteFrom('print_run_spool_changes')
      .where('run_id', '=', id)
      .where('slot', '=', change.slot)
      .where('at', '>=', since)
      .execute();
    await this.recordSpoolChange(id, change);
  }

  /**
   * Marks the run settled, in the caller's transaction when it passes one. Answers whether this call
   * settled it: a run settled already stays as it was.
   */
  async markSettled(id: string, at: Date, within?: Transaction<Database>): Promise<boolean> {
    const updated = await (within ?? this.#db)
      .updateTable('print_runs')
      .set({ settled_at: at })
      .where('id', '=', id)
      .where('settled_at', 'is', null)
      .executeTakeFirst();
    return updated.numUpdatedRows > 0n;
  }

  /**
   * Settles a run with what its clear said and runs `land` in the same transaction (M2c R7), so the
   * parts land once with the mark: answers `{ landed }` with what `land` returned, or null when the
   * run had settled already and nothing ran. A `land` that fails leaves the run as it was.
   */
  async settle<T>(
    id: string,
    at: Date,
    record: { rejects?: Record<string, number>; details?: RunDetails | null },
    land: (trx: Transaction<Database>) => Promise<T>,
  ): Promise<{ landed: T } | null> {
    return this.settleFrom(id, at, async () => ({ record, land }));
  }

  /**
   * Like `settle`, for a settlement that depends on the run: the run is read after its row is
   * locked and `decide` works out what to record and land from that read, so a change that
   * committed meanwhile (a bind that gave the run its parts and rejects) is not lost. Answers null
   * for a run that does not exist or has settled already; `decide` runs only for a run that waits.
   */
  async settleFrom<T>(
    id: string,
    at: Date,
    decide: (
      run: PrintRun,
      trx: Transaction<Database>,
    ) => Promise<{
      record: { rejects?: Record<string, number>; details?: RunDetails | null };
      land: (trx: Transaction<Database>) => Promise<T>;
    }>,
  ): Promise<{ landed: T } | null> {
    return this.#db.transaction().execute(async (trx) => {
      // The row stays locked to the end, so a second settle waits here and then finds it settled.
      const row = await trx
        .selectFrom('print_runs')
        .select('settled_at')
        .where('id', '=', id)
        .forNoKeyUpdate()
        .executeTakeFirst();
      if (row === undefined || row.settled_at !== null) return null;
      const { record, land } = await decide(await this.#readOrThrow(id, trx), trx);
      if (!(await this.markSettled(id, at, trx))) return null;
      if (record.rejects !== undefined) await this.setRejects(id, record.rejects, trx);
      if (record.details !== undefined) await this.setDetails(id, record.details, trx);
      return { landed: await land(trx) };
    });
  }

  /**
   * Runs `work` with the run's row locked (`FOR NO KEY UPDATE`, which waits for other changes of the row but not for the key-share locks the stock's foreign keys take), so two changes of one run take turns: the second sees
   * what the first wrote. The run is read after the lock is held. The lock comes first, then the
   * order book's (M2c R7). Answers null for a run that does not exist.
   */
  async locked<T>(
    id: string,
    work: (run: PrintRun, trx: Transaction<Database>) => Promise<T>,
  ): Promise<T | null> {
    return this.#db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('print_runs')
        .select('id')
        .where('id', '=', id)
        .forNoKeyUpdate()
        .executeTakeFirst();
      if (row === undefined) return null;
      return work(await this.#readOrThrow(id, trx), trx);
    });
  }

  /**
   * Like `locked`, for several runs at once: locks the rows of `ids` in id order (so two callers that
   * share runs never wait for each other in a circle) and reads them after the locks are held. The
   * runs come back in id order; an id with no run is left out and the caller decides what that means.
   */
  async lockedMany<T>(
    ids: string[],
    work: (runs: PrintRun[], trx: Transaction<Database>) => Promise<T>,
  ): Promise<T> {
    const wanted = [...new Set(ids)];
    return this.#db.transaction().execute(async (trx) => {
      const rows =
        wanted.length === 0
          ? []
          : await trx
              .selectFrom('print_runs')
              .select('id')
              .where('id', 'in', wanted)
              .orderBy('id')
              .forNoKeyUpdate()
              .execute();
      const runs: PrintRun[] = [];
      for (const { id } of rows) runs.push(await this.#readOrThrow(id, trx));
      return work(runs, trx);
    });
  }

  /** Runs with a mark, newest first. */
  async withDetails(): Promise<PrintRun[]> {
    const rows = await this.#db
      .selectFrom('print_runs')
      .selectAll()
      .where('details', 'is not', null)
      .orderBy('created_at', 'desc')
      .execute();
    return this.#withLines(rows);
  }

  /** How many runs carry a mark, narrowed to a printer or to one mark. */
  async countWithDetails(
    filter: { printerId?: string; details?: RunDetails } = {},
  ): Promise<number> {
    let query = this.#db
      .selectFrom('print_runs')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('details', 'is not', null);
    if (filter.printerId !== undefined) query = query.where('printer_id', '=', filter.printerId);
    if (filter.details !== undefined) query = query.where('details', '=', filter.details);
    return Number((await query.executeTakeFirstOrThrow()).count);
  }

  /** The rejects of a run, by part id; a part left out has none (M2c R4). */
  async setRejects(
    id: string,
    rejects: Record<string, number>,
    within?: Transaction<Database>,
  ): Promise<void> {
    await (within ?? this.#db)
      .updateTable('print_runs')
      .set({ rejects: JSON.stringify(rejects) })
      .where('id', '=', id)
      .execute();
  }

  /** The rejects of a run that took no parts out of stock, by part id; see `PrintRun.rejectsUntaken`. */
  async setRejectsUntaken(
    id: string,
    untaken: Record<string, number>,
    within?: Transaction<Database>,
  ): Promise<void> {
    await (within ?? this.#db)
      .updateTable('print_runs')
      .set({ rejects_untaken: JSON.stringify(untaken) })
      .where('id', '=', id)
      .execute();
  }

  /** What the run waits for from a person; null when nothing (M2c R4). */
  async setDetails(
    id: string,
    details: RunDetails | null,
    within?: Transaction<Database>,
  ): Promise<void> {
    await (within ?? this.#db)
      .updateTable('print_runs')
      .set({ details })
      .where('id', '=', id)
      .execute();
  }

  /** The names of the objects the printer excluded during the run (M2c R8). */
  async setExcluded(id: string, names: string[]): Promise<void> {
    await this.#db
      .updateTable('print_runs')
      .set({ excluded_objects: JSON.stringify(names) })
      .where('id', '=', id)
      .execute();
  }

  /** How long the job held each nozzle target while it printed (notifications plan R26). */
  async setNozzleTargets(id: string, targets: NozzleTargets): Promise<void> {
    await this.#db
      .updateTable('print_runs')
      .set({ nozzle_targets: JSON.stringify(targets) })
      .where('id', '=', id)
      .execute();
  }

  /** How many of each part the printer skipped on these runs, by run id (M2c spec 4.4). */
  async excludedParts(
    runs: Array<Pick<PrintRun, 'id' | 'versionId' | 'excludedObjects'>>,
    within?: Transaction<Database>,
  ): Promise<Map<string, Record<string, number>>> {
    const counted = new Map<string, Record<string, number>>();
    const versionIds = [
      ...new Set(
        runs.flatMap((run) =>
          run.versionId !== null && (run.excludedObjects?.length ?? 0) > 0 ? [run.versionId] : [],
        ),
      ),
    ];
    const rows =
      versionIds.length === 0
        ? []
        : await (within ?? this.#db)
            .selectFrom('plate_version_objects')
            .select(['version_id', 'name', 'part_id'])
            .where('version_id', 'in', versionIds)
            .execute();
    for (const run of runs) {
      const objects = rows
        .filter((row) => row.version_id === run.versionId)
        .map((row) => ({ name: row.name, partId: row.part_id }));
      counted.set(run.id, excludedParts(run.excludedObjects, objects));
    }
    return counted;
  }

  /**
   * Parts running prints will deliver, per batch and part (M2b spec 4.3): each run's running lines
   * (M2c R6), read in the caller's transaction when it passes one.
   */
  async forBatches(
    batchIds: string[],
    within?: Transaction<Database>,
  ): Promise<Map<string, Record<string, number>>> {
    const running = new Map<string, Record<string, number>>();
    if (batchIds.length === 0) return running;
    const db = within ?? this.#db;
    const runs = await db
      .selectFrom('print_runs as run')
      .select([
        'run.id',
        'run.version_id',
        'run.state',
        'run.outcome',
        'run.settled_at',
        'run.details',
        'run.excluded_objects',
        'run.rejects',
      ])
      .where((eb) =>
        eb.and([
          eb.exists(
            eb
              .selectFrom('print_run_allocations as line')
              .select('line.run_id')
              .whereRef('line.run_id', '=', 'run.id')
              .where('line.batch_id', 'in', batchIds),
          ),
          // Only runs that can count; `runningLines` decides.
          eb.or([
            eb('run.state', '!=', 'ended'),
            eb.and([
              eb('run.outcome', '=', 'complete'),
              eb.or([eb('run.settled_at', 'is', null), eb('run.details', '=', 'needs_details')]),
            ]),
          ]),
        ]),
      )
      .execute();
    if (runs.length === 0) return running;
    const lines = await db
      .selectFrom('print_run_allocations')
      .select(['run_id', 'order_id', 'batch_id', 'part_id', 'count'])
      .where(
        'run_id',
        'in',
        runs.map((run) => run.id),
      )
      .orderBy('run_id')
      .orderBy('position')
      .execute();
    // Before a run settles its skipped objects count apart; once it settles, its rejects hold them.
    const excluded = await this.excludedParts(
      runs
        .filter((run) => run.settled_at === null)
        .map((run) => ({
          id: run.id,
          versionId: run.version_id,
          excludedObjects: run.excluded_objects as string[] | null,
        })),
      within,
    );
    for (const run of runs) {
      const allocation = lines
        .filter((line) => line.run_id === run.id)
        .map((line) => ({
          orderId: line.order_id,
          batchId: line.batch_id,
          partId: line.part_id,
          count: line.count,
        }));
      const counting = runningLines(
        {
          allocation,
          state: run.state as RunState,
          outcome: run.outcome as RunOutcome | null,
          settledAt: run.settled_at,
          details: run.details as RunDetails | null,
        },
        run.settled_at === null
          ? (excluded.get(run.id) ?? {})
          : (run.rejects as Record<string, number>),
      );
      for (const line of counting) {
        if (line.batchId === null || !batchIds.includes(line.batchId)) continue;
        const parts = running.get(line.batchId) ?? {};
        parts[line.partId] = (parts[line.partId] ?? 0) + line.count;
        running.set(line.batchId, parts);
      }
    }
    return running;
  }

  toRunningWork(): RunningWork {
    return {
      // The order book store passes its own transaction, which is one of this database.
      forBatches: (batchIds, within) =>
        this.forBatches(batchIds, within as Transaction<Database> | undefined),
    };
  }

  /** Adds the names of plates, people, orders, batches and parts, in a few queries. */
  async labelled(runs: PrintRun[]): Promise<LabelledRun[]> {
    if (runs.length === 0) return [];
    const ids = (values: Array<string | null>) => [
      ...new Set(values.filter((value) => value !== null)),
    ];
    const lines = runs.flatMap((run) => run.allocation);
    const versionIds = ids(runs.map((run) => run.versionId));
    const userIds = ids(runs.map((run) => run.startedBy));
    const orderIds = ids(lines.map((line) => line.orderId));
    const batchIds = ids(lines.map((line) => line.batchId));
    const partIds = ids(lines.map((line) => line.partId));
    const uploadIds = ids(runs.map((run) => run.uploadId ?? null));
    const none = Promise.resolve([]);
    const [versions, users, orders, batches, parts, kept] = await Promise.all([
      versionIds.length === 0
        ? none
        : this.#db
            .selectFrom('plate_versions as version')
            .innerJoin('plates as plate', 'plate.id', 'version.plate_id')
            .select(['version.id', 'version.number', 'plate.id as plate_id', 'plate.name'])
            .where('version.id', 'in', versionIds)
            .execute(),
      userIds.length === 0
        ? none
        : this.#db
            .selectFrom('users')
            .select(['id', 'username'])
            .where('id', 'in', userIds)
            .execute(),
      orderIds.length === 0
        ? none
        : this.#db
            .selectFrom('orders')
            .select(['id', 'name'])
            .where('id', 'in', orderIds)
            .execute(),
      batchIds.length === 0
        ? none
        : this.#db
            .selectFrom('batches')
            .select(['id', 'number'])
            .where('id', 'in', batchIds)
            .execute(),
      partIds.length === 0
        ? none
        : this.#db.selectFrom('parts').select(['id', 'name']).where('id', 'in', partIds).execute(),
      uploadIds.length === 0
        ? none
        : this.#db
            .selectFrom('plate_uploads')
            .select('id')
            .where('id', 'in', uploadIds)
            .where('state', '=', 'one_off')
            .execute(),
    ]);
    const keptIds = new Set(kept.map((row: { id: string }) => row.id));
    const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));
    const versionOf = byId<{ id: string; number: number; plate_id: string; name: string }>(
      versions,
    );
    const userOf = byId<{ id: string; username: string }>(users);
    const orderOf = byId<{ id: string; name: string }>(orders);
    const batchOf = byId<{ id: string; number: number }>(batches);
    const partOf = byId<{ id: string; name: string }>(parts);
    const excluded = await this.excludedParts(runs);
    return runs.map((run) => {
      const version = run.versionId === null ? undefined : versionOf.get(run.versionId);
      return {
        ...run,
        plate:
          version === undefined
            ? null
            : { id: version.plate_id, name: version.name, versionNumber: version.number },
        startedByName:
          run.startedBy === null ? null : (userOf.get(run.startedBy)?.username ?? null),
        uploadKept: run.uploadId !== undefined && keptIds.has(run.uploadId),
        excludedParts: excluded.get(run.id) ?? {},
        allocation: run.allocation.map((line) => ({
          ...line,
          orderName: line.orderId === null ? null : (orderOf.get(line.orderId)?.name ?? null),
          batchNumber: line.batchId === null ? null : (batchOf.get(line.batchId)?.number ?? null),
          partName: partOf.get(line.partId)?.name ?? '',
        })),
      };
    });
  }

  async #readOrThrow(id: string, within?: Transaction<Database>): Promise<PrintRun> {
    const run = await this.get(id, within);
    if (run === null) throw new Error(`Run ${id} is gone`);
    return run;
  }

  /** Names the version of a run that began as a file unknown, with a row for each of its slots. */
  async identify(
    id: string,
    version: { id: string; yields: Record<string, number>; slots: Array<{ slot: number }> },
  ): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable('print_runs')
        .set({ version_id: version.id, source: 'printer', yields: JSON.stringify(version.yields) })
        .where('id', '=', id)
        .where('version_id', 'is', null)
        .executeTakeFirst();
      // A person bound the run meanwhile: its version stays.
      if (updated.numUpdatedRows === 0n) return;
      await trx
        .insertInto('print_run_slots')
        .values(
          version.slots.map(({ slot }) => ({
            run_id: id,
            slot,
            spool_id: null,
            filament_id: null,
            manual: null,
          })),
        )
        .onConflict((oc) => oc.columns(['run_id', 'slot']).doNothing())
        .execute();
    });
  }

  /**
   * The other runs of the same file on the same printer that nobody has bound to a version: ended
   * runs with the same path that began as a file unknown and still have no version, oldest first
   * (M2c spec 9.1). Empty for a run with no path.
   */
  async sameFile(runId: string): Promise<PrintRun[]> {
    const run = await this.#db
      .selectFrom('print_runs')
      .select(['printer_id', 'path'])
      .where('id', '=', runId)
      .executeTakeFirst();
    if (run?.printer_id == null || run.path === null) return [];
    const rows = await this.#db
      .selectFrom('print_runs')
      .selectAll()
      .where('printer_id', '=', run.printer_id)
      .where('path', '=', run.path)
      .where('source', '=', 'external')
      .where('version_id', 'is', null)
      .where('state', '=', 'ended')
      .where('id', '<>', runId)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return this.#withLines(rows);
  }

  /**
   * Gives a run that began as a file unknown the version it is, with its yields, one row for each
   * of the version's slots and the lines its parts land on (M2c spec 9.1), in the caller's
   * transaction. The run stays `external`: that is how it began. Answers false for a run that has
   * a version already, and changes nothing.
   */
  async bind(
    id: string,
    version: { id: string; yields: Record<string, number>; slots: Array<{ slot: number }> },
    allocation: AllocationLine[],
    within: Transaction<Database>,
  ): Promise<boolean> {
    const updated = await within
      .updateTable('print_runs')
      .set({ version_id: version.id, yields: JSON.stringify(version.yields) })
      .where('id', '=', id)
      .where('version_id', 'is', null)
      .executeTakeFirst();
    if (updated.numUpdatedRows === 0n) return false;
    if (allocation.length > 0) {
      await within
        .insertInto('print_run_allocations')
        .values(
          allocation.map((line, position) => ({
            run_id: id,
            position,
            order_id: line.orderId,
            batch_id: line.batchId,
            part_id: line.partId,
            count: line.count,
          })),
        )
        .execute();
    }
    if (version.slots.length > 0) {
      await within
        .insertInto('print_run_slots')
        .values(
          version.slots.map(({ slot }) => ({
            run_id: id,
            slot,
            spool_id: null,
            filament_id: null,
            manual: null,
          })),
        )
        .onConflict((oc) => oc.columns(['run_id', 'slot']).doNothing())
        .execute();
    }
    return true;
  }

  /** Reads the lines of many runs in three queries. */
  async #withLines(
    rows: Selectable<PrintRunsTable>[],
    within?: Transaction<Database>,
  ): Promise<PrintRun[]> {
    if (rows.length === 0) return [];
    const db = within ?? this.#db;
    const ids = rows.map((row) => row.id);
    const [allocations, slots, changes] = await Promise.all([
      db
        .selectFrom('print_run_allocations')
        .selectAll()
        .where('run_id', 'in', ids)
        .orderBy('position')
        .execute(),
      db
        .selectFrom('print_run_slots')
        .selectAll()
        .where('run_id', 'in', ids)
        .orderBy('slot')
        .execute(),
      db
        .selectFrom('print_run_spool_changes')
        .selectAll()
        .where('run_id', 'in', ids)
        .orderBy('position')
        .execute(),
    ]);
    return rows.map((row) => ({
      id: row.id,
      printerId: row.printer_id,
      printerName: row.printer_name,
      versionId: row.version_id,
      ...(row.upload_id === null ? {} : { uploadId: row.upload_id }),
      source: row.source as RunSource,
      startedBy: row.started_by,
      path: row.path,
      jobId: row.job_id,
      state: row.state as RunState,
      outcome: row.outcome as RunOutcome | null,
      reason: row.reason,
      yields: row.yields as Record<string, number>,
      allocation: allocations
        .filter((line) => line.run_id === row.id)
        .map((line) => ({
          orderId: line.order_id,
          batchId: line.batch_id,
          partId: line.part_id,
          count: line.count,
        })),
      slots: slots
        .filter((slot) => slot.run_id === row.id)
        .map((slot) => ({
          slot: slot.slot,
          spoolId: slot.spool_id,
          filamentId: slot.filament_id,
          manual: slot.manual as ManualFilament | null,
        })),
      spoolChanges: changes
        .filter((change) => change.run_id === row.id)
        .map((change) => ({
          slot: change.slot,
          at: change.at,
          spoolId: change.spool_id,
          filamentId: change.filament_id,
          manual: change.manual as ManualFilament | null,
        })),
      changesPassed: row.changes_passed,
      atChange: row.at_change,
      overrides: row.overrides as RunOverrides,
      rejects: row.rejects as Record<string, number>,
      rejectsUntaken: row.rejects_untaken as Record<string, number>,
      excludedObjects: row.excluded_objects as string[] | null,
      details: row.details as RunDetails | null,
      printedS: row.printed_s,
      nozzleTargets: row.nozzle_targets as NozzleTargets,
      reachedAt: Object.fromEntries(
        Object.entries(row.reached_at as Record<string, string>).map(([state, at]) => [
          state,
          new Date(at),
        ]),
      ) as PrintRun['reachedAt'],
      settledAt: row.settled_at,
      createdAt: row.created_at,
    }));
  }
}
