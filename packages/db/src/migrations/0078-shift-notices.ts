import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('notifications').addColumn('private_chat_ids', sql`uuid[]`).execute();
  await describeTable(
    db,
    'notifications',
    'Events shown in the notification centre and sent to channels.',
    {
      private_chat_ids:
        "The people whose private chats get it, out of those it is for: the people on shift at the printer's location when it was created (spec 4.8.9). Null means all of them, as for every notification stored before it was recorded.",
    },
  );
  await db.schema.alterTable('locations').addColumn('last_print_start_at', 'timestamptz').execute();
  await describeTable(
    db,
    'locations',
    'Sites of the farm (spec 3.1, 5.1.7), each with its own places, printers, schedule and time zone. One default location exists from the start and cannot be deleted.',
    {
      last_print_start_at:
        'When a print last started on a printer in service at the location; null before the first. With the last visit it times the message about the next visit (spec 4.8.10).',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('locations').dropColumn('last_print_start_at').execute();
  await db.schema.alterTable('notifications').dropColumn('private_chat_ids').execute();
}
