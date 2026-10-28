import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .addColumn('hidden_cameras', sql`text[]`, (col) => col.notNull().defaultTo(sql`'{}'`))
    .execute();
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    hidden_cameras:
      'Cameras, by the name the printer gives them, that the printer page leaves out for everyone; empty to show all. A camera the printer adds later is shown.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('printers').dropColumn('hidden_cameras').execute();
}
