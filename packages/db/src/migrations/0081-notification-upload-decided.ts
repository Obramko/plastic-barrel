import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const NOTIFICATIONS_DESCRIPTION = 'Events shown in the notification centre and sent to channels.';

/**
 * Adds `upload_decided` to the reasons a notification closes (M2b spec 9: a waiting upload was
 * confirmed or discarded) and closes the waiting notices of uploads decided before it existed.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await describeTable(db, 'notifications', NOTIFICATIONS_DESCRIPTION, {
    closed_reason:
      'Why it closed: plate_cleared, print_started, checked, online, warning_cleared, hold_ended, resumed, print_ended, printer_removed, printer_archived, details_entered or upload_decided; null while open.',
  });
  await sql`
    update notifications n
    set closed_at = coalesce(u.decided_at, now()), closed_reason = 'upload_decided'
    from plate_uploads u
    where n.kind = 'upload_waiting' and n.closed_at is null
      and u.id::text = n.upload->>'uploadId' and u.state <> 'waiting'`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    update notifications set closed_at = null, closed_reason = null
    where closed_reason = 'upload_decided'`.execute(db);
  await describeTable(db, 'notifications', NOTIFICATIONS_DESCRIPTION, {
    closed_reason:
      'Why it closed: plate_cleared, print_started, checked, online, warning_cleared, hold_ended, resumed, print_ended, printer_removed, printer_archived or details_entered; null while open.',
  });
}
