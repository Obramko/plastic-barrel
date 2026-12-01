import { type Kysely, sql } from 'kysely';

const VISIT_KEYS = ['notifyVisitTelegram', 'notifyVisitGoogleChat'];
const NEW_KEYS = [
  'notifyNowTelegram',
  'notifyVisitTelegram',
  'notifyDispatcherTelegram',
  'notifyNowGoogleChat',
  'notifyVisitGoogleChat',
  'notifyDispatcherGoogleChat',
  'notifyKinds',
];
const SETTINGS =
  'Settings of a group chat that only some channels use, such as the Google Chat day thread (Google spec 6.6 and 8.7)';

/**
 * Notifications are routed by shelf and channel (release spec 5.2 to 5.6). The fixed routing of
 * today is what the new settings give when nobody set them, so the farm keeps no values of its
 * own; the one personal choice that routing read, "print finished" in chat
 * (`printFinishedInChat`), becomes the person's Visit row in every channel, with a sound as
 * before. A group chat keeps its routing in its settings, empty by default. `down` turns a Visit
 * row that sends anything back into `printFinishedInChat` and forgets the rest.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  for (const key of VISIT_KEYS) {
    await sql`insert into user_settings (user_id, key, value)
      select user_id, ${key}, '"ring"'::jsonb from user_settings
      where key = 'printFinishedInChat' and value = '"on"'::jsonb`.execute(db);
  }
  await removeSettings(db, ['printFinishedInChat']);
  await sql`comment on column channel_links.settings is ${sql.lit(
    `${SETTINGS}, and what the group gets of each shelf and kind of notifications (release spec 5.4). Empty means every default.`,
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`insert into user_settings (user_id, key, value)
    select distinct user_id, 'printFinishedInChat', '"on"'::jsonb from user_settings
    where key = any(${VISIT_KEYS}) and value <> '"off"'::jsonb`.execute(db);
  await removeSettings(db, NEW_KEYS);
  await sql`update channel_links set settings = settings - 'shelves' - 'kinds'`.execute(db);
  await sql`comment on column channel_links.settings is ${sql.lit(
    `${SETTINGS}. Empty means every default.`,
  )}`.execute(db);
}

async function removeSettings(db: Kysely<unknown>, keys: string[]): Promise<void> {
  for (const table of ['farm_settings', 'user_settings', 'setting_values']) {
    await sql`delete from ${sql.table(table)} where key = any(${keys})`.execute(db);
  }
}
