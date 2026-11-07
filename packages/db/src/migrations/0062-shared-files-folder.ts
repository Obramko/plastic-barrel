import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** A printer that takes its files from the `gcodes` folder of another (M2b spec 3.2). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .addColumn('files_from_printer_id', 'uuid', (col) =>
      col.references('printers.id').onDelete('set null'),
    )
    .execute();
  await db.schema
    .alterTable('printers')
    .addCheckConstraint('printers_files_from_another', sql`files_from_printer_id <> id`)
    .execute();
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    files_from_printer_id:
      'The printer that owns the gcodes folder this printer shares; its printer_files rows count for both. Null for a printer with a folder of its own. The owner itself never has one, so there are no chains.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('printers').dropColumn('files_from_printer_id').execute();
}
