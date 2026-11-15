import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';

const RUNNING = 'running';
/** Prefix of the key, per printer, saying its runs' print times were read back from its history. */
const PRINT_TIMES = 'print_times_backfilled';
/** The debug log categories that are on (F74), as a JSON array of names. */
const DEBUG_CATEGORIES = 'debug_log_categories';

/** The size of the database and of its largest tables, indexes and TOAST included. */
export interface DatabaseSize {
  bytes: number;
  tables: Array<{ name: string; bytes: number }>;
}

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

  /** Whether the print times of a printer's runs were read back from its job history once. */
  async printTimesBackfilled(printerId: string): Promise<boolean> {
    const row = await this.#db
      .selectFrom('system_state')
      .select('value')
      .where('key', '=', `${PRINT_TIMES}:${printerId}`)
      .executeTakeFirst();
    return row?.value === true;
  }

  async markPrintTimesBackfilled(printerId: string): Promise<void> {
    await this.#db
      .insertInto('system_state')
      .values({ key: `${PRINT_TIMES}:${printerId}`, value: JSON.stringify(true) })
      .onConflict((oc) => oc.column('key').doNothing())
      .execute();
  }

  async markStopped(): Promise<void> {
    await this.#db
      .insertInto('system_state')
      .values({ key: RUNNING, value: JSON.stringify(false) })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value: JSON.stringify(false) }))
      .execute();
  }

  /** The names of the debug log categories that are on; the caller checks they are known. */
  async debugCategories(): Promise<string[]> {
    const row = await this.#db
      .selectFrom('system_state')
      .select('value')
      .where('key', '=', DEBUG_CATEGORIES)
      .executeTakeFirst();
    const value: unknown = row?.value;
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
  }

  async setDebugCategories(categories: readonly string[]): Promise<void> {
    const value = JSON.stringify(categories);
    await this.#db
      .insertInto('system_state')
      .values({ key: DEBUG_CATEGORIES, value })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value }))
      .execute();
  }

  /** The database's size on disk and its `limit` largest tables. */
  async databaseSize(limit: number): Promise<DatabaseSize> {
    const total = await sql<{ bytes: string }>`
      select pg_database_size(current_database()) as bytes`.execute(this.#db);
    const tables = await sql<{ name: string; bytes: string }>`
      select c.relname as name, pg_total_relation_size(c.oid) as bytes
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind = 'r' and n.nspname = current_schema()
      order by pg_total_relation_size(c.oid) desc, c.relname
      limit ${limit}`.execute(this.#db);
    return {
      bytes: Number(total.rows[0]?.bytes ?? 0),
      tables: tables.rows.map((row) => ({ name: row.name, bytes: Number(row.bytes) })),
    };
  }
}
