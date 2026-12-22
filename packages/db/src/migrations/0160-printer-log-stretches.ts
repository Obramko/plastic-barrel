import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const TABLE =
  'The log of each printer: one row per warning, from when it was raised until it cleared, one per change of its configuration files, one per pause of its job, written when the pause ends, and one per time it waited for a check or was off the network.';

/**
 * The log also keeps how long a printer waited for a check and was off the network (print history
 * spec, Data and API). The index finds what lasted into a range of time, for the time bars.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create index printer_log_stretches on printer_log (printer_id, cleared_at)
    where condition in ('paused', 'needs_check', 'offline')`.execute(db);
  await describeTable(db, 'printer_log', TABLE, {
    condition:
      'What kind of trouble, such as `host_under_voltage`, `driver_overheated` or `klipper_shutdown`; `config_changed` for a change of configuration files; `paused` for a pause of the job; `needs_check` for the time the printer waited for a check; `offline` for the time the farm could not reach it, once longer than `linkLossIdleS`; `klipper_restarted` for the moment Klipper ran again after it had stopped.',
    subject:
      'What it is about when a printer can have several, such as the stepper or the sensor; for `config_changed` the paths, comma-separated; for `paused` the cause, `runout` or `jam`, when known; for `needs_check` the reason, such as `print_failed`. Null otherwise.',
    cleared_at:
      'When it had stayed away long enough to count as cleared; null while it is still open. An `info` entry is cleared when it is written, except `needs_check` and `offline`, which stay open while they last; for `paused` that is when the pause ended, and `raised_at` is when it began.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index printer_log_stretches`.execute(db);
  await sql`delete from printer_log
    where condition in ('needs_check', 'offline', 'klipper_restarted')`.execute(db);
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
}
