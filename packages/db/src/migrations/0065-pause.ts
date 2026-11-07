import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const PRINTERS_DESCRIPTION = 'A printer the farm manages, reached through one adapter.';
const NOTIFICATIONS_DESCRIPTION = 'Events shown in the notification centre and sent to channels.';

/** Keeps when a print paused and why, and logs each pause that ended (spec 4.8.7). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .addColumn('paused_at', 'timestamptz')
    .addColumn('pause_cause', 'text', (col) => col.check(sql`pause_cause in ('runout', 'jam')`))
    .execute();
  await db.schema
    .alterTable('printers')
    .addCheckConstraint(
      'printers_pause_cause_needs_time',
      sql`pause_cause is null or paused_at is not null`,
    )
    .execute();
  await describeTable(db, 'printers', PRINTERS_DESCRIPTION, {
    paused_at:
      "When the manager saw the printer's current pause begin, so the wait counts from it after a restart (spec 4.8.7); null while the job is not paused, and for a pause that began before it was recorded.",
    pause_cause:
      'Why the current pause happened, as the readings showed it while it lasted: `runout` or `jam`; null when unknown or not paused.',
  });
  await describeTable(
    db,
    'printer_log',
    'The log of each printer: one row per warning, from when it was raised until it cleared, one per change of its configuration files, and one per pause of its job, written when the pause ends.',
    {
      condition:
        'What kind of trouble, such as `host_under_voltage`, `driver_overheated` or `klipper_shutdown`; `config_changed` for a change of configuration files; `paused` for a pause of the job.',
      subject:
        'What it is about when a printer can have several, such as the stepper or the sensor; for `config_changed` the paths, comma-separated; for `paused` the cause, `runout` or `jam`, when known. Null otherwise.',
      cleared_at:
        'When it had stayed away long enough to count as cleared; null while it is still open. An `info` entry is cleared when it is written; for `paused` that is when the pause ended, and `raised_at` is when it began.',
    },
  );
  await describeTable(db, 'notifications', NOTIFICATIONS_DESCRIPTION, {
    reason:
      'Why: for `needs_check` the reason for the check (such as `first_connection`), for `printer_warning` the condition (such as `driver_overheated`), for `catalog_rate_limited` `token` when the refused requests carried a token and `anonymous` when not, for `print_paused` the cause of the pause (`runout` or `jam`) when known; null for other kinds and for notifications stored before it was recorded.',
    closed_reason:
      'Why it closed: plate_cleared, print_started, checked, online, warning_cleared, hold_ended, resumed, print_ended, printer_removed or printer_archived; null while open.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .dropColumn('paused_at')
    .dropColumn('pause_cause')
    .execute();
  await describeTable(
    db,
    'printer_log',
    'The log of each printer: one row per warning, from when it was raised until it cleared, and one per change of its configuration files.',
    {
      condition:
        'What kind of trouble, such as `host_under_voltage`, `driver_overheated` or `klipper_shutdown`; `config_changed` for a change of configuration files.',
      subject:
        'What it is about when a printer can have several, such as the stepper or the sensor; for `config_changed` the paths, comma-separated. Null otherwise.',
      cleared_at:
        'When it had stayed away long enough to count as cleared; null while it is still open. An `info` entry is cleared when it is written.',
    },
  );
  await describeTable(db, 'notifications', NOTIFICATIONS_DESCRIPTION, {
    reason:
      'Why: for `needs_check` the reason for the check (such as `first_connection`), for `printer_warning` the condition (such as `driver_overheated`), for `catalog_rate_limited` `token` when the refused requests carried a token and `anonymous` when not; null for other kinds and for notifications stored before it was recorded.',
    closed_reason:
      'Why it closed: plate_cleared, print_started, checked, online, warning_cleared, hold_ended, printer_removed or printer_archived; null while open.',
  });
}
