import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

const RUNNING = 'running';

/**
 * Facts about the manager itself: whether it stopped cleanly, so the next start can latch the
 * printers it cannot vouch for (spec 4.7.4). The last visit is kept per location
 * (`locations.last_visit_at`).
 */
export class SystemStateRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** Returns true when the previous run never called `markStopped`. */
  async markRunning(): Promise<boolean> {
    return this.#db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('system_state')
        .select('value')
        .where('key', '=', RUNNING)
        .forUpdate()
        .executeTakeFirst();
      await trx
        .insertInto('system_state')
        .values({ key: RUNNING, value: JSON.stringify(true) })
        .onConflict((oc) => oc.column('key').doUpdateSet({ value: JSON.stringify(true) }))
        .execute();
      return row?.value === true;
    });
  }

  async markStopped(): Promise<void> {
    await this.#db
      .insertInto('system_state')
      .values({ key: RUNNING, value: JSON.stringify(false) })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value: JSON.stringify(false) }))
      .execute();
  }
}
