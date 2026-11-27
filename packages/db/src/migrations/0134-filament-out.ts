import { type Kysely, sql } from 'kysely';

/**
 * The filament ran out while a printer printed on after its sensor saw the end (F213 design 4.5).
 * Many firmwares switch the sensor off outside prints, so the mark outlives a restart of the manager.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .addColumn('filament_out', 'boolean', (col) => col.notNull().defaultTo(false))
    .execute();
  await sql`comment on column printers.filament_out is ${sql.lit(
    'The filament ran out while the printer printed on after its sensor saw the end, and nothing says it was loaded since: no print starts until a switched-on sensor reads filament or a spool change is recorded.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('printers').dropColumn('filament_out').execute();
}
