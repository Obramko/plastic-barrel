import type { Kysely } from 'kysely';
import { type Migration, Migrator } from 'kysely/migration';
import type { Database } from './database.ts';
import * as m0001 from './migrations/0001-printers.ts';
import * as m0002 from './migrations/0002-accounts.ts';
import * as m0003 from './migrations/0003-channel-links.ts';
import * as m0004 from './migrations/0004-settings.ts';
import type { MigrationWarn } from './migrations/0005-places.ts';
import * as m0005 from './migrations/0005-places.ts';
import * as m0006 from './migrations/0006-channel-chat-kind.ts';
import * as m0007 from './migrations/0007-notification-reason.ts';
import * as m0008 from './migrations/0008-notification-reads.ts';
import * as m0009 from './migrations/0009-notifications-manage.ts';
import * as m0010 from './migrations/0010-printer-models.ts';
import * as m0011 from './migrations/0011-channel-bots.ts';
import * as m0012 from './migrations/0012-clearing-holds.ts';
import * as m0013 from './migrations/0013-notification-hold.ts';
import * as m0014 from './migrations/0014-printer-log.ts';
import * as m0015 from './migrations/0015-notification-descriptions.ts';
import * as m0016 from './migrations/0016-on-my-way.ts';
import * as m0017 from './migrations/0017-print-finished-at.ts';
import * as m0018 from './migrations/0018-config-backups.ts';
import * as m0019 from './migrations/0019-on-my-way-checks.ts';
import * as m0020 from './migrations/0020-hidden-temperature-series.ts';
import * as m0021 from './migrations/0021-hidden-cameras.ts';
import * as m0022 from './migrations/0022-setting-values.ts';
import * as m0023 from './migrations/0023-bed-measurements.ts';
import * as m0024 from './migrations/0024-notification-bed.ts';
import * as m0025 from './migrations/0025-profile-setting-values.ts';
import * as m0026 from './migrations/0026-builtin-roles.ts';

export interface MigrateOptions {
  /** Where migrations report data they could not carry over; ignored by default. */
  warn?: MigrationWarn;
}

/** Migrations in order. New ones are added here; names never change once released. */
const MIGRATIONS: Record<string, Migration> = {
  '0001-printers': m0001,
  '0002-accounts': m0002,
  '0003-channel-links': m0003,
  '0004-settings': m0004,
  '0005-places': m0005,
  '0006-channel-chat-kind': m0006,
  '0007-notification-reason': m0007,
  '0008-notification-reads': m0008,
  '0009-notifications-manage': m0009,
  '0010-printer-models': m0010,
  '0011-channel-bots': m0011,
  '0012-clearing-holds': m0012,
  '0013-notification-hold': m0013,
  '0014-printer-log': m0014,
  '0015-notification-descriptions': m0015,
  '0016-on-my-way': m0016,
  '0017-print-finished-at': m0017,
  '0018-config-backups': m0018,
  '0019-on-my-way-checks': m0019,
  '0020-hidden-temperature-series': m0020,
  '0021-hidden-cameras': m0021,
  '0022-setting-values': m0022,
  '0023-bed-measurements': m0023,
  '0024-notification-bed': m0024,
  '0025-profile-setting-values': m0025,
  '0026-builtin-roles': m0026,
};

function migrator(db: Kysely<Database>, options: MigrateOptions = {}): Migrator {
  const warn = options.warn;
  const migrations =
    warn === undefined
      ? MIGRATIONS
      : {
          ...MIGRATIONS,
          '0005-places': { ...m0005, up: (db: Kysely<unknown>) => m0005.up(db, warn) },
          '0026-builtin-roles': { ...m0026, up: (db: Kysely<unknown>) => m0026.up(db, warn) },
        };
  return new Migrator({ db, provider: { getMigrations: async () => migrations } });
}

function raise(error: unknown): void {
  if (error !== undefined) {
    throw error instanceof Error ? error : new Error(String(error));
  }
}

export async function migrateToLatest(
  db: Kysely<Database>,
  options: MigrateOptions = {},
): Promise<void> {
  raise((await migrator(db, options).migrateToLatest()).error);
}

/** Migrates up or down to the named migration; tests use it to check how a migration moves data. */
export async function migrateTo(db: Kysely<Database>, name: string): Promise<void> {
  if (!Object.hasOwn(MIGRATIONS, name)) throw new Error(`Unknown migration ${name}`);
  raise((await migrator(db).migrateTo(name)).error);
}
