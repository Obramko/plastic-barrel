import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const MODES = sql.raw("'auto', 'manual', 'out_of_service'");
const REASONS = sql.raw(
  "'first_connection', 'klipper_error', 'emergency_stop', 'print_failed', 'print_cancelled', 'left_out_of_service', 'unclean_shutdown'",
);

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('printers')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('adapter', 'text', (col) => col.notNull())
    .addColumn('base_url', 'text', (col) => col.notNull())
    .addColumn('api_key_encrypted', 'text')
    .addColumn('tags', sql`text[]`, (col) => col.notNull().defaultTo(sql`'{}'`))
    .addColumn('grid_x', 'integer')
    .addColumn('grid_y', 'integer')
    .addColumn('mode', 'text', (col) =>
      col.notNull().defaultTo('auto').check(sql`mode in (${MODES})`),
    )
    .addColumn('needs_check_reason', 'text', (col) =>
      col.check(sql`needs_check_reason is null or needs_check_reason in (${REASONS})`),
    )
    .addColumn('ever_connected', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('plate_cleared', 'boolean', (col) => col.notNull().defaultTo(true))
    // Remembered so a restart does not mistake an old finished or cancelled job for a new transition.
    .addColumn('last_job_state', 'text')
    .addColumn('last_klippy', 'text')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();

  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    id: 'Printer id.',
    name: 'Display name.',
    adapter: 'Adapter that talks to the printer, for example `moonraker`.',
    base_url: 'Address of the printer API, for example the Moonraker URL.',
    api_key_encrypted:
      'Printer API key encrypted with AES-256-GCM (`PB_SECRET_KEY`); never returned by the API.',
    tags: 'Free-form tags used to match plates and queues to printers.',
    grid_x: 'Column on the location shelf grid.',
    grid_y: 'Row on the location shelf grid.',
    mode: 'Set by people: `auto` (the scheduler may use it), `manual`, `out_of_service`.',
    needs_check_reason:
      'Why the printer needs a check by a person before it may run again; null when it does not.',
    ever_connected:
      'Whether the manager has ever reached the printer; the first connection sets a check.',
    plate_cleared: 'Whether the bed is known to be empty and ready for the next print.',
    last_job_state:
      'Last job state seen, so a restart does not replay an old job as a new transition.',
    last_klippy: 'Last Klipper state seen, for the same reason.',
    created_at: 'When the printer was added.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('printers').execute();
}
