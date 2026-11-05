import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** Each printer profile may have a slicer endpoint with its own address and key (M2b spec 2.6). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('slicer_endpoints')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('printer_profile_id', 'uuid', (col) =>
      col.notNull().unique().references('printer_profiles.id').onDelete('cascade'),
    )
    .addColumn('segment', 'text', (col) => col.notNull().unique())
    .addColumn('key_hash', 'text', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .addColumn('replaced_at', 'timestamptz')
    .addColumn('last_file_at', 'timestamptz')
    .execute();
  await describeTable(
    db,
    'slicer_endpoints',
    'A slicer endpoint of a printer profile (M2b spec 2.6): its own address under /slicer/ and a key, through which a slicer sends files as it would to OctoPrint.',
    {
      id: 'Identifier.',
      printer_profile_id:
        'The printer profile every file sent here is taken for; one endpoint each.',
      segment: 'The part of the address after /slicer/, random and unique.',
      key_hash: 'The SHA-256 of the key, in hex; the key itself is shown once and never stored.',
      created_at: 'When the endpoint was made.',
      replaced_at: 'When its key was last replaced; null while it has its first key.',
      last_file_at: 'When the last file came through it; null before the first.',
    },
  );
  await db.schema
    .alterTable('plate_uploads')
    .addForeignKeyConstraint(
      'plate_uploads_slicer_endpoint_fk',
      ['slicer_endpoint_id'],
      'slicer_endpoints',
      ['id'],
      (fk) => fk.onDelete('set null'),
    )
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('plate_uploads')
    .dropConstraint('plate_uploads_slicer_endpoint_fk')
    .execute();
  await db.schema.dropTable('slicer_endpoints').execute();
}
