import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('channel_links')
    .addColumn('chat_kind', 'text', (col) =>
      col.notNull().defaultTo('private').check(sql`chat_kind in ('private', 'group')`),
    )
    .execute();
  // Telegram gives groups and channels negative chat ids; older links did not record the kind.
  await sql`update channel_links set chat_kind = 'group' where channel = 'telegram' and address like '-%'`.execute(
    db,
  );
  await describeTable(
    db,
    'channel_links',
    'Chats or spaces of a messaging channel linked to a user.',
    {
      chat_kind:
        'Whether the chat is `private` (one person) or a `group`; a group gets the farm language, a private chat its user’s.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('channel_links').dropColumn('chat_kind').execute();
}
