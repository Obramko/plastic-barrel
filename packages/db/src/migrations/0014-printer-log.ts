import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('printer_log')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addColumn('condition', 'text', (col) => col.notNull())
    .addColumn('subject', 'text')
    .addColumn('severity', 'text', (col) =>
      col.notNull().check(sql`severity in ('warning', 'critical')`),
    )
    .addColumn('message', 'text')
    .addColumn('value', 'double precision')
    .addColumn('raised_at', 'timestamptz', (col) => col.notNull())
    .addColumn('cleared_at', 'timestamptz')
    .execute();
  await db.schema
    .createIndex('printer_log_printer_idx')
    .on('printer_log')
    .columns(['printer_id', 'raised_at desc', 'id desc'])
    .execute();
  await describeTable(
    db,
    'printer_log',
    'The error log of each printer: one row per warning, from when it was raised until it cleared.',
    {
      id: 'Log entry id.',
      printer_id: 'The printer that reported it.',
      condition:
        'What kind of trouble, such as `host_under_voltage`, `driver_overheated` or `klipper_shutdown`.',
      subject:
        'What it is about when a printer can have several, such as the stepper or the sensor; null otherwise.',
      severity: '`warning` or `critical`.',
      message:
        "The printer's own words, such as Klipper's shutdown reason; null when it gave none.",
      value: 'The measured value, such as a temperature in °C, when there is one.',
      raised_at: 'When the manager first saw it.',
      cleared_at:
        'When it had stayed away long enough to count as cleared; null while it is still open.',
    },
  );
  await describeTable(
    db,
    'notifications',
    'Events shown in the notification centre and sent to channels.',
    {
      reason:
        'Why: for `needs_check` the reason for the check (such as `first_connection`), for `printer_warning` the condition (such as `driver_overheated`); null for other kinds and for notifications stored before it was recorded.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('printer_log').execute();
  await describeTable(
    db,
    'notifications',
    'Events shown in the notification centre and sent to channels.',
    {
      reason:
        'Why the printer needs a check, for `needs_check` (such as `first_connection`); null for other kinds and for notifications stored before it was recorded.',
    },
  );
}
