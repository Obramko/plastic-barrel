import { type Kysely, sql } from 'kysely';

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
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('printers').execute();
}
