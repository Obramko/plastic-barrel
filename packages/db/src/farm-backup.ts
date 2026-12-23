/**
 * What the backup command asks of the database (backup and restore design, sections 3 and 4).
 */
import { type Kysely, sql } from 'kysely';
import { noteRestore, type RestoreNote } from './after-restore.ts';
import type { Database } from './database.ts';
import { MIGRATIONS } from './migrations.ts';
import { decryptSecret, ENCRYPTED_COLUMNS, encryptSecret } from './secrets.ts';
import { SERVER_LOCK_KEY } from './server-lock.ts';

/** Where the farm that is being replaced waits until the restored one is complete. */
const ASIDE = 'pb_before_restore';

/** What `inspectFarm` found: whether an archive may be restored into this database. */
export type FarmContents =
  | { state: 'no_tables' }
  | { state: 'first_start' }
  | { state: 'holds_data'; reason: string };

/**
 * The tables a farm that has only been through a first start leaves empty. The start itself fills
 * others (built-in roles, the default location and queue, settings), which a restore replaces.
 */
const EMPTY_AFTER_FIRST_START = [
  'printers',
  'stored_files',
  'parts',
  'products',
  'customers',
  'orders',
] as const;

/** The newest migration applied to the database, or null when it was never migrated. */
export async function lastAppliedMigration(db: Kysely<Database>): Promise<string | null> {
  if (!(await tableExists(db, 'kysely_migration'))) return null;
  const { rows } = await sql<{ name: string }>`
    select name from kysely_migration order by name desc limit 1`.execute(db);
  return rows[0]?.name ?? null;
}

/** Whether this build has the migration, that is whether it can run a database migrated to it. */
export function isKnownMigration(name: string): boolean {
  return Object.hasOwn(MIGRATIONS, name);
}

export async function inspectFarm(db: Kysely<Database>): Promise<FarmContents> {
  const { rows } = await sql<{ n: number }>`
    select count(*)::int as n from pg_class where relnamespace = 'public'::regnamespace`.execute(
    db,
  );
  if (rows[0]?.n === 0) return { state: 'no_tables' };
  if (!(await tableExists(db, 'kysely_migration'))) {
    return { state: 'holds_data', reason: 'tables that are not a Plastic Barrel farm' };
  }
  const users = await countRows(db, 'users');
  if (users > 1) return { state: 'holds_data', reason: `users: ${users}` };
  for (const table of EMPTY_AFTER_FIRST_START) {
    const n = await countRows(db, table);
    if (n > 0) return { state: 'holds_data', reason: `${table}: ${n}` };
  }
  return { state: 'first_start' };
}

/**
 * Moves the farm's tables out of the way, so an archive loads into a database without tables. Until
 * `commitRestore`, `putBack` brings them back as they were (restore over a farm design, section 4).
 */
export async function setAside(db: Kysely<Database>): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql`alter schema public rename to ${sql.id(ASIDE)}`.execute(trx);
    await sql`create schema public`.execute(trx);
  });
}

/** Whether a restore set a farm aside and did not finish. */
export async function setAsideFarm(db: Kysely<Database>): Promise<boolean> {
  const { rows } = await sql<{ found: boolean }>`
    select to_regnamespace(${ASIDE}) is not null as found`.execute(db);
  return rows[0]?.found === true;
}

/** Puts back the farm that was set aside, in place of whatever was loaded; false when there is none. */
export async function putBack(db: Kysely<Database>): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    if (!(await setAsideFarm(trx))) return false;
    await sql`drop schema public cascade`.execute(trx);
    await sql`alter schema ${sql.id(ASIDE)} rename to public`.execute(trx);
    return true;
  });
}

/** Makes the loaded farm the one: leaves `note` for its next start and drops the farm set aside. */
export async function commitRestore(db: Kysely<Database>, note: RestoreNote): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await noteRestore(trx, note);
    await sql`drop schema ${sql.id(ASIDE)} cascade`.execute(trx);
  });
}

/**
 * Clients connected to this database other than the caller, such as a running server. PostgreSQL's
 * own workers are left out: autovacuum analyses the tables of a first start within about a minute.
 * So is the session that holds the server lock: a restore takes the lock before it asks, so that
 * session is its own.
 */
export async function otherConnections(db: Kysely<Database>): Promise<number> {
  const { rows } = await sql<{ n: number }>`
    select count(*)::int as n from pg_stat_activity
    where datname = current_database() and pid <> pg_backend_pid()
      and backend_type = 'client backend'
      and pid not in (
        select pid from pg_locks
        where locktype = 'advisory' and granted
          and database = (select oid from pg_database where datname = current_database())
          and classid = 0 and objid = ${SERVER_LOCK_KEY} and objsubid = 1)`.execute(db);
  return rows[0]?.n ?? 0;
}

/**
 * Decrypts every stored secret with `from`, the key of the farm an archive came from, and encrypts it
 * with `to`, this server's key, in one transaction (backup and restore design, 6.3). A secret that
 * does not open with `from` stops it with nothing changed. Answers how many secrets it moved.
 */
export async function reencryptSecrets(
  db: Kysely<Database>,
  from: Buffer,
  to: Buffer,
): Promise<number> {
  return db.transaction().execute(async (trx) => {
    let moved = 0;
    for (const { table, column, id } of ENCRYPTED_COLUMNS) {
      // An archive made before the table existed has nothing in it.
      if (!(await tableExists(trx, table))) continue;
      const { rows } = await sql<{ id: string; value: string }>`
        select ${sql.ref(id)}::text as id, ${sql.ref(column)} as value from ${sql.table(table)}
        where ${sql.ref(column)} is not null`.execute(trx);
      for (const row of rows) {
        const value = encryptSecret(decryptSecret(row.value, from), to);
        await sql`update ${sql.table(table)} set ${sql.ref(column)} = ${value}
          where ${sql.ref(id)}::text = ${row.id}`.execute(trx);
        moved += 1;
      }
    }
    return moved;
  });
}

export async function tableExists(db: Kysely<Database>, table: string): Promise<boolean> {
  const { rows } = await sql<{ name: string | null }>`
    select to_regclass(${`public.${table}`})::text as name`.execute(db);
  return rows[0]?.name != null;
}

/** Rows in `table`; 0 when a database at an older migration does not have it yet. */
async function countRows(db: Kysely<Database>, table: string): Promise<number> {
  if (!(await tableExists(db, table))) return 0;
  const { rows } = await sql<{ n: number }>`
    select count(*)::int as n from ${sql.table(table)}`.execute(db);
  return rows[0]?.n ?? 0;
}
