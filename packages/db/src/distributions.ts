import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';

/** Where a folder stands in a distribution (M2b spec 3.3). */
export type DistributionTargetState =
  | 'waiting'
  | 'sending'
  | 'retry'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'dropped';

export interface DistributionTarget {
  distributionId: string;
  /** The printer that owns the folder. */
  printerId: string;
  state: DistributionTargetState;
  attempts: number;
  retryAt: Date | null;
  problem: string | null;
  told: boolean;
}

export interface StoredDistribution {
  id: string;
  plateId: string;
  versionId: string;
  startedBy: string | null;
  createdAt: Date;
  targets: DistributionTarget[];
}

/** A target with what the sender needs to know of its distribution. */
export type SendableTarget = DistributionTarget & { plateId: string; versionId: string };

/** States that may still put a file on a printer. */
const UNFINISHED: DistributionTargetState[] = ['waiting', 'sending', 'retry'];

function target(row: {
  distribution_id: string;
  printer_id: string;
  state: string;
  attempts: number;
  retry_at: Date | null;
  problem: string | null;
  told: boolean;
}): DistributionTarget {
  return {
    distributionId: row.distribution_id,
    printerId: row.printer_id,
    state: row.state as DistributionTargetState,
    attempts: row.attempts,
    retryAt: row.retry_at,
    problem: row.problem,
    told: row.told,
  };
}

/** Plate versions on their way to printers (M2b spec 3.3). */
export class DistributionRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /**
   * Sends the version to these folders: in the distribution that still has work to do, else in a new
   * one. A folder already there starts over unless it is on its way; one that has the file is
   * found to have it when its turn comes.
   */
  async add(
    input: { plateId: string; versionId: string; startedBy: string | null; printerIds: string[] },
    at: Date,
  ): Promise<string> {
    return this.#db.transaction().execute(async (trx) => {
      const open = await trx
        .selectFrom('distributions as distribution')
        .innerJoin('distribution_targets as target', 'target.distribution_id', 'distribution.id')
        .select('distribution.id')
        .where('distribution.version_id', '=', input.versionId)
        .where('target.state', 'in', [...UNFINISHED, 'failed'])
        .orderBy('distribution.created_at', 'desc')
        .limit(1)
        .executeTakeFirst();
      if (open !== undefined && input.startedBy !== null) {
        // Whoever sent last hears of what fails from here on.
        await trx
          .updateTable('distributions')
          .set({ started_by: input.startedBy })
          .where('id', '=', open.id)
          .execute();
      }
      const id =
        open?.id ??
        (
          await trx
            .insertInto('distributions')
            .values({
              plate_id: input.plateId,
              version_id: input.versionId,
              started_by: input.startedBy,
              created_at: at,
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        ).id;
      if (input.printerIds.length > 0) {
        await trx
          .insertInto('distribution_targets')
          .values(
            input.printerIds.map((printerId) => ({
              distribution_id: id,
              printer_id: printerId,
              state: 'waiting',
              updated_at: at,
            })),
          )
          .onConflict((oc) =>
            oc
              .columns(['distribution_id', 'printer_id'])
              .doUpdateSet({
                state: 'waiting',
                attempts: 0,
                retry_at: null,
                problem: null,
                told: false,
                updated_at: at,
              })
              .where('distribution_targets.state', 'in', [
                'done',
                'failed',
                'cancelled',
                'dropped',
              ]),
          )
          .execute();
      }
      return id;
    });
  }

  async get(id: string): Promise<StoredDistribution | null> {
    const row = await this.#db
      .selectFrom('distributions')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (row === undefined) return null;
    const targets = await this.#db
      .selectFrom('distribution_targets')
      .selectAll()
      .where('distribution_id', '=', id)
      .execute();
    return {
      id: row.id,
      plateId: row.plate_id,
      versionId: row.version_id,
      startedBy: row.started_by,
      createdAt: row.created_at,
      targets: targets.map(target),
    };
  }

  /** The plate's newest distribution of this version that a person still has something to see of. */
  async current(versionId: string): Promise<StoredDistribution | null> {
    const row = await this.#db
      .selectFrom('distributions as distribution')
      .innerJoin('distribution_targets as target', 'target.distribution_id', 'distribution.id')
      .select('distribution.id')
      .where('distribution.version_id', '=', versionId)
      .where('target.state', 'in', [...UNFINISHED, 'failed'])
      .orderBy('distribution.created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row === undefined ? null : this.get(row.id);
  }

  /** The targets waiting for a printer or a turn, the oldest distribution first. */
  async waiting(): Promise<SendableTarget[]> {
    const rows = await this.#db
      .selectFrom('distribution_targets as target')
      .innerJoin('distributions as distribution', 'distribution.id', 'target.distribution_id')
      .selectAll('target')
      .select(['distribution.plate_id', 'distribution.version_id'])
      .where('target.state', '=', 'waiting')
      .orderBy('distribution.created_at')
      .orderBy('target.updated_at')
      .orderBy('target.printer_id')
      .execute();
    return rows.map((row) => ({
      ...target(row),
      plateId: row.plate_id,
      versionId: row.version_id,
    }));
  }

  /**
   * Moves a target on, only from the state the caller last saw: a person's stop or a newer version
   * may have come first, and that stands. Says whether the target moved.
   */
  async move(
    distributionId: string,
    printerId: string,
    from: DistributionTargetState,
    change: {
      state: DistributionTargetState;
      attempts?: number;
      retryAt?: Date | null;
      problem?: string | null;
    },
    at: Date,
  ): Promise<boolean> {
    const moved = await this.#db
      .updateTable('distribution_targets')
      .set({
        state: change.state,
        retry_at: change.retryAt ?? null,
        problem: change.problem ?? null,
        ...(change.attempts === undefined ? {} : { attempts: change.attempts }),
        updated_at: at,
      })
      .where('distribution_id', '=', distributionId)
      .where('printer_id', '=', printerId)
      .where('state', '=', from)
      .returning('printer_id')
      .execute();
    return moved.length > 0;
  }

  /** Stops what is not done; with `printerId` only that folder. Returns the targets it stopped. */
  async cancel(id: string, printerId: string | null, at: Date): Promise<string[]> {
    const rows = await this.#db
      .updateTable('distribution_targets')
      .set({ state: 'cancelled', retry_at: null, problem: null, updated_at: at })
      .where('distribution_id', '=', id)
      .where('state', 'in', [...UNFINISHED, 'failed'])
      .$if(printerId !== null, (query) => query.where('printer_id', '=', printerId as string))
      .returning('printer_id')
      .execute();
    return rows.map((row) => row.printer_id);
  }

  /** Puts failed targets back in line; with `printerId` only that folder. */
  async retry(id: string, printerId: string | null, at: Date): Promise<number> {
    const rows = await this.#db
      .updateTable('distribution_targets')
      .set({ state: 'waiting', attempts: 0, problem: null, told: false, updated_at: at })
      .where('distribution_id', '=', id)
      .where('state', '=', 'failed')
      .$if(printerId !== null, (query) => query.where('printer_id', '=', printerId as string))
      .returning('printer_id')
      .execute();
    return rows.length;
  }

  /** Takes the failures no notification named yet; two callers never get the same one. */
  async untold(id: string): Promise<string[]> {
    const rows = await this.#db
      .updateTable('distribution_targets')
      .set({ told: true })
      .where('distribution_id', '=', id)
      .where('state', '=', 'failed')
      .where('told', '=', false)
      .returning('printer_id')
      .execute();
    return rows.map((row) => row.printer_id);
  }

  /** Puts the retries that are due in line and says which distributions they belong to. */
  async dueRetries(now: Date): Promise<string[]> {
    const rows = await this.#db
      .updateTable('distribution_targets')
      .set({ state: 'waiting', retry_at: null, updated_at: now })
      .where('state', '=', 'retry')
      .where('retry_at', '<=', now)
      .returning('distribution_id')
      .execute();
    return [...new Set(rows.map((row) => row.distribution_id))];
  }

  /** The distributions with a failure no notification named yet. */
  async withUntold(): Promise<string[]> {
    const rows = await this.#db
      .selectFrom('distribution_targets')
      .select('distribution_id')
      .distinct()
      .where('state', '=', 'failed')
      .where('told', '=', false)
      .execute();
    return rows.map((row) => row.distribution_id);
  }

  /** The next retry still to come; null for none. */
  async nextRetry(): Promise<Date | null> {
    const row = await this.#db
      .selectFrom('distribution_targets')
      .select(sql<Date | null>`min(retry_at)`.as('at'))
      .where('state', '=', 'retry')
      .executeTakeFirst();
    return row?.at ?? null;
  }

  /** After a restart nothing is on its way any more. */
  async interrupted(at: Date): Promise<void> {
    await this.#db
      .updateTable('distribution_targets')
      .set({ state: 'waiting', updated_at: at })
      .where('state', '=', 'sending')
      .execute();
  }

  /**
   * Gives up what is unfinished for this version, whose files are gone (plate current version spec
   * 5.2). Returns the targets it gave up, for stopping what is on its way.
   */
  async dropVersion(
    versionId: string,
    at: Date,
  ): Promise<Array<{ distributionId: string; printerId: string }>> {
    const rows = await this.#db
      .updateTable('distribution_targets')
      .set({ state: 'dropped', retry_at: null, updated_at: at })
      .where('state', 'in', UNFINISHED)
      .where('distribution_id', 'in', (eb) =>
        eb.selectFrom('distributions').select('id').where('version_id', '=', versionId),
      )
      .returning(['distribution_id', 'printer_id'])
      .execute();
    return rows.map((row) => ({ distributionId: row.distribution_id, printerId: row.printer_id }));
  }

  /**
   * Gives up what is unfinished for an older version of the plate; a start prints only the newest.
   * Returns the targets it gave up, for stopping what is on its way.
   */
  async dropOlder(
    plateId: string,
    versionId: string,
    at: Date,
  ): Promise<Array<{ distributionId: string; printerId: string }>> {
    const rows = await this.#db
      .updateTable('distribution_targets')
      .set({ state: 'dropped', retry_at: null, updated_at: at })
      .where('state', 'in', UNFINISHED)
      .where('distribution_id', 'in', (eb) =>
        eb
          .selectFrom('distributions')
          .select('id')
          .where('plate_id', '=', plateId)
          .where('version_id', '!=', versionId),
      )
      .returning(['distribution_id', 'printer_id'])
      .execute();
    return rows.map((row) => ({ distributionId: row.distribution_id, printerId: row.printer_id }));
  }
}
