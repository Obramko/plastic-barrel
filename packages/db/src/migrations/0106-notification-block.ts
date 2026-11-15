import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const NOTIFICATIONS_DESCRIPTION = 'Events shown in the notification centre and sent to channels.';

const REASONS =
  'plate_cleared, print_started, checked, online, warning_cleared, hold_ended, block_ended, resumed, print_ended, printer_removed, printer_archived, details_entered, upload_decided, version_seen, retried, spool_replaced or spool_kept';

/**
 * Keeps the print block a notification is about, so the set and changed notifications of a block
 * close with `block_ended` once that block is lifted or runs out. Several blocks can be in force at
 * once, and their notes need not differ. The reasons list catches up with those added since it was
 * last described.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table notifications
    add column block_id uuid references print_blocks(id) on delete set null`.execute(db);
  await describeTable(db, 'notifications', NOTIFICATIONS_DESCRIPTION, {
    block_id:
      'For the print_block_* kinds: the block the notification is about, so the set and changed ones close when that block is lifted or runs out; null for other kinds and for block notifications stored before it was recorded.',
    closed_reason: `Why it closed: ${REASONS}; null while open.`,
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table notifications drop column block_id`.execute(db);
  await describeTable(db, 'notifications', NOTIFICATIONS_DESCRIPTION, {
    closed_reason:
      'Why it closed: plate_cleared, print_started, checked, online, warning_cleared, hold_ended, resumed, print_ended, printer_removed, printer_archived, details_entered or upload_decided; null while open.',
  });
}
