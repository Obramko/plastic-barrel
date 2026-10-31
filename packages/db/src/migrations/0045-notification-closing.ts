import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('notifications')
    .addColumn('closed_at', 'timestamptz')
    .addColumn('closed_reason', 'text')
    .execute();
  await db.schema
    .alterTable('notifications')
    .addCheckConstraint(
      'notifications_closed_together',
      sql`(closed_at is null) = (closed_reason is null)`,
    )
    .execute();
  await sql`create index notifications_open_kind on notifications (kind) where closed_at is null`.execute(
    db,
  );
  await describeTable(
    db,
    'notifications',
    'Events shown in the notification centre and sent to channels.',
    {
      closed_at:
        'When the state the notification describes ended and it closed by itself (notification cleanup spec 1.2); null while it is open and for kinds that never close. A closed notification stays in the history and is unread for nobody.',
      closed_reason:
        'Why it closed: plate_cleared, print_started, checked, online, warning_cleared, hold_ended, printer_removed or printer_archived; null while open.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index notifications_open_kind`.execute(db);
  await db.schema
    .alterTable('notifications')
    .dropConstraint('notifications_closed_together')
    .execute();
  await db.schema
    .alterTable('notifications')
    .dropColumn('closed_at')
    .dropColumn('closed_reason')
    .execute();
}
