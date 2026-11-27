import type { Kysely, Selectable } from 'kysely';
import type { Database, SchedulerModeChangesTable } from './database.ts';

/**
 * A mode a change of the scheduler mode recorded: the setting's values now, `off` and `on`
 * (automatic starts, scheduler rethink spec 11.6c), and the old engine's `shadow` that the history
 * keeps.
 */
export const RECORDED_SCHEDULER_MODES = ['off', 'on', 'shadow'] as const;
export type RecordedSchedulerMode = (typeof RECORDED_SCHEDULER_MODES)[number];

/** One change of the scheduler mode (scheduler switch spec 7.1). */
export interface SchedulerModeChange {
  id: string;
  from: RecordedSchedulerMode;
  to: RecordedSchedulerMode;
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
    from: row.from_mode as RecordedSchedulerMode,
    to: row.to_mode as RecordedSchedulerMode,
    byId: row.changed_by_id,
    by: row.changed_by_name,
    at: row.at,
  };
}
