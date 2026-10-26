import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('channel_bots')
    .addColumn('channel', 'text', (col) => col.primaryKey())
    .addColumn('username', 'text', (col) => col.notNull())
    .addColumn('reported_by', 'text', (col) => col.notNull())
    .addColumn('reported_at', 'timestamptz', (col) => col.notNull())
    .addColumn('pending_username', 'text')
    .addColumn('pending_reported_by', 'text')
    .addColumn('pending_reported_at', 'timestamptz')
    .execute();
  await describeTable(
    db,
    'channel_bots',
    'The bot account each messaging channel extension speaks as. The first report is kept; a ' +
      'different username waits as a pending change until an admin accepts it.',
    {
      channel: 'Channel kind, for example `telegram`.',
      username:
        'The bot’s username on that channel; the web builds links to the bot from it, such as a Telegram deep link.',
      reported_by:
        'Who reported the username: the API token’s name, or the user’s name for a signed-in session.',
      reported_at: 'When the username was reported.',
      pending_username:
        'A different username reported later and not yet accepted; null when nothing waits.',
      pending_reported_by: 'Who reported the pending username, as in `reported_by`.',
      pending_reported_at: 'When the pending username was last reported.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('channel_bots').execute();
}
