/**
 * What the backup command asks of the database (backup and restore design, sections 3 and 4).
 */
import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';
import { MIGRATIONS } from './migrations.ts';
import { decryptSecret, ENCRYPTED_COLUMNS, encryptSecret } from './secrets.ts';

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

/** Drops everything a first start created, so the database has no tables again. */
export async function clearFirstStart(db: Kysely<Database>): Promise<void> {
  await sql`drop schema public cascade`.execute(db);
  await sql`create schema public`.execute(db);
}

/**
 * Clients connected to this database other than the caller, such as a running server. PostgreSQL's
 * own workers are left out: autovacuum analyses the tables of a first start within about a minute.
 */
export async function otherConnections(db: Kysely<Database>): Promise<number> {
  const { rows } = await sql<{ n: number }>`
    select count(*)::int as n from pg_stat_activity
    where datname = current_database() and pid <> pg_backend_pid()
      and backend_type = 'client backend'`.execute(db);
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

async function tableExists(db: Kysely<Database>, table: string): Promise<boolean> {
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
