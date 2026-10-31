import { type Kysely, sql } from 'kysely';

// No describeTable here: the migration creates no table or column, it only renames a settings key.

/**
 * The Telegram grouping window becomes the grouping window of every channel, `notificationGroupS`
 * (notification cleanup spec 2.1). The farm keeps its value under the new name. The old key was
 * farm-only, so personal rows of it were never valid and are dropped.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`update farm_settings set key = 'notificationGroupS' where key = 'telegramGroupS'`.execute(
    db,
  );
  await sql`delete from user_settings where key = 'telegramGroupS'`.execute(db);
}

/** Gives the farm its value back under the old name; the other values of the new keys have no old home. */
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`update farm_settings set key = 'telegramGroupS' where key = 'notificationGroupS'`.execute(
    db,
  );
  await sql`delete from user_settings where key in ('notificationGroupS', 'closedMessages')`.execute(
    db,
  );
  await sql`delete from farm_settings where key = 'closedMessages'`.execute(db);
}
