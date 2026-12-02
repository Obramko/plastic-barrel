import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const NOTIFICATIONS_DESCRIPTION = 'Events shown in the notification centre and sent to channels.';

/**
 * Keeps the print run a notification is about, so each run that waits for the numbers of its
 * rejects has a `run_needs_details` of its own, which a chat answers for that run and which closes
 * once that run has its numbers (owner, 02.12).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table notifications
    add column run_id uuid references print_runs(id) on delete set null`.execute(db);
  await describeTable(db, 'notifications', NOTIFICATIONS_DESCRIPTION, {
    run_id:
      'For `run_needs_details`: the run that waits for the numbers of its rejects, so a chat answers that run and the notification closes once it has them; null for other kinds and for those stored before it was recorded.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table notifications drop column run_id`.execute(db);
}
