import type { Kysely, Selectable } from 'kysely';
import type { Database, PausesTable } from './database.ts';

/** What a pause stops (scheduler rethink spec 11.7a). */
export const PAUSE_KINDS = ['queue', 'row', 'part', 'product'] as const;
export type PauseKind = (typeof PAUSE_KINDS)[number];

/** A pause of a queue, a row, a part or a product. */
export interface Pause {
  kind: PauseKind;
  targetId: string;
  /** When it ends by itself; null until a person resumes it. */
  until: Date | null;
  byId: string | null;
  by: string;
  at: Date;
}

function toPause(row: Selectable<PausesTable>): Pause {
  return {
    kind: row.target_kind,
    targetId: row.target_id,
    until: row.until,
    byId: row.paused_by_id,
    by: row.paused_by_name,
    at: row.paused_at,
  };
}

/** The pauses of the farm (spec 11.7). */
export class PauseRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** The pauses in force at `at`: those without an end and those that end later. */
  async inForce(at: Date): Promise<Pause[]> {
    const rows = await this.#db
      .selectFrom('pauses')
      .selectAll()
      .where((eb) => eb.or([eb('until', 'is', null), eb('until', '>', at)]))
      .orderBy('paused_at')
      .execute();
    return rows.map(toPause);
  }

  /** Every pause kept, ended ones included until they are pruned. */
  async list(): Promise<Pause[]> {
    const rows = await this.#db.selectFrom('pauses').selectAll().orderBy('paused_at').execute();
    return rows.map(toPause);
  }

  /** Pauses a target, or changes the end of its pause. */
  async pause(pause: Pause): Promise<Pause> {
    const row = await this.#db
      .insertInto('pauses')
      .values({
        target_kind: pause.kind,
        target_id: pause.targetId,
        until: pause.until,
        paused_by_id: pause.byId,
        paused_by_name: pause.by,
        paused_at: pause.at,
      })
      .onConflict((conflict) =>
        conflict.columns(['target_kind', 'target_id']).doUpdateSet({
          until: pause.until,
          paused_by_id: pause.byId,
          paused_by_name: pause.by,
          paused_at: pause.at,
        }),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
    return toPause(row);
  }

  /** Resumes a target; false when it was not paused. */
  async resume(kind: PauseKind, targetId: string): Promise<boolean> {
    const done = await this.#db
      .deleteFrom('pauses')
      .where('target_kind', '=', kind)
      .where('target_id', '=', targetId)
      .executeTakeFirst();
    return done.numDeletedRows > 0n;
  }

  /** Drops the pauses that ended before `at`. */
  async prune(at: Date): Promise<number> {
    const done = await this.#db.deleteFrom('pauses').where('until', '<=', at).executeTakeFirst();
    return Number(done.numDeletedRows);
  }
}
