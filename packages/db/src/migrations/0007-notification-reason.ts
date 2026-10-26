import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('notifications').addColumn('reason', 'text').execute();
  await describeTable(
    db,
    'notifications',
    'Events shown in the notification centre and sent to channels.',
    {
      reason:
        'Why the printer needs a check, for `needs_check` (such as `first_connection`); null for other kinds and for notifications stored before it was recorded.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('notifications').dropColumn('reason').execute();
}
