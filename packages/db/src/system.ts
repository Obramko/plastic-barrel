import type {
  ManagerStop,
  PrinterTrail,
  PrintPreparation,
  SightBefore,
} from '@plastic-barrel/core';
import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';

const RUNNING = 'running';
/** What the last clean stop saw of the printers, until the next start takes it (spec 4.1.4). */
const LAST_STOP = 'last_stop';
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

  /** Records a clean stop together with what it saw of the printers. */
  async markStopped(stop: ManagerStop): Promise<void> {
    const kept = JSON.stringify({ at: stop.at.toISOString(), printers: stop.printers });
    await this.#db.transaction().execute(async (trx) => {
      for (const [key, value] of [
        [LAST_STOP, kept],
        [RUNNING, JSON.stringify(false)],
      ] as const) {
        await trx
          .insertInto('system_state')
          .values({ key, value })
          .onConflict((oc) => oc.column('key').doUpdateSet({ value }))
          .execute();
      }
    });
  }

  /**
   * What the last clean stop kept, deleted as it is read, so a later unclean shutdown cannot pass
   * it off as its own. A printer whose record cannot be read back is left out, which latches it.
   */
  async takeLastStop(): Promise<ManagerStop | null> {
    const row = await this.#db
      .deleteFrom('system_state')
      .where('key', '=', LAST_STOP)
      .returning('value')
      .executeTakeFirst();
    const value: unknown = row?.value;
    if (!isRecord(value) || typeof value.at !== 'string' || !isRecord(value.printers)) return null;
    const at = new Date(value.at);
    if (Number.isNaN(at.getTime())) return null;
    const printers: Record<string, SightBefore> = {};
    for (const [id, seen] of Object.entries(value.printers)) {
      if (!isSightBefore(seen)) continue;
      // A trail that cannot be read back counts as one the printer did not give, which latches it.
      const { trail, preparation, ...rest } = seen as SightBefore & {
        trail?: unknown;
        preparation?: unknown;
      };
      const prepared = preparationOf(preparation);
      printers[id] = {
        ...rest,
        ...(trail === undefined ? {} : { trail: isTrail(trail) ? trail : null }),
        ...(prepared === null ? {} : { preparation: prepared }),
      };
    }
    return { at, printers };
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

/** Whether a kept record has every field a regained sight compares; the values are compared as they are. */
function isSightBefore(value: unknown): value is SightBefore {
  if (!isRecord(value) || typeof value.connection !== 'string' || !isStringOrNull(value.klippy)) {
    return false;
  }
  const { job, health } = value;
  if (!isRecord(job) || typeof job.state !== 'string' || !isStringOrNull(job.filename))
    return false;
  if (!isRecord(health)) return false;
  const { host } = health;
  return (
    host === null ||
    (isRecord(host) && (host.bootedAtS === null || typeof host.bootedAtS === 'number'))
  );
}

/** A kept preparation with its moment read back; null for a record without a readable one. */
function preparationOf(value: unknown): PrintPreparation | null {
  if (!isRecord(value) || typeof value.at !== 'string' || !isRecord(value.targets)) return null;
  const at = new Date(value.at);
  const targets = Object.entries(value.targets).filter(
    (entry): entry is [string, number] => typeof entry[1] === 'number',
  );
  return Number.isNaN(at.getTime()) ? null : { at, targets: Object.fromEntries(targets) };
}

function isTrail(value: unknown): value is PrinterTrail {
  return (
    isRecord(value) &&
    isStringOrNull(value.lastJobId) &&
    isStringOrNull(value.config) &&
    (value.klipperSent === null || typeof value.klipperSent === 'number')
  );
}
