import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const TABLE =
  'A file the manager put on a printer or took over from it (M2b spec 3.2): how it recognises its own files and knows what it may overwrite.';

/**
 * A recorded file may be a service file (M2c spec 5.1): the manager knows it by its path, so a job
 * of it acts on the plate and is no print.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printer_files')
    .addColumn('service_action', 'text', (col) =>
      col.check(
        sql`service_action in ('cleared', 'cleared_all_rejected', 'cleared_some_rejected', 'cleared_repeat', 'spool_replaced')`,
      ),
    )
    .execute();
  await describeTable(db, 'printer_files', TABLE, {
    service_action:
      'The action of a service file the manager put on the printer: cleared, cleared_all_rejected, cleared_some_rejected, cleared_repeat or spool_replaced. Printing the file clears the plate or notes the spool change and is no print. Null for a file of a plate version.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('printer_files').dropColumn('service_action').execute();
}
