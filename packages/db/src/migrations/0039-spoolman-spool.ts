import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('printers').addColumn('spoolman_spool_id', 'text').execute();
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    spoolman_spool_id:
      'The Spoolman spool last active on the printer, as the manager bound it ("spool replaced", spec 4.5.5) or Spoolman reported it; kept so no other printer is given that spool while this one is away. Null for none.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('printers').dropColumn('spoolman_spool_id').execute();
}
