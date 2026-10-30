import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('bed_measurements')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addColumn('kind', 'text', (col) => col.notNull().check(sql`kind in ('quick', 'controlled')`))
    .addColumn('outcome', 'text', (col) =>
      col.notNull().check(sql`outcome in ('done', 'failed', 'interrupted')`),
    )
    .addColumn('trigger', 'text', (col) =>
      col.check(sql`trigger in ('manual', 'automatic', 'forced')`),
    )
    .addColumn('started_at', 'timestamptz', (col) => col.notNull())
    .addColumn('duration_s', 'integer')
    .addColumn('bed_temperature_c', 'double precision')
    .addColumn('nozzle_temperature_c', 'double precision')
    .addColumn('points', 'jsonb')
    .addColumn('area_min', 'jsonb')
    .addColumn('area_max', 'jsonb')
    .addColumn('deviation_mm', 'double precision')
    .addColumn('limit_mm', 'double precision')
    .addColumn('error', 'text')
    .execute();
  await db.schema
    .createIndex('bed_measurements_printer_idx')
    .on('bed_measurements')
    .columns(['printer_id', 'started_at desc', 'id desc'])
    .execute();
  await describeTable(
    db,
    'bed_measurements',
    'The bed measurements of each printer: one row per quick mesh or controlled measurement, whatever its outcome.',
    {
      id: 'Measurement id.',
      printer_id: 'The printer that was measured. Deleting it deletes its measurements.',
      kind: '`quick` for the mesh the printer made before a print, `controlled` for the measurement the farm runs itself.',
      outcome: '`done`, `failed` or `interrupted`.',
      trigger:
        'What started a controlled measurement: `manual`, `automatic` or `forced`; null for quick meshes.',
      started_at: 'When the measurement began.',
      duration_s: 'How long it took, in seconds; null when it did not finish.',
      bed_temperature_c: 'The bed temperature it was measured at, in °C; null when not recorded.',
      nozzle_temperature_c:
        'The nozzle temperature it was measured at, in °C; null when not recorded.',
      points:
        'The probed heights in millimetres as a JSON array of rows, one per Y line; null when no mesh was read.',
      area_min:
        'The lowest-X, lowest-Y corner `[x, y]` of the probed area, in bed millimetres; null when unknown.',
      area_max:
        'The highest-X, highest-Y corner `[x, y]` of the probed area, in bed millimetres; null when unknown.',
      deviation_mm:
        'The highest point minus the lowest, in millimetres; null when there are no points.',
      limit_mm: 'The limit the deviation was judged against, in millimetres; null when not judged.',
      error: 'Why the measurement failed or was interrupted; null otherwise.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('bed_measurements').execute();
}
