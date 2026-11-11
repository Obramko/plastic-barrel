import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

/** The file of the last job seen, so a start after an unclean shutdown knows the job it had (4.7.4). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('printers').addColumn('last_job_file', 'text').execute();
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    last_job_file:
      'The file of the job the manager last saw while Klipper was ready; null when it saw none. After an unclean shutdown a printer still printing or paused this file is adopted without a check (spec 4.7.4).',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('printers').dropColumn('last_job_file').execute();
}
