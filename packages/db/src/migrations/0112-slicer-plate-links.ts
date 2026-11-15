import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * Links from a plate of a slicer project to a plate of the farm, and the slicer plate an upload came
 * from (OrcaSlicer plugin design, release 2).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('slicer_plate_links')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('printer_profile_id', 'uuid', (col) =>
      col.notNull().references('printer_profiles.id').onDelete('cascade'),
    )
    .addColumn('project_name', 'text', (col) => col.notNull())
    .addColumn('plate_key', 'text', (col) => col.notNull())
    .addColumn('plate_id', 'uuid', (col) =>
      col.notNull().references('plates.id').onDelete('cascade'),
    )
    .addColumn('made_by', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('made_at', 'timestamptz', (col) => col.notNull())
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull())
    .addUniqueConstraint('slicer_plate_links_key', [
      'printer_profile_id',
      'project_name',
      'plate_key',
    ])
    .execute();
  await db.schema
    .createIndex('slicer_plate_links_plate')
    .on('slicer_plate_links')
    .column('plate_id')
    .execute();
  await describeTable(
    db,
    'slicer_plate_links',
    'A plate of a slicer project linked to a plate of the farm (OrcaSlicer plugin design, release 2): a send of that slicer plate through a slicer address of the profile goes to the linked plate. One link per profile, project and plate key.',
    {
      id: 'The link.',
      printer_profile_id:
        'The printer profile of the slicer address the plate was sent through; deleting the profile deletes the link.',
      project_name:
        'The slicer project’s name, as the slicer names the job (the project’s file name).',
      plate_key:
        'The plate within the project: its name when the person named it in the slicer, otherwise its number as `#1`.',
      plate_id: 'The farm plate the slicer plate goes to; deleting the plate deletes the link.',
      made_by: 'Who made or last moved the link; null when that account is gone.',
      made_at: 'When the link was made.',
      updated_at: 'When the link was made or last moved to another plate.',
    },
  );

  await db.schema.alterTable('plate_uploads').addColumn('slicer_plate', 'jsonb').execute();
  await sql`comment on column plate_uploads.slicer_plate is ${sql.lit(
    'The slicer plate a file was sent from by the OrcaSlicer plugin: `projectName`, `plateKey`, `remember` (the send asked to link it to the plate it is confirmed into) and `newPlateName` (the new plate the send asked for, or null). Null for a file sent otherwise.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('plate_uploads').dropColumn('slicer_plate').execute();
  await db.schema.dropTable('slicer_plate_links').execute();
}
