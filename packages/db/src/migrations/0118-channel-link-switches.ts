import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * What every channel gains (Google spec 6 and 10): a notifications switch, the person's own id in
 * the channel, the chat's name and settings on each linked chat; link offers a bot hands out as a
 * button; and when the channel's service last called its extension.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('channel_links')
    .addColumn('notify', 'boolean', (col) => col.notNull().defaultTo(true))
    .addColumn('actor', 'text')
    .addColumn('title', 'text')
    .addColumn('settings', 'jsonb', (col) => col.notNull().defaultTo(sql`'{}'::jsonb`))
    .execute();
  // A Telegram private chat's id is its person's user id, which is what a press in a group carries.
  await sql`update channel_links set actor = address
            where channel = 'telegram' and chat_kind = 'private'`.execute(db);
  await db.schema
    .createIndex('channel_links_actor')
    .on('channel_links')
    .columns(['channel', 'actor'])
    .where(sql.ref('actor'), 'is not', null)
    .execute();
  await describeTable(
    db,
    'channel_links',
    'Chats or spaces of a messaging channel linked to a user.',
    {
      notify:
        'Whether new notifications, visit announcements and reminders go to the chat (Google spec 6.1). Off, the chat stays linked and its commands and buttons keep working.',
      actor:
        'The person’s own id in the channel, for a private chat only: the Telegram user id, or `users/{id}` in Google Chat. A press in a group chat finds its person by it (Google spec 6.3); null for a group.',
      title:
        'The chat’s name as the channel reported it when it was linked; null when it has none.',
      settings:
        'Settings of a group chat that only some channels use, such as the Google Chat day thread (Google spec 6.6 and 8.7). Empty means every default.',
    },
  );

  await db.schema
    .createTable('channel_link_offers')
    .addColumn('token_hash', 'text', (col) => col.primaryKey())
    .addColumn('channel', 'text', (col) => col.notNull())
    .addColumn('address', 'text', (col) => col.notNull())
    .addColumn('chat_kind', 'text', (col) =>
      col.notNull().check(sql`chat_kind in ('private', 'group')`),
    )
    .addColumn('title', 'text')
    .addColumn('actor', 'text')
    .addColumn('expires_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await describeTable(
    db,
    'channel_link_offers',
    'Offers to link a chat that a channel extension shows as a button (Google spec 6.2). Whoever signs in and accepts one links the chat to themselves; an offer works once.',
    {
      token_hash: 'SHA-256 hash of the token in the button’s address; the token is never stored.',
      channel: 'Channel kind of the chat, for example `google-chat`.',
      address: 'The chat’s address in the channel.',
      chat_kind: 'Whether the chat is `private` (one person) or a `group`.',
      title: 'The chat’s name, shown on the page that accepts the offer; null when it has none.',
      actor:
        'The id in the channel of the person who asked for the offer; kept on the link of a private chat.',
      expires_at: 'When the offer stops working, 15 minutes after it was made.',
    },
  );

  await db.schema.alterTable('channel_bots').addColumn('last_event_at', 'timestamptz').execute();
  await sql`comment on column channel_bots.last_event_at is ${sql.lit(
    'When the channel’s service last called the extension, as the extension reported it (Google spec 6.5); null before any report of it.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('channel_bots').dropColumn('last_event_at').execute();
  await db.schema.dropTable('channel_link_offers').execute();
  await db.schema.dropIndex('channel_links_actor').execute();
  await db.schema
    .alterTable('channel_links')
    .dropColumn('settings')
    .dropColumn('title')
    .dropColumn('actor')
    .dropColumn('notify')
    .execute();
}
