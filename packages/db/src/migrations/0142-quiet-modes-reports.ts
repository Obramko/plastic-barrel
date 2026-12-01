import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const SETTINGS =
  'Settings of a group chat that only some channels use, such as the Google Chat day thread (Google spec 6.6 and 8.7), and what the group gets of each shelf and kind of notifications (release spec 5.4)';

/**
 * Quiet hours get a mode per shelf and two reports (release spec 5.5). A person's modes and
 * report channels sit in their quiet hours; empty modes mean every shelf goes without a sound, which
 * is what quiet hours did before, so nobody's messages change. A group chat keeps its own quiet
 * hours in its settings. Each report sent is recorded, so it goes out once however many times the
 * channel looks.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('quiet_hours')
    .addColumn('modes', 'jsonb', (col) => col.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('reports', 'jsonb', (col) => col.notNull().defaultTo(sql`'{}'::jsonb`))
    .execute();
  await sql`comment on column quiet_hours.modes is ${sql.lit(
    'What each shelf (now, visit, dispatcher) does inside the quiet stretches: as_day goes out as by day, silent without a sound, report waits for the morning report. A shelf left out is silent.',
  )}`.execute(db);
  await sql`comment on column quiet_hours.reports is ${sql.lit(
    'The channels that get the evening and the morning report: {"evening": [channel], "morning": [channel]}; none when left out.',
  )}`.execute(db);
  await db.schema
    .createTable('chat_reports')
    .addColumn('channel', 'text', (col) => col.notNull())
    .addColumn('address', 'text', (col) => col.notNull())
    .addColumn('kind', 'text', (col) => col.notNull())
    .addColumn('due_at', 'timestamptz', (col) => col.notNull())
    .addColumn('sent_at', 'timestamptz', (col) => col.notNull())
    .addPrimaryKeyConstraint('chat_reports_pkey', ['channel', 'address', 'kind', 'due_at'])
    .execute();
  await describeTable(
    db,
    'chat_reports',
    'The evening and morning reports of quiet hours (release spec 5.5) that a channel took to send, one row each, so a report goes out once.',
    {
      channel: 'The messaging channel, such as telegram.',
      address: 'The chat the report went to, as the channel names it.',
      kind: 'evening or morning.',
      due_at: 'The start (evening) or end (morning) of the quiet stretch the report belongs to.',
      sent_at: 'When the channel took it.',
    },
  );
  await sql`comment on column channel_links.settings is ${sql.lit(
    `${SETTINGS}, and the group's quiet hours with their modes and reports (release spec 5.5). Empty means every default.`,
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('chat_reports').execute();
  await db.schema.alterTable('quiet_hours').dropColumn('modes').dropColumn('reports').execute();
  await sql`update channel_links set settings = settings - 'quiet'`.execute(db);
  await sql`comment on column channel_links.settings is ${sql.lit(
    `${SETTINGS}. Empty means every default.`,
  )}`.execute(db);
}
