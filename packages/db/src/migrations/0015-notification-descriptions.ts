import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

const TABLE = 'Events shown in the notification centre and sent to channels.';

const IMAGES =
  'Pictures the manager serves itself: model pictures and printer photos, stored once per content.';

export async function up(db: Kysely<unknown>): Promise<void> {
  // Storing a picture again now refreshes `created_at`, and pruning reads it.
  await describeTable(db, 'images', IMAGES, {
    created_at:
      'When the picture was last stored; pruning keeps a picture nobody shows for five minutes after that.',
  });
  await describeTable(db, 'notifications', TABLE, {
    printer_id:
      'The printer it is about; null after the printer is deleted and for notifications about the whole farm, such as `catalog_rate_limited` and the clearing hold kinds.',
    reason:
      'Why: for `needs_check` the reason for the check (such as `first_connection`), for `printer_warning` the condition (such as `driver_overheated`), for `catalog_rate_limited` `token` when the refused requests carried a token and `anonymous` when not; null for other kinds and for notifications stored before it was recorded.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await describeTable(db, 'images', IMAGES, { created_at: 'When the picture was first stored.' });
  await describeTable(db, 'notifications', TABLE, {
    printer_id: 'The printer it is about; null after the printer is deleted.',
    reason:
      'Why: for `needs_check` the reason for the check (such as `first_connection`), for `printer_warning` the condition (such as `driver_overheated`); null for other kinds and for notifications stored before it was recorded.',
  });
}
