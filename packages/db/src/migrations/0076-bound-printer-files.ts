import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const TABLE =
  'A file the manager put on a printer or took over from it (M2b spec 3.2): how it recognises its own files and knows what it may overwrite.';

/**
 * A person can tie a file already on a printer to a plate version (M2c spec 9.1, R14). The row says
 * so with the origin `bound`; its size and time let the manager know the file again, as with any
 * recorded file.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table printer_files drop constraint printer_files_origin_check`.execute(db);
  await sql`
    alter table printer_files add constraint printer_files_origin_check
    check (origin in ('uploaded', 'adopted', 'bound'))
  `.execute(db);
  await describeTable(db, 'printer_files', TABLE, {
    origin:
      'uploaded when the manager put the file there, adopted when it took over a file already on the printer, bound when a person said an external print of the file is that version. The manager never saw a bound file’s bytes, so its sha256 is empty.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from printer_files where origin = 'bound'`.execute(db);
  await sql`alter table printer_files drop constraint printer_files_origin_check`.execute(db);
  await sql`
    alter table printer_files add constraint printer_files_origin_check
    check (origin in ('uploaded', 'adopted'))
  `.execute(db);
  await describeTable(db, 'printer_files', TABLE, {
    origin:
      'uploaded when the manager put the file there, adopted when it took over a file already on the printer.',
  });
}
