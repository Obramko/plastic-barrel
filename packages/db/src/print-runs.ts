import {
  type AllocationLine,
  type ManualFilament,
  type PrintRun,
  type RunningWork,
  type RunOutcome,
  type RunOverrides,
  type RunSlot,
  type RunSource,
  type RunSpoolChange,
  type RunState,
  runCountsAsRunning,
} from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql } from 'kysely';
import type { Database, PrintRunsTable } from './database.ts';

/** A run about to be created. A one-off print has no version, no yields and no allocation. */
export interface NewRun {
  printerId: string;
  printerName: string;
  versionId: string | null;
  source: RunSource;
  startedBy: string | null;
  path: string | null;
  state: RunState;
  yields: Record<string, number>;
  allocation: AllocationLine[];
  slots: RunSlot[];
  overrides: RunOverrides;
  at: Date;
}

/** A run with the names a screen shows beside its ids. */
export interface LabelledRun extends Omit<PrintRun, 'allocation'> {
  plate: { id: string; name: string; versionNumber: number } | null;
  startedByName: string | null;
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
            source: input.source,
            started_by: input.startedBy,
            path: input.path,
            state: input.state,
            yields: JSON.stringify(input.yields),
            overrides: JSON.stringify(input.overrides),
            reached_at: JSON.stringify({ [input.state]: input.at.toISOString() }),
            created_at: input.at,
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
    extra: { outcome?: RunOutcome; reason?: string; path?: string } = {},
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

  async openRuns(): Promise<PrintRun[]> {
    const rows = await this.#db
      .selectFrom('print_runs')
      .selectAll()
      .where('state', '<>', 'ended')
      .orderBy('created_at')
      .execute();
    return this.#withLines(rows);
  }

  async get(id: string): Promise<PrintRun | null> {
    const row = await this.#db
      .selectFrom('print_runs')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : ((await this.#withLines([row]))[0] ?? null);
  }

  /** Runs, newest first. */
  async list(filter: {
    printerId?: string;
    versionId?: string;
    plateId?: string;
    orderId?: string;
    batchId?: string;
    limit: number;
  }): Promise<PrintRun[]> {
    let query = this.#db.selectFrom('print_runs').selectAll('print_runs');
    if (filter.printerId !== undefined) query = query.where('printer_id', '=', filter.printerId);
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

  /** The printer's runs that ended complete and have not settled (M2b plan R13), oldest first. */
  async unsettled(printerId: string): Promise<PrintRun[]> {
    const rows = await this.#db
      .selectFrom('print_runs')
      .selectAll()
      .where('printer_id', '=', printerId)
      .where('state', '=', 'ended')
      .where('outcome', '=', 'complete')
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

  async markSettled(id: string, at: Date): Promise<void> {
    await this.#db
      .updateTable('print_runs')
      .set({ settled_at: at })
      .where('id', '=', id)
      .where('settled_at', 'is', null)
      .execute();
  }

  /** Parts running prints will deliver, per batch and part (M2b spec 4.3). */
  async forBatches(batchIds: string[]): Promise<Map<string, Record<string, number>>> {
    const running = new Map<string, Record<string, number>>();
    if (batchIds.length === 0) return running;
    const rows = await this.#db
      .selectFrom('print_run_allocations as line')
      .innerJoin('print_runs as run', 'run.id', 'line.run_id')
      .select([
        'line.batch_id',
        'line.part_id',
        'line.count',
        'run.state',
        'run.outcome',
        'run.settled_at',
      ])
      .where('line.batch_id', 'in', batchIds)
      .execute();
    for (const row of rows) {
      const counts = runCountsAsRunning({
        state: row.state as RunState,
        outcome: row.outcome as RunOutcome | null,
        settledAt: row.settled_at,
      });
      if (!counts || row.batch_id === null) continue;
      const parts = running.get(row.batch_id) ?? {};
      parts[row.part_id] = (parts[row.part_id] ?? 0) + row.count;
      running.set(row.batch_id, parts);
    }
    return running;
  }

  toRunningWork(): RunningWork {
    return { forBatches: (batchIds) => this.forBatches(batchIds) };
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
    const none = Promise.resolve([]);
    const [versions, users, orders, batches, parts] = await Promise.all([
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
    ]);
    const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));
    const versionOf = byId<{ id: string; number: number; plate_id: string; name: string }>(
      versions,
    );
    const userOf = byId<{ id: string; username: string }>(users);
    const orderOf = byId<{ id: string; name: string }>(orders);
    const batchOf = byId<{ id: string; number: number }>(batches);
    const partOf = byId<{ id: string; name: string }>(parts);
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
        allocation: run.allocation.map((line) => ({
          ...line,
          orderName: line.orderId === null ? null : (orderOf.get(line.orderId)?.name ?? null),
          batchNumber: line.batchId === null ? null : (batchOf.get(line.batchId)?.number ?? null),
          partName: partOf.get(line.partId)?.name ?? '',
        })),
      };
    });
  }

  async #readOrThrow(id: string): Promise<PrintRun> {
    const run = await this.get(id);
    if (run === null) throw new Error(`Run ${id} is gone`);
    return run;
  }

  /** Names the version of a run that began as a file unknown, with a row for each of its slots. */
  async identify(
    id: string,
    version: { id: string; yields: Record<string, number>; slots: Array<{ slot: number }> },
  ): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      await trx
        .updateTable('print_runs')
        .set({ version_id: version.id, source: 'printer', yields: JSON.stringify(version.yields) })
        .where('id', '=', id)
        .execute();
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

  /** Reads the lines of many runs in three queries. */
  async #withLines(rows: Selectable<PrintRunsTable>[]): Promise<PrintRun[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const [allocations, slots, changes] = await Promise.all([
      this.#db
        .selectFrom('print_run_allocations')
        .selectAll()
        .where('run_id', 'in', ids)
        .orderBy('position')
        .execute(),
      this.#db
        .selectFrom('print_run_slots')
        .selectAll()
        .where('run_id', 'in', ids)
        .orderBy('slot')
        .execute(),
      this.#db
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
