import type { Kysely, Selectable } from 'kysely';
import type { Database, FillJobsTable } from './database.ts';

export type FillJobState = FillJobsTable['state'];

/** A search for filled beds the server runs for a person. What it asks and found is the caller's. */
export interface FillJob {
  id: string;
  userId: string;
  plateId: string;
  sourceVersionId: string;
  request: unknown;
  results: unknown;
  state: FillJobState;
  /** Why the whole job failed. */
  problem: string | null;
  /** Its place in the queue. */
  queuedAt: Date;
  endedAt: Date | null;
}

const jobOf = (row: Selectable<FillJobsTable>): FillJob => ({
  id: row.id,
  userId: row.user_id,
  plateId: row.plate_id,
  sourceVersionId: row.source_version_id,
  request: row.request,
  results: row.results,
  state: row.state,
  problem: row.problem,
  queuedAt: row.queued_at,
  endedAt: row.ended_at,
});

const UNFINISHED: FillJobState[] = ['waiting', 'running'];

/** The queue of searches for filled beds (fill the plate design 3). */
export class FillJobRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** The person's job for a plate; they have one for each. */
  async latest(userId: string, plateId: string): Promise<FillJob | null> {
    const row = await this.#db
      .selectFrom('fill_jobs')
      .selectAll()
      .where('user_id', '=', userId)
      .where('plate_id', '=', plateId)
      .executeTakeFirst();
    return row === undefined ? null : jobOf(row);
  }

  async get(id: string): Promise<FillJob | null> {
    const row = await this.#db
      .selectFrom('fill_jobs')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : jobOf(row);
  }

  /** Writes the person's job for the plate, over the one they had. */
  async put(job: Omit<FillJob, 'id'>): Promise<FillJob> {
    const values = {
      source_version_id: job.sourceVersionId,
      request: JSON.stringify(job.request),
      results: JSON.stringify(job.results),
      state: job.state,
      problem: job.problem,
      queued_at: job.queuedAt,
      ended_at: job.endedAt,
    };
    const row = await this.#db
      .insertInto('fill_jobs')
      .values({ user_id: job.userId, plate_id: job.plateId, ...values })
      .onConflict((conflict) => conflict.columns(['user_id', 'plate_id']).doUpdateSet(values))
      .returningAll()
      .executeTakeFirstOrThrow();
    return jobOf(row);
  }

  /** Changes a job; nothing happens to one that is gone. */
  async save(
    id: string,
    change: Partial<
      Pick<FillJob, 'request' | 'results' | 'state' | 'problem' | 'queuedAt' | 'endedAt'>
    >,
  ): Promise<void> {
    await this.#db
      .updateTable('fill_jobs')
      .set({
        ...(change.request === undefined ? {} : { request: JSON.stringify(change.request) }),
        ...(change.results === undefined ? {} : { results: JSON.stringify(change.results) }),
        ...(change.state === undefined ? {} : { state: change.state }),
        ...(change.problem === undefined ? {} : { problem: change.problem }),
        ...(change.queuedAt === undefined ? {} : { queued_at: change.queuedAt }),
        ...(change.endedAt === undefined ? {} : { ended_at: change.endedAt }),
      })
      .where('id', '=', id)
      .execute();
  }

  /** The job whose turn is next. */
  async next(): Promise<FillJob | null> {
    const row = await this.#db
      .selectFrom('fill_jobs')
      .selectAll()
      .where('state', '=', 'waiting')
      .orderBy('queued_at')
      .orderBy('id')
      .limit(1)
      .executeTakeFirst();
    return row === undefined ? null : jobOf(row);
  }

  /** How many jobs run or wait before this one. */
  async ahead(job: Pick<FillJob, 'id' | 'queuedAt'>): Promise<number> {
    const row = await this.#db
      .selectFrom('fill_jobs')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('id', '!=', job.id)
      .where((eb) =>
        eb.or([
          eb('state', '=', 'running'),
          eb.and([
            eb('state', '=', 'waiting'),
            eb.or([
              eb('queued_at', '<', job.queuedAt),
              eb.and([eb('queued_at', '=', job.queuedAt), eb('id', '<', job.id)]),
            ]),
          ]),
        ]),
      )
      .executeTakeFirstOrThrow();
    return Number(row.count);
  }

  /** The person's jobs that wait or run. */
  async unfinished(userId: string): Promise<FillJob[]> {
    const rows = await this.#db
      .selectFrom('fill_jobs')
      .selectAll()
      .where('user_id', '=', userId)
      .where('state', 'in', UNFINISHED)
      .orderBy('queued_at')
      .execute();
    return rows.map(jobOf);
  }

  /** Marks the jobs that ran when the server stopped. */
  async interruptRunning(at: Date): Promise<void> {
    await this.#db
      .updateTable('fill_jobs')
      .set({ state: 'interrupted', ended_at: at })
      .where('state', '=', 'running')
      .execute();
  }

  /** Deletes the jobs that ended before `before`; returns how many. */
  async removeEnded(before: Date): Promise<number> {
    const result = await this.#db
      .deleteFrom('fill_jobs')
      .where('state', 'not in', UNFINISHED)
      .where('ended_at', '<', before)
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }
}
