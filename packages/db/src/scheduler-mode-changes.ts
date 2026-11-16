import type { SchedulerModeSetting } from '@plastic-barrel/core';
import type { Kysely, Selectable } from 'kysely';
import type { Database, SchedulerModeChangesTable } from './database.ts';

/** One change of the scheduler mode (scheduler switch spec 7.1). */
export interface SchedulerModeChange {
  id: string;
  from: SchedulerModeSetting;
  to: SchedulerModeSetting;
  /** The account that changed it; null once that account is deleted. */
  byId: string | null;
  /** Their username at the time. */
  by: string;
  at: Date;
}

/** Every change of the scheduler mode, kept for good. */
export class SchedulerModeChangeRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async record(change: Omit<SchedulerModeChange, 'id'>): Promise<SchedulerModeChange> {
    const row = await this.#db
      .insertInto('scheduler_mode_changes')
      .values({
        from_mode: change.from,
        to_mode: change.to,
        changed_by_id: change.byId,
        changed_by_name: change.by,
        at: change.at,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toChange(row);
  }

  /** The newest change; null before the first. */
  async latest(): Promise<SchedulerModeChange | null> {
    const [row] = await this.list(1);
    return row ?? null;
  }

  /** The newest `limit` changes, newest first. */
  async list(limit: number): Promise<SchedulerModeChange[]> {
    const rows = await this.#db
      .selectFrom('scheduler_mode_changes')
      .selectAll()
      .orderBy('at', 'desc')
      .orderBy('seq', 'desc')
      .limit(limit)
      .execute();
    return rows.map(toChange);
  }
}

function toChange(row: Selectable<SchedulerModeChangesTable>): SchedulerModeChange {
  return {
    id: row.id,
    from: row.from_mode as SchedulerModeSetting,
    to: row.to_mode as SchedulerModeSetting,
    byId: row.changed_by_id,
    by: row.changed_by_name,
    at: row.at,
  };
}
