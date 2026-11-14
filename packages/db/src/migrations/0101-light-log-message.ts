import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const LOG_DESCRIPTION =
  'The log of each printer: one row per warning, from when it was raised until it cleared, one per change of its configuration files, and one per pause of its job, written when the pause ends.';

/**
 * A light's device message moves out of the line of a failed `light_command` into `message`, so
 * the printer log can show the line to everyone and the message only to `lights.manage` (camera
 * light spec, section 9).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // `): failed: ` is 11 characters; the subject keeps everything up to and including `failed`.
  await sql`
    update printer_log
       set message = substr(subject, strpos(subject, '): failed: ') + 11),
           subject = left(subject, strpos(subject, '): failed: ') + 8)
     where condition = 'light_command' and strpos(subject, '): failed: ') > 0`.execute(db);
  await describeTable(db, 'printer_log', LOG_DESCRIPTION, {
    message:
      "The printer's own words, such as Klipper's shutdown reason; for `light_command`, the device's message when the command failed, which only `lights.manage` may read because it can name pins and addresses; null when there are none.",
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    update printer_log
       set subject = subject || ': ' || message,
           message = null
     where condition = 'light_command' and message is not null`.execute(db);
  await describeTable(db, 'printer_log', LOG_DESCRIPTION, {
    message: "The printer's own words, such as Klipper's shutdown reason; null when it gave none.",
  });
}
