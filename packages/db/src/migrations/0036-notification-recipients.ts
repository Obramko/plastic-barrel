import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('notifications')
    .addColumn('recipient_ids', sql`uuid[]`)
    .addColumn('to_group_chats', 'boolean', (col) => col.notNull().defaultTo(true))
    .execute();
  await describeTable(
    db,
    'notifications',
    'Events shown in the notification centre and sent to channels.',
    {
      recipient_ids:
        'The people the notification is for (H10); the centre, the event stream and the bots show it only to them. Null means everyone, as for every notification before recipients existed.',
      to_group_chats:
        'Whether the group chats get it too: every group chat whose binding covers its subject.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('notifications')
    .dropColumn('recipient_ids')
    .dropColumn('to_group_chats')
    .execute();
}
