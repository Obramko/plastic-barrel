import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('channel_link_codes')
    .addColumn('code_hash', 'text', (col) => col.primaryKey())
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('channel', 'text', (col) => col.notNull())
    .addColumn('expires_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await db.schema
    .createTable('channel_links')
    .addColumn('channel', 'text', (col) => col.notNull())
    .addColumn('address', 'text', (col) => col.notNull())
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('locale', 'text')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .addPrimaryKeyConstraint('channel_links_pk', ['channel', 'address'])
    .execute();

  await describeTable(
    db,
    'channel_link_codes',
    'One-time codes that link a chat or space to a user.',
    {
      code_hash: 'SHA-256 hash of the code; the code is shown once and never stored.',
      user_id: 'The user the code links to.',
      channel: 'Channel kind the code is for, for example `telegram`.',
      expires_at: 'When the code stops working.',
    },
  );
  await describeTable(
    db,
    'channel_links',
    'Chats or spaces of a messaging channel linked to a user.',
    {
      channel: 'Channel kind, for example `telegram`.',
      address: 'Chat or space id within the channel.',
      user_id: 'The linked user; messages follow this user’s permissions.',
      locale:
        'Language code the chat reported when it was linked, for message texts; null if unknown.',
      created_at: 'When the link was made.',
    },
  );

  await sql`update roles set permissions = array_append(permissions, 'channels.link') where name = 'admin'`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`update roles set permissions = array_remove(permissions, 'channels.link')`.execute(db);
  await db.schema.dropTable('channel_links').execute();
  await db.schema.dropTable('channel_link_codes').execute();
}
