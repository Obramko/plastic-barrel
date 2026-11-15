import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * The printer's own job history, read once from Moonraker, so a printer's mileage counts what it
 * printed before the farm followed it. Every printer, the ones already here included, starts with its
 * history still to read; the server reads it when the printer is reachable.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('printers').addColumn('history_imported_at', 'timestamptz').execute();
  await sql`comment on column printers.history_imported_at is ${sql.lit(
    "When the printer's own job history was read into printer_job_history; null while it is still to read, as for a printer just added.",
  )}`.execute(db);

  await db.schema
    .createTable('printer_job_history')
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addColumn('job_id', 'text', (col) => col.notNull())
    .addColumn('filename', 'text', (col) => col.notNull())
    .addColumn('status', 'text', (col) => col.notNull())
    .addColumn('started_at', 'timestamptz', (col) => col.notNull())
    .addColumn('ended_at', 'timestamptz')
    .addColumn('printed_s', 'integer')
    .addColumn('filament_mm', 'double precision')
    .addColumn('spool_ids', sql`text[]`)
    .addColumn('imported_at', 'timestamptz', (col) => col.notNull())
    .addPrimaryKeyConstraint('printer_job_history_pkey', ['printer_id', 'job_id'])
    .execute();
  await describeTable(
    db,
    'printer_job_history',
    "A job from a printer's own history (Moonraker's server.history.list), read once so the printer's mileage and run counts reach back before the farm followed it. A job that a print run of the same printer already recorded, by its job id, or that started after the printer's first run, is counted from the run instead.",
    {
      printer_id: 'The printer whose history holds the job.',
      job_id: "Moonraker's job id, unique within the printer.",
      filename: "The file the job printed, relative to the printer's G-code folder.",
      status:
        "How the job ended, in Moonraker's words: completed, cancelled, error, klippy_shutdown, klippy_disconnect, interrupted, server_exit, or unknown for a status this code does not know.",
      started_at: 'When the job began, by the printer’s clock.',
      ended_at: 'When the job ended; null when the printer never saw it end.',
      printed_s:
        "How long the job printed, in seconds, pauses left out (Moonraker's print_duration); null when unknown.",
      filament_mm:
        "Filament the job extruded, in millimetres (Moonraker's filament_used); null when unknown.",
      spool_ids:
        "Spoolman's ids of every spool set during the job (Moonraker's spool_ids auxiliary data), as text like printer_spool_history.spool_id; null when the entry had none, as without Spoolman.",
      imported_at: 'When the farm read the job.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('printer_job_history').execute();
  await db.schema.alterTable('printers').dropColumn('history_imported_at').execute();
}
