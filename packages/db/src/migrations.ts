import type { Kysely } from 'kysely';
import { type Migration, Migrator } from 'kysely/migration';
import type { Database } from './database.ts';
import * as m0001 from './migrations/0001-printers.ts';
import * as m0002 from './migrations/0002-accounts.ts';
import * as m0003 from './migrations/0003-channel-links.ts';

/** Migrations in order. New ones are added here; names never change once released. */
const MIGRATIONS: Record<string, Migration> = {
  '0001-printers': m0001,
  '0002-accounts': m0002,
  '0003-channel-links': m0003,
};

export async function migrateToLatest(db: Kysely<Database>): Promise<void> {
  const migrator = new Migrator({
    db,
    provider: { getMigrations: async () => MIGRATIONS },
  });
  const { error } = await migrator.migrateToLatest();
  if (error !== undefined) {
    throw error instanceof Error ? error : new Error(String(error));
  }
}
