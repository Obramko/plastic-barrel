import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** The densities the farm wrote to Spoolman, so its history reads old spools right (spec 12.3). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('filament_density_corrections')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('spoolman_filament_id', 'text', (col) => col.notNull())
    .addColumn('from_density', 'double precision', (col) => col.notNull())
    .addColumn('to_density', 'double precision', (col) => col.notNull())
    .addColumn('corrected_at', 'timestamptz', (col) => col.notNull())
    .addColumn('corrected_by', 'text', (col) => col.notNull())
    .execute();
  await describeTable(
    db,
    'filament_density_corrections',
    "A filament density the farm wrote to Spoolman from the filament's used-up spools (spec 12.3). Spoolman keeps a spool's use as grams turned from length at the density of that moment, so the history needs to know which density was in effect when.",
    {
      id: 'Identifier.',
      spoolman_filament_id: "Spoolman's id of the filament, as text.",
      from_density: 'The density Spoolman had before, g/cm³.',
      to_density: 'The density the farm wrote, g/cm³.',
      corrected_at: 'When it was written.',
      corrected_by: 'The username of the person who pressed Correct, as it was then.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('filament_density_corrections').execute();
}
