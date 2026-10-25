import { randomBytes } from 'node:crypto';
import type { Kysely } from 'kysely';
import pg from 'pg';
import { createDatabase, type Database } from './database.ts';
import { migrateToLatest } from './migrations.ts';

const DEFAULT_URL = 'postgres://postgres:postgres@127.0.0.1:54329/postgres';

export interface TestDatabase {
  db: Kysely<Database>;
  drop(): Promise<void>;
}

/** A throwaway, migrated database for one test file. Needs the development database (`pnpm db:up`). */
export async function createTestDatabase(): Promise<TestDatabase> {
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
  await migrateToLatest(db);
  return {
    db,
    async drop() {
      await db.destroy();
      await admin.query(`drop database if exists ${name} with (force)`);
      await admin.end();
    },
  };
}
