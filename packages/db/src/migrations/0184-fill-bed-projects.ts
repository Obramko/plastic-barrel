import { type Kysely, sql } from 'kysely';

/** The slicer project of a filled bed, kept while its plate waits for a file (fill the plate design 6). */
export async function up(db: Kysely<unknown>): Promise<void> {
  // No foreign key, as for an upload's project: the use holds the bytes.
  await db.schema
    .alterTable('fill_beds')
    .addColumn('project_sha256', 'text')
    .addColumn('project_plate', 'integer')
    .addColumn('project_plates', 'integer')
    .execute();
  await sql`comment on column fill_beds.project_sha256 is ${sql.lit(
    'The slicer project 3MF with this bed, used with consumer fill_bed and role project. Released with the plate or once the plate has a version. Null when the farm has none, as for a bed laid out before it kept them.',
  )}`.execute(db);
  await sql`comment on column fill_beds.project_plate is ${sql.lit(
    'Which plate of that project the bed is, from 1; null without a project.',
  )}`.execute(db);
  await sql`comment on column fill_beds.project_plates is ${sql.lit(
    'How many plates that project has; null without a project.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from file_usage where consumer = 'fill_bed'`.execute(db);
  await db.schema
    .alterTable('fill_beds')
    .dropColumn('project_plates')
    .dropColumn('project_plate')
    .dropColumn('project_sha256')
    .execute();
}
