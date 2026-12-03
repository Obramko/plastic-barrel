import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const TABLE =
  'A file the manager put on a printer or took over from it (M2b spec 3.2): how it recognises its own files and knows what it may overwrite.';

/** The service actions before and after "Repair, all rejected" (clear-to-repair spec 6.5). */
const BEFORE = `'cleared', 'cleared_all_rejected', 'cleared_some_rejected', 'cleared_repeat', 'spool_replaced', 'repair'`;
const AFTER = `${BEFORE}, 'repair_all_rejected'`;

const describe = (list: string) =>
  `The action of a service file the manager put on the printer: ${list}. Printing the file clears the plate, notes the spool change or puts the printer out of service, and is no print. Null for a file of a plate version.`;

/** A service file may reject the whole plate and put the printer out of service in one step. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table printer_files drop constraint printer_files_service_action_check`.execute(
    db,
  );
  await sql`
    alter table printer_files add constraint printer_files_service_action_check
    check (service_action in (${sql.raw(AFTER)}))
  `.execute(db);
  await describeTable(db, 'printer_files', TABLE, {
    service_action: describe(
      'cleared, cleared_all_rejected, cleared_some_rejected, cleared_repeat, spool_replaced, repair or repair_all_rejected',
    ),
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from printer_files where service_action = 'repair_all_rejected'`.execute(db);
  await sql`alter table printer_files drop constraint printer_files_service_action_check`.execute(
    db,
  );
  await sql`
    alter table printer_files add constraint printer_files_service_action_check
    check (service_action in (${sql.raw(BEFORE)}))
  `.execute(db);
  await describeTable(db, 'printer_files', TABLE, {
    service_action: describe(
      'cleared, cleared_all_rejected, cleared_some_rejected, cleared_repeat, spool_replaced or repair',
    ),
  });
}
