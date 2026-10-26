import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('notifications')
    .addColumn('hold_note', 'text')
    .addColumn('hold_by', 'text')
    .addColumn('hold_ends_at', 'timestamptz')
    .execute();
  await describeTable(
    db,
    'notifications',
    'Events shown in the notification centre and sent to channels.',
    {
      printer_name:
        'Printer name at the time, kept when the printer is deleted; empty for notifications about the whole farm, such as a clearing hold.',
      hold_note:
        'For `clearing_hold_set`, `clearing_hold_changed` and `clearing_hold_ended`: the hold’s note; null for other kinds.',
      hold_by:
        'For the clearing hold kinds: who set, changed or ended the hold; null for other kinds and when the hold ran out at its end time.',
      hold_ends_at:
        'For the clearing hold kinds: when the hold ends or ended by itself; null for other kinds and for a hold without an end time.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('notifications')
    .dropColumn('hold_note')
    .dropColumn('hold_by')
    .dropColumn('hold_ends_at')
    .execute();
}
