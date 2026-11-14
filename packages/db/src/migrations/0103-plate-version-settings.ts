import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

/** The slicer settings of each plate version (plate version slicer settings design, "Data"). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('plate_version_settings')
    .addColumn('version_id', 'uuid', (col) =>
      col.primaryKey().references('plate_versions.id').onDelete('cascade'),
    )
    .addColumn('settings', 'jsonb')
    .addColumn('read_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await describeTable(
    db,
    'plate_version_settings',
    'The slicer settings a plate version’s file was sliced with, as the slicer wrote them into its settings block (plate version slicer settings design). Confirming an upload writes the row; a background pass fills versions stored before. The row outlives the version’s files: deleting the files keeps it. A version without a row has settings that are not known.',
    {
      version_id: 'The version; deleting the version deletes its settings.',
      settings:
        'The settings block: `slicer` (name and version), `values` (every key with its value as text) and `cut` (keys whose value was longer than 64 KiB and is cut to it). Null when the file carried no settings block, such as a file from another slicer.',
      read_at: 'When the file was read.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('plate_version_settings').execute();
}
