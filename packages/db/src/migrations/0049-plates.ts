import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('plates')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('printer_profile_id', 'uuid', (col) =>
      col.notNull().references('printer_profiles.id'),
    )
    .addColumn('required_tags', sql`text[]`, (col) => col.notNull().defaultTo(sql`'{}'`))
    .addColumn('archived_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await describeTable(
    db,
    'plates',
    'One sliced file with the parts it prints, such as "Wand handles x4" (M2a spec 2.5). It has no colour; its versions hold the file, the yields, the slots and the role map.',
    {
      id: 'Identifier.',
      name: 'Name shown to people.',
      printer_profile_id:
        'The printer profile the file was sliced for; required, since a plate without one fits no printer. A printer profile with plates cannot be deleted.',
      required_tags: 'Tags a printer must have to print it, such as a bed size class.',
      archived_at:
        'When the plate was archived; null while active. An archived plate gives the scheduler nothing.',
      created_at: 'When the plate was added.',
    },
  );

  await db.schema
    .createTable('plate_versions')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('plate_id', 'uuid', (col) => col.notNull().references('plates.id'))
    .addColumn('number', 'integer', (col) => col.notNull())
    .addColumn('duration_s', 'integer', (col) => col.check(sql`duration_s >= 0`))
    .addColumn('bed_temp_c', 'integer')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('plate_versions_plate_number', ['plate_id', 'number'])
    .execute();
  await describeTable(
    db,
    'plate_versions',
    'An immutable version of a plate (M2a spec 2.5). Its sliced file is a stored file used with consumer plate_version and role original; a version without one never prints.',
    {
      id: 'Identifier; queued and running work keeps the version it was made with.',
      plate_id: 'The plate. A plate with versions cannot be deleted, only archived.',
      number: 'The version number within the plate, from 1.',
      duration_s: 'The print time the slicer gives, in seconds; null when unknown.',
      bed_temp_c: 'The first-layer bed temperature, in °C; null when unknown.',
      created_at: 'When the version was made.',
    },
  );

  await db.schema
    .createTable('plate_version_parts')
    .addColumn('version_id', 'uuid', (col) =>
      col.notNull().references('plate_versions.id').onDelete('cascade'),
    )
    .addColumn('part_id', 'uuid', (col) => col.notNull().references('parts.id'))
    .addColumn('count', 'integer', (col) => col.notNull().check(sql`count > 0`))
    .addPrimaryKeyConstraint('plate_version_parts_pkey', ['version_id', 'part_id'])
    .execute();
  await describeTable(
    db,
    'plate_version_parts',
    'The yields of a plate version: how many of each part one print gives.',
    {
      version_id: 'The version.',
      part_id: 'The part. A part a version yields cannot be deleted, only archived.',
      count: 'How many of the part one print gives, at least 1.',
    },
  );

  await db.schema
    .createTable('plate_version_slots')
    .addColumn('version_id', 'uuid', (col) =>
      col.notNull().references('plate_versions.id').onDelete('cascade'),
    )
    .addColumn('slot', 'integer', (col) => col.notNull().check(sql`slot >= 0`))
    .addColumn('filament_profile_id', 'uuid', (col) =>
      col.notNull().references('filament_profiles.id'),
    )
    .addColumn('grams', 'numeric', (col) => col.notNull().check(sql`grams >= 0`))
    .addPrimaryKeyConstraint('plate_version_slots_pkey', ['version_id', 'slot'])
    .execute();
  await describeTable(
    db,
    'plate_version_slots',
    "The filament slots of a plate version as the file numbers them, each with the slicer's filament profile and the grams it uses.",
    {
      version_id: 'The version.',
      slot: 'The slot index as the file numbers it, from 0.',
      filament_profile_id:
        "The filament profile the slot was sliced with, one of the plate's printer profile; it follows the plate when its printer profile changes.",
      grams: 'The grams of filament the slot uses.',
    },
  );

  await db.schema
    .createTable('plate_version_roles')
    .addColumn('version_id', 'uuid', (col) => col.notNull())
    .addColumn('part_id', 'uuid', (col) => col.notNull().references('parts.id'))
    .addColumn('role_id', 'uuid', (col) => col.notNull().references('part_roles.id'))
    .addColumn('slot', 'integer', (col) => col.notNull())
    .addPrimaryKeyConstraint('plate_version_roles_pkey', ['version_id', 'role_id'])
    .addForeignKeyConstraint(
      'plate_version_roles_slot',
      ['version_id', 'slot'],
      'plate_version_slots',
      ['version_id', 'slot'],
      (fk) => fk.onDelete('cascade'),
    )
    .execute();
  await describeTable(
    db,
    'plate_version_roles',
    "The role map of a plate version: which slot prints each colour of each part it yields. It is the plate's only link to colour.",
    {
      version_id: 'The version.',
      part_id: 'The part the colour belongs to.',
      role_id: 'The colour (role) of the part. A role a version maps cannot be removed.',
      slot: "The slot that prints it, one of the version's slots.",
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('plate_version_roles').execute();
  await db.schema.dropTable('plate_version_slots').execute();
  await db.schema.dropTable('plate_version_parts').execute();
  await db.schema.dropTable('plate_versions').execute();
  await db.schema.dropTable('plates').execute();
}
