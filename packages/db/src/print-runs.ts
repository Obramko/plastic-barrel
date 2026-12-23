import { randomUUID } from 'node:crypto';
import {
  type ActionVia,
  type AllocationLine,
  excludedParts,
  type ManualFilament,
  type NozzleTargets,
  type PlateVersion,
  type PrintRun,
  type RejectRun,
  type RunDetails,
  type RunLoop,
  type RunOutcome,
  type RunOverrides,
  type RunSlot,
  type RunSource,
  type RunSpoolChange,
  type RunState,
} from '@plastic-barrel/core';
import { type Kysely, type RawBuilder, type Selectable, sql, type Transaction } from 'kysely';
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
  /** The queue row the run starts from; null or left out for none (scheduler rethink spec 8.4). */
  rowId?: string | null;
  /**
   * Whether the parts on its lines add to their orders' progress (spec 8.5, 9.2): true for a start
   * from a queue row; false or left out otherwise.
   */
  creditsOrders?: boolean;
  /** Moonraker's id of the job, when it is known. */
  jobId?: string;
  /**
   * A run made from a job that has ended already, as a history shows it: the run is created ended,
   * with this outcome, and never open.
   */
  ended?: { outcome: RunOutcome; reason?: string; at: Date; printedS?: number };
  /**
   * Its place in a file that repeats its plate; without an id it is the first of its loop. Left out
   * for any other file.
   */
  loop?: Omit<RunLoop, 'id' | 'auto'> & { id?: string };
}

/** The version a run of a file unknown turns out to be of. */
type BoundVersion = Pick<PlateVersion, 'id' | 'yields' | 'repeat'> & {
  slots: Array<{ slot: number }>;
};

/**
 * A run under way whose file turns out to repeat its plate is the first of its loop; the filament
 * tells the passes before (repeated G-code design 5.5). One that ended stays a single print.
 */
function loopFrom({ repeat }: BoundVersion) {
  if (repeat == null) return {};
  const live = (value: RawBuilder<unknown>) =>
    sql<never>`case when state <> 'ended' then ${value} end`;
  return {
    loop_id: live(sql`id`),
    loop_pass: live(sql`1`),
    loop_mark_mm: live(sql`0`),
    loop_mark_s: live(sql`0`),
  };
}

/** What a run of a loop hands to the next one when its pass ends (repeated G-code design 5.2). */
export interface NextPass {
  /** When the pass ended and the next one began. */
  at: Date;
  /** How long the pass printed, in seconds, when known. */
  printedS?: number;
  loop: Omit<RunLoop, 'auto'>;
  /** The queue row the next pass prints for; null for none. */
  row: { rowId: string; orderId: string | null } | null;
  /** What the pass that ended settles with, read once its row is locked. */
  settle(run: PrintRun, trx: Transaction<Database>): Promise<RunSettlement>;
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
  allocation: Array<AllocationLine & { orderName: string | null; partName: string }>;
}

/** What a clear records on the run it settles; what is left out stays as it is. */
export interface RunSettlement {
  rejects?: Record<string, number>;
  details?: RunDetails | null;
  rejectReasonId?: string | null;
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

/** What a slot held: a spool of the printer's Spoolman or a filament entered by hand. */
export type PastSpool = Pick<RunSlot, 'spoolId' | 'filamentId' | 'manual'>;

/** An ended run as the time bars show it in the past (print history spec). */
export interface PastRun {
  id: string;
  printerId: string;
  rowId: string | null;
  path: string | null;
  /** The name its plate has now; null for a print from a file of no plate. */
  plateName: string | null;
  /** How long its plate version was sliced for, in seconds, when known. */
  slicedS: number | null;
  /** When it first printed; for a run that never printed, when it was created. */
  startedAt: Date;
  printed: boolean;
  endedAt: Date;
  outcome: RunOutcome;
  reason: string | null;
  /** How many parts it was to give and how many of them failed. */
  yielded: number;
  rejected: number;
  /** Whether a person cleared the plate and its rejects need no more numbers. */
  counted: boolean;
  settledAt: Date | null;
  /** Its plate still waits on the printer to be cleared. */
  waiting: boolean;
  spoolChanges: Array<{ slot: number; at: Date; from: PastSpool | null; to: PastSpool }>;
  /** Its pass of a file that repeats its plate; null for any other print. */
  loop: { id: string; pass: number } | null;
}

/** Print runs with their allocations and filaments (M2b spec 4). */
export class PrintRunRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /**
   * Seconds the printers spent printing in the runs that began since `since` (scheduler rethink
   * spec 14.1a): their printed time, or the time since they began for a run still printing.
   */
  async printedSeconds(printerIds: string[], since: Date, now: Date): Promise<number> {
    if (printerIds.length === 0) return 0;
    const found = await sql<{ seconds: number | null }>`
      select sum(case
        when state = 'ended' then coalesce(printed_s, 0)
        else greatest(0, extract(epoch from (${now}::timestamptz - created_at)))
      end)::float8 as seconds
      from print_runs
      where printer_id = any(${printerIds}) and created_at >= ${since}
        and version_id is not null`.execute(this.#db);
    return found.rows[0]?.seconds ?? 0;
  }

  /**
   * What a run credits (scheduler rethink spec 8.5): its row and the orders on its lines when it
   * credits orders; null for no such run.
   */
  async credits(runId: string): Promise<{ rowId: string | null; orderIds: string[] } | null> {
    const found = await sql<{
      row_id: string | null;
      credits_orders: boolean;
      order_ids: string[];
    }>`
      select row_id, credits_orders,
        coalesce((select array_agg(distinct order_id) from print_run_allocations
          where run_id = print_runs.id and order_id is not null), '{}') as order_ids
      from print_runs where id = ${runId}`.execute(this.#db);
    const row = found.rows[0];
    if (row === undefined) return null;
    return { rowId: row.row_id, orderIds: row.credits_orders ? row.order_ids : [] };
  }

  /** Stores a run with its lines; rejects with `OpenRunError` while the printer has an open run. */
  async create(input: NewRun): Promise<PrintRun> {
    const id = await this.#db
      .transaction()
      .execute(async (trx) => {
        const ownId = randomUUID();
        const { id } = await trx
          .insertInto('print_runs')
          .values({
            id: ownId,
            ...(input.loop === undefined
              ? {}
              : {
                  loop_id: input.loop.id ?? ownId,
                  loop_pass: input.loop.pass,
                  loop_mark_mm: input.loop.markMm,
                  loop_mark_s: input.loop.markS,
                }),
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
            row_id: input.rowId ?? null,
            credits_orders: input.creditsOrders ?? false,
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

  /**
   * A pass of a repeated file ended and the next one began: in one transaction the run ends complete
   * and settles with every part it did not lose, since nobody clears a plate between passes, and a
   * run of the same print opens for the next pass, with the filament the slots hold by now. Answers
   * null and changes nothing when the run has ended.
   */
  async nextPass(
    run: PrintRun,
    next: NextPass,
  ): Promise<{ ended: PrintRun; opened: PrintRun } | null> {
    const openedId = await this.#db.transaction().execute(async (trx) => {
      const old = await trx
        .selectFrom('print_runs')
        .selectAll()
        .where('id', '=', run.id)
        .where('state', '<>', 'ended')
        .forUpdate()
        .executeTakeFirst();
      if (old === undefined) return null;
      const at = next.at.toISOString();
      await trx
        .updateTable('print_runs')
        .set({
          state: 'ended',
          outcome: 'complete',
          reached_at: sql<string>`reached_at || ${JSON.stringify({ ended: at })}::jsonb`,
          ...(next.printedS === undefined ? {} : { printed_s: next.printedS }),
        })
        .where('id', '=', run.id)
        .execute();
      const ended = await this.#readOrThrow(run.id, trx);
      await this.#recordSettlement(ended.id, next.at, await next.settle(ended, trx), trx);
      const id = randomUUID();
      await trx
        .insertInto('print_runs')
        .values({
          id,
          printer_id: old.printer_id,
          printer_name: old.printer_name,
          version_id: old.version_id,
          upload_id: old.upload_id,
          source: old.source,
          started_by: old.started_by,
          started_via: old.started_via,
          path: old.path,
          job_id: old.job_id,
          state: old.state,
          yields: JSON.stringify(old.yields),
          overrides: JSON.stringify(old.overrides),
          excluded_objects:
            old.excluded_objects === null ? null : JSON.stringify(old.excluded_objects),
          reached_at: JSON.stringify({ printing: at, [old.state]: at }),
          created_at: next.at,
          row_id: next.row?.rowId ?? null,
          credits_orders: next.row !== null,
          loop_id: next.loop.id,
          loop_pass: next.loop.pass,
          loop_mark_mm: next.loop.markMm,
          loop_mark_s: next.loop.markS,
        })
        .execute();
      const orderId = next.row?.orderId ?? null;
      const lines = Object.entries(ended.yields).map(([partId, count], position) => ({
        run_id: id,
        position,
        order_id: orderId,
        part_id: partId,
        count,
      }));
      // A run of a file unknown has no lines, whatever pass it is.
      if ((next.row !== null || ended.allocation.length > 0) && lines.length > 0) {
        await trx.insertInto('print_run_allocations').values(lines).execute();
      }
      if (ended.slots.length > 0) {
        await trx
          .insertInto('print_run_slots')
          .values(
            ended.slots.map((slot) => {
              const now =
                ended.spoolChanges.findLast((change) => change.slot === slot.slot) ?? slot;
              return {
                run_id: id,
                slot: slot.slot,
                spool_id: now.spoolId,
                filament_id: now.filamentId,
                manual: now.manual === null ? null : JSON.stringify(now.manual),
              };
            }),
          )
          .execute();
      }
      return id;
    });
    if (openedId === null) return null;
    return { ended: await this.#readOrThrow(run.id), opened: await this.#readOrThrow(openedId) };
  }

  /**
   * Moves a run on and records when; an ended run stays as it is and answers null. `printing` keeps
   * the first time the run reached it, so a resume after a pause does not move the start; every
   * other state keeps the latest time, so `paused` is the pause going on or the last one.
   */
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
        reached_at:
          state === 'printing'
            ? sql<string>`${reached}::jsonb || reached_at`
            : sql<string>`reached_at || ${reached}::jsonb`,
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
      // The job of a file that repeats its plate spans several runs.
      .where('loop_id', 'is', null)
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
    /** Only runs that rejected parts. */
    rejected?: boolean;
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
    if (filter.rejected === true) query = query.where(sql<boolean>`rejects <> '{}'::jsonb`);
    const { orderId } = filter;
    if (orderId !== undefined) {
      query = query.where((eb) =>
        eb.exists(
          eb
            .selectFrom('print_run_allocations as line')
            .select('line.run_id')
            .whereRef('line.run_id', '=', 'print_runs.id')
            .where('line.order_id', '=', orderId),
        ),
      );
    }
    const rows = await query.orderBy('created_at', 'desc').limit(filter.limit).execute();
    return this.#withLines(rows);
  }

  /** Runs of these printers that ended at or after `from` or have not ended, oldest first. */
  async since(printerIds: readonly string[], from: Date): Promise<PrintRun[]> {
    if (printerIds.length === 0) return [];
    const rows = await this.#db
      .selectFrom('print_runs')
      .selectAll()
      .where('printer_id', 'in', [...printerIds])
      .where((eb) =>
        eb.or([
          eb('state', '<>', 'ended'),
          eb(sql<Date>`(reached_at->>'ended')::timestamptz`, '>=', from),
        ]),
      )
      .orderBy('created_at')
      .execute();
    return this.#withLines(rows);
  }

  /**
   * The ended runs of these printers whose print or whose wait to be cleared reaches into the time
   * from `from` to `to`, oldest first, with what the time bars draw of them (print history spec).
   */
  async past(printerIds: readonly string[], from: Date, to: Date): Promise<PastRun[]> {
    if (printerIds.length === 0) return [];
    const rows = await this.#db
      .selectFrom('print_runs as run')
      .leftJoin('plate_versions as version', 'version.id', 'run.version_id')
      .leftJoin('plates as plate', 'plate.id', 'version.plate_id')
      .select([
        'run.id',
        'run.printer_id',
        'run.row_id',
        'run.path',
        'run.outcome',
        'run.reason',
        'run.yields',
        'run.rejects',
        'run.details',
        'run.reached_at',
        'run.settled_at',
        'run.created_at',
        'run.loop_id',
        'run.loop_pass',
        'plate.name as plate_name',
        'version.duration_s',
        sql<boolean>`run.settled_at is null and not exists (
          select 1 from print_runs later
          where later.printer_id = run.printer_id and later.state = 'ended'
            and later.created_at > run.created_at)`.as('waiting'),
      ])
      .where('run.printer_id', 'in', [...printerIds])
      .where('run.state', '=', 'ended')
      .where('run.created_at', '<', to)
      .where((eb) =>
        eb.or([
          eb(sql<Date>`(run.reached_at->>'ended')::timestamptz`, '>=', from),
          eb('run.settled_at', '>=', from),
          eb('run.settled_at', 'is', null),
        ]),
      )
      .orderBy('run.created_at')
      .execute();
    const runs = rows.flatMap((row) => {
      const reached = row.reached_at as Partial<Record<RunState, string>>;
      if (row.printer_id === null || reached.ended === undefined) return [];
      const endedAt = new Date(reached.ended);
      if (endedAt < from && row.settled_at === null && !row.waiting) return [];
      return [{ row, printerId: row.printer_id, endedAt, printingAt: reached.printing ?? null }];
    });
    if (runs.length === 0) return [];
    const changes = await this.#db
      .selectFrom('print_run_spool_changes')
      .selectAll()
      .where(
        'run_id',
        'in',
        runs.map(({ row }) => row.id),
      )
      .orderBy('position')
      .execute();
    const changed = [...new Set(changes.map((change) => change.run_id))];
    const slots =
      changed.length === 0
        ? []
        : await this.#db
            .selectFrom('print_run_slots')
            .selectAll()
            .where('run_id', 'in', changed)
            .execute();
    const changesOf = Map.groupBy(changes, (change) => change.run_id);
    const slotsOf = Map.groupBy(slots, (slot) => slot.run_id);
    const spool = (one: {
      spool_id: string | null;
      filament_id: string | null;
      manual: unknown;
    }): PastSpool => ({
      spoolId: one.spool_id,
      filamentId: one.filament_id,
      manual: one.manual as ManualFilament | null,
    });
    const sum = (counts: unknown) =>
      Object.values(counts as Record<string, number>).reduce((total, count) => total + count, 0);
    return runs.map(({ row, printerId, endedAt, printingAt }): PastRun => {
      const on = new Map(
        (slotsOf.get(row.id) ?? []).map((slot) => [slot.slot, spool(slot)] as const),
      );
      return {
        id: row.id,
        printerId,
        rowId: row.row_id,
        path: row.path,
        plateName: row.plate_name,
        slicedS: row.duration_s,
        startedAt: printingAt === null ? row.created_at : new Date(printingAt),
        printed: printingAt !== null,
        endedAt,
        outcome: row.outcome as RunOutcome,
        reason: row.reason,
        yielded: sum(row.yields),
        rejected: sum(row.rejects),
        counted: row.settled_at !== null && row.details === null,
        settledAt: row.settled_at,
        waiting: row.waiting,
        spoolChanges: (changesOf.get(row.id) ?? []).map((change) => {
          const before = on.get(change.slot) ?? null;
          const after = spool(change);
          on.set(change.slot, after);
          return { slot: change.slot, at: change.at, from: before, to: after };
        }),
        loop:
          row.loop_id === null || row.loop_pass === null
            ? null
            : { id: row.loop_id, pass: row.loop_pass },
      };
    });
  }

  /** When the first run of these printers was created; null when none printed. */
  async oldestAt(printerIds: readonly string[]): Promise<Date | null> {
    if (printerIds.length === 0) return null;
    const row = await this.#db
      .selectFrom('print_runs')
      .select((eb) => eb.fn.min('created_at').as('at'))
      .where('printer_id', 'in', [...printerIds])
      .executeTakeFirst();
    return row?.at ?? null;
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
   * Settles a run with what its clear said, in one transaction: true when it settled, false when
   * the run had settled already or does not exist, and nothing changed.
   */
  async settle(id: string, at: Date, record: RunSettlement): Promise<boolean> {
    return this.settleFrom(id, at, async () => record);
  }

  /**
   * Like `settle`, for a settlement that depends on the run: the run is read after its row is
   * locked and `decide` works out what to record from that read, so a change that committed
   * meanwhile (a bind that gave the run its parts and rejects) is not lost. `decide` runs only for
   * a run that waits.
   */
  async settleFrom(
    id: string,
    at: Date,
    decide: (run: PrintRun, trx: Transaction<Database>) => Promise<RunSettlement>,
  ): Promise<boolean> {
    return this.#db.transaction().execute(async (trx) => {
      // The row stays locked to the end, so a second settle waits here and then finds it settled.
      const row = await trx
        .selectFrom('print_runs')
        .select('settled_at')
        .where('id', '=', id)
        .forNoKeyUpdate()
        .executeTakeFirst();
      if (row === undefined || row.settled_at !== null) return false;
      const record = await decide(await this.#readOrThrow(id, trx), trx);
      return this.#recordSettlement(id, at, record, trx);
    });
  }

  async #recordSettlement(
    id: string,
    at: Date,
    record: RunSettlement,
    trx: Transaction<Database>,
  ): Promise<boolean> {
    if (!(await this.markSettled(id, at, trx))) return false;
    if (record.rejects !== undefined) await this.setRejects(id, record.rejects, trx);
    if (record.details !== undefined) await this.setDetails(id, record.details, trx);
    if (record.rejectReasonId !== undefined) {
      await this.setRejectReason(id, record.rejectReasonId, trx);
    }
    return true;
  }

  /** The runs of a loop, one for each pass, in their order. */
  async ofLoop(loopId: string): Promise<PrintRun[]> {
    const rows = await this.#db
      .selectFrom('print_runs')
      .selectAll()
      .where('loop_id', '=', loopId)
      .orderBy('loop_pass')
      .execute();
    return this.#withLines(rows);
  }

  /**
   * Runs `work` with the run's row locked (`FOR NO KEY UPDATE`, which waits for other changes of the
   * row but not for key-share locks), so two changes of one run take turns: the second sees what
   * the first wrote. The run is read after the lock is held. Answers null for a run that does not exist.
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

  /** Why the run's parts were rejected; null for no reason (reject reasons spec 4). */
  async setRejectReason(
    id: string,
    reasonId: string | null,
    within?: Transaction<Database>,
  ): Promise<void> {
    await (within ?? this.#db)
      .updateTable('print_runs')
      .set({ reject_reason_id: reasonId })
      .where('id', '=', id)
      .execute();
  }

  /**
   * The prints the reject statistics count: ended complete, cleared, with parts, begun at or after
   * `since`; each with every filament its slots began with or changed to.
   */
  async rejectRuns(since: Date): Promise<RejectRun[]> {
    const { rows } = await sql<{
      printer_id: string | null;
      plate_id: string | null;
      filament_ids: string[];
      made: number;
      rejected: number;
      reject_reason_id: string | null;
    }>`
      select * from (
        select r.printer_id, v.plate_id, r.reject_reason_id,
          array(
            select filament_id from print_run_slots
              where run_id = r.id and filament_id is not null
            union
            select filament_id from print_run_spool_changes
              where run_id = r.id and filament_id is not null
          ) as filament_ids,
          coalesce((select sum(value::numeric) from jsonb_each_text(r.yields)), 0)::float8 as made,
          coalesce((select sum(value::numeric) from jsonb_each_text(r.rejects)), 0)::float8 as rejected
        from print_runs r
        left join plate_versions v on v.id = r.version_id
        where r.outcome = 'complete' and r.settled_at is not null and r.created_at >= ${since}
      ) runs where made > 0`.execute(this.#db);
    return rows.map((row) => ({
      printerId: row.printer_id,
      plateId: row.plate_id,
      filamentIds: row.filament_ids,
      made: row.made,
      rejected: row.rejected,
      reasonId: row.reject_reason_id,
    }));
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

  /** Adds the names of plates, people, orders and parts, in a few queries. */
  async labelled(runs: PrintRun[]): Promise<LabelledRun[]> {
    if (runs.length === 0) return [];
    const ids = (values: Array<string | null>) => [
      ...new Set(values.filter((value) => value !== null)),
    ];
    const lines = runs.flatMap((run) => run.allocation);
    const versionIds = ids(runs.map((run) => run.versionId));
    const userIds = ids(runs.map((run) => run.startedBy));
    const orderIds = ids(lines.map((line) => line.orderId));
    const partIds = ids(lines.map((line) => line.partId));
    const uploadIds = ids(runs.map((run) => run.uploadId ?? null));
    const none = Promise.resolve([]);
    const [versions, users, orders, parts, kept] = await Promise.all([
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

  /**
   * Names the version of a run that began as a file unknown, with a row for each of its slots.
   * `loaded` says what each slot prints with, in place of what the run recorded before.
   */
  async identify(id: string, version: BoundVersion, loaded?: RunSlot[]): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable('print_runs')
        .set({
          version_id: version.id,
          source: 'printer',
          yields: JSON.stringify(version.yields),
          ...loopFrom(version),
        })
        .where('id', '=', id)
        .where('version_id', 'is', null)
        .executeTakeFirst();
      // A person bound the run meanwhile: its version stays.
      if (updated.numUpdatedRows === 0n) return;
      await trx
        .insertInto('print_run_slots')
        .values(
          version.slots.map(({ slot }) => {
            const known = loaded?.find((candidate) => candidate.slot === slot);
            return {
              run_id: id,
              slot,
              spool_id: known?.spoolId ?? null,
              filament_id: known?.filamentId ?? null,
              manual: known?.manual == null ? null : JSON.stringify(known.manual),
            };
          }),
        )
        .onConflict((oc) => {
          const same = oc.columns(['run_id', 'slot']);
          return loaded === undefined
            ? same.doNothing()
            : same.doUpdateSet((eb) => ({
                spool_id: eb.ref('excluded.spool_id'),
                filament_id: eb.ref('excluded.filament_id'),
                manual: eb.ref('excluded.manual'),
              }));
        })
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
    version: BoundVersion,
    allocation: AllocationLine[],
    within: Transaction<Database>,
  ): Promise<boolean> {
    const updated = await within
      .updateTable('print_runs')
      .set({
        version_id: version.id,
        yields: JSON.stringify(version.yields),
        ...loopFrom(version),
      })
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
      ...(row.row_id === null ? {} : { rowId: row.row_id }),
      ...(row.loop_id === null
        ? {}
        : {
            loop: {
              id: row.loop_id,
              pass: row.loop_pass ?? 1,
              markMm: row.loop_mark_mm ?? 0,
              markS: row.loop_mark_s ?? 0,
              auto: row.source === 'manager' && row.started_by === null && row.started_via === null,
            },
          }),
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
      ...(row.reject_reason_id === null ? {} : { rejectReasonId: row.reject_reason_id }),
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
