import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('notifications')
    .addColumn('to_private_chats', 'boolean', (col) => col.notNull().defaultTo(true))
    .execute();
  await describeTable(
    db,
    'notifications',
    'Events shown in the notification centre and sent to channels.',
    {
      to_private_chats:
        "Whether the bots send it to private chats too: each recipient's own linked chat. False keeps it to the app and the group chats (spec 4.8.8). True for every notification stored before it was recorded.",
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('notifications').dropColumn('to_private_chats').execute();
}
