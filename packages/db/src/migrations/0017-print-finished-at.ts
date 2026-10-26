import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('printers').addColumn('finished_at', 'timestamptz').execute();
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    finished_at:
      'When the manager saw the last print end and leave its plate to clear, so cooling before clearing survives a restart; null when no end is known, as for prints that ended before it was recorded.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('printers').dropColumn('finished_at').execute();
}
