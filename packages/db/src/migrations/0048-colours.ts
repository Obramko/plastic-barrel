import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('named_colours')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('hex', 'text', (col) => col.check(sql`hex ~ '^#[0-9a-f]{6}$'`))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`create unique index named_colours_name_unique on named_colours (lower(name))`.execute(
    db,
  );
  await describeTable(
    db,
    'named_colours',
    'A farm-wide colour name such as "black with glitter" (M2a spec 2.4). Colour rules name it; its Spoolman filaments are in colour_filaments.',
    {
      id: 'Identifier.',
      name: 'Name shown to people, unique without regard to case.',
      hex: 'A colour to show it with, as #rrggbb in lower case; null for none. It plays no part in matching.',
      created_at: 'When the colour was added.',
    },
  );

  await db.schema
    .createTable('colour_filaments')
    .addColumn('filament_id', 'text', (col) => col.primaryKey())
    .addColumn('named_colour_id', 'uuid', (col) =>
      col.notNull().references('named_colours.id').onDelete('cascade'),
    )
    .execute();
  await describeTable(
    db,
    'colour_filaments',
    'Which named colour a Spoolman filament has. A filament has at most one; one of several colours belongs to a named colour only with filaments of the same combination and kind (M2a plan R21).',
    {
      filament_id: "The filament's id in the farm's Spoolman.",
      named_colour_id: 'The named colour. Deleting it deletes its links.',
    },
  );

  await db.schema
    .createTable('filament_profiles')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('printer_profile_id', 'uuid', (col) =>
      col.notNull().references('printer_profiles.id').onDelete('cascade'),
    )
    .addColumn('material', 'text', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('filament_profiles_name_printer_profile', ['name', 'printer_profile_id'])
    .execute();
  await describeTable(
    db,
    'filament_profiles',
    "A slicer's filament preset as the gcode names it, for one printer profile (M2a spec 2.4, plan R30). The same preset name on two printer profiles is two profiles.",
    {
      id: 'Identifier.',
      name: 'The preset name as the gcode gives it, such as "Cat PLA Basic".',
      printer_profile_id:
        'The printer profile the preset belongs to. Deleting the printer profile deletes its filament profiles.',
      material: 'The material the file states for the preset, such as PLA.',
      created_at: 'When the profile was added, by hand or from a file.',
    },
  );

  await db.schema
    .createTable('filament_profile_filaments')
    .addColumn('profile_id', 'uuid', (col) =>
      col.notNull().references('filament_profiles.id').onDelete('cascade'),
    )
    .addColumn('filament_id', 'text', (col) => col.notNull())
    .addPrimaryKeyConstraint('filament_profile_filaments_pkey', ['profile_id', 'filament_id'])
    .execute();
  await describeTable(
    db,
    'filament_profile_filaments',
    'The Spoolman filaments a person linked to a filament profile as suitable for it. A profile without links says nothing about any filament.',
    {
      profile_id: 'The filament profile. Deleting it deletes its links.',
      filament_id: "The filament's id in the farm's Spoolman.",
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('filament_profile_filaments').execute();
  await db.schema.dropTable('filament_profiles').execute();
  await db.schema.dropTable('colour_filaments').execute();
  await db.schema.dropTable('named_colours').execute();
}
