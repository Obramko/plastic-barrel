import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

const NOTIFICATIONS_DESCRIPTION = 'Events shown in the notification centre and sent to channels.';

/** Adds `details_entered` to the reasons a notification closes (M2c spec 4: a run's details came in). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await describeTable(db, 'notifications', NOTIFICATIONS_DESCRIPTION, {
    closed_reason:
      'Why it closed: plate_cleared, print_started, checked, online, warning_cleared, hold_ended, resumed, print_ended, printer_removed, printer_archived or details_entered; null while open.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await describeTable(db, 'notifications', NOTIFICATIONS_DESCRIPTION, {
    closed_reason:
      'Why it closed: plate_cleared, print_started, checked, online, warning_cleared, hold_ended, resumed, print_ended, printer_removed or printer_archived; null while open.',
  });
}
