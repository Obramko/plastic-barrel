import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * When each printer could not print: out of reach, Klipper in error, or out of service. The time a
 * printer spent is split by it for the statistics per printer (12.4k): what is left after its runs,
 * its waits for a person and these spans is idle. Kept from this migration on; time before it counts
 * as idle.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('printer_downtime')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addColumn('kind', 'text', (col) =>
      col.notNull().check(sql`kind in ('offline', 'error', 'out_of_service')`),
    )
    .addColumn('started_at', 'timestamptz', (col) => col.notNull())
    .addColumn('ended_at', 'timestamptz')
    .addCheckConstraint('printer_downtime_order', sql`ended_at is null or ended_at >= started_at`)
    .execute();
  await sql`create unique index printer_downtime_open on printer_downtime (printer_id, kind) where ended_at is null`.execute(
    db,
  );
  await sql`create index printer_downtime_printer on printer_downtime (printer_id, started_at)`.execute(
    db,
  );
  await describeTable(
    db,
    'printer_downtime',
    'When a printer could not print, one row per span: the farm could not reach it, Klipper was in error, or a person set it out of service. Recorded from the farm’s side as it saw the printer change; the statistics per printer split a period into printing, waiting for a person, these spans and idle time.',
    {
      id: 'The span.',
      printer_id: 'The printer. Deleting it deletes its spans.',
      kind: '`offline` while the farm could not reach the printer or Klipper did not run, `error` while Klipper was in shutdown or error, `out_of_service` while its mode was out of service. Spans of different kinds may overlap.',
      started_at: 'When the farm first saw it.',
      ended_at:
        'When the farm saw it end; null while it lasts. One open span per printer and kind.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('printer_downtime').execute();
}
