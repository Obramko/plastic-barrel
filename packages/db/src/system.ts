import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

const RUNNING = 'running';
const LAST_VISIT_AT = 'last_visit_at';

/**
 * Facts about the manager itself: whether it stopped cleanly, so the next start can latch every
 * printer (spec 4.7.4), and when a person last visited the farm.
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

  /** The last time a person acted on the farm (spec 2.1.8), or null before the first visit. */
  async lastVisitAt(): Promise<Date | null> {
    const row = await this.#db
      .selectFrom('system_state')
      .select('value')
      .where('key', '=', LAST_VISIT_AT)
      .executeTakeFirst();
    return typeof row?.value === 'string' ? new Date(row.value) : null;
  }

  async saveLastVisitAt(at: Date): Promise<void> {
    const value = JSON.stringify(at.toISOString());
    await this.#db
      .insertInto('system_state')
      .values({ key: LAST_VISIT_AT, value })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value }))
      .execute();
  }

  async markStopped(): Promise<void> {
    await this.#db
      .insertInto('system_state')
      .values({ key: RUNNING, value: JSON.stringify(false) })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value: JSON.stringify(false) }))
      .execute();
  }
}
