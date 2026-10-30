import { randomBytes } from 'node:crypto';
import { type Kysely, sql } from 'kysely';
import pg from 'pg';
import { createDatabase, type Database } from './database.ts';
import { migrateTo, migrateToLatest } from './migrations.ts';

const DEFAULT_URL = 'postgres://postgres:postgres@127.0.0.1:54329/postgres';

export interface TestDatabase {
  db: Kysely<Database>;
  drop(): Promise<void>;
}

export interface TestDatabaseOptions {
  /** Stop at this migration instead of the latest, to fill old tables before migrating further. */
  migrateTo?: string;
}

/** A throwaway, migrated database for one test file. Needs the development database (`pnpm db:up`). */
export async function createTestDatabase(options: TestDatabaseOptions = {}): Promise<TestDatabase> {
  const adminUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_URL;
  const admin = new pg.Client({ connectionString: adminUrl });
  try {
    await admin.connect();
  } catch (error) {
    throw new Error(
      `Cannot reach the test database at ${adminUrl}. Start the development database with \`pnpm db:up\`.`,
      { cause: error },
    );
  }
  const name = `pb_test_${randomBytes(6).toString('hex')}`;
  await admin.query(`create database ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const db = createDatabase(url.toString());
  if (options.migrateTo === undefined) await migrateToLatest(db);
  else await migrateTo(db, options.migrateTo);
  return {
    db,
    async drop() {
      await db.destroy();
      // The pool resolves before its sockets are gone. Dropping with FORCE right away kills those
      // backends, and the dying client raises an uncaught FATAL error, so wait for them first.
      for (let i = 0; i < 100; i++) {
        const { rows } = await admin.query(
          'select count(*)::int as n from pg_stat_activity where datname = $1',
          [name],
        );
        if (rows[0]?.n === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await admin.query(`drop database if exists ${name} with (force)`);
      await admin.end();
    },
  };
}

/**
 * Inserts a user with plain SQL, so it works on a database left at an older migration, where the
 * repository's queries may not fit the tables yet. Returns the user id.
 */
export async function insertOldUser(
  db: Kysely<Database>,
  username: string,
  roles: string[],
): Promise<string> {
  const { rows } = await sql<{ id: string }>`insert into users (username, password_hash)
    values (${username}, 'hash') returning id`.execute(db);
  const id = rows[0]?.id as string;
  for (const role of roles) {
    await sql`insert into user_roles (user_id, role) values (${id}, ${role})`.execute(db);
  }
  return id;
}
