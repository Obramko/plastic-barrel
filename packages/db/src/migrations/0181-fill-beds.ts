import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** The beds the farm laid out and gave a plate before their file came (fill the plate design 6). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('fill_beds')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('plate_id', 'uuid', (col) =>
      col.notNull().references('plates.id').onDelete('cascade'),
    )
    .addColumn('source_version_id', 'uuid', (col) =>
      col.references('plate_versions.id').onDelete('set null'),
    )
    .addColumn('file_name', 'text', (col) => col.notNull())
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('count', 'integer', (col) => col.notNull())
    .addColumn('objects', 'jsonb', (col) => col.notNull())
    .addColumn('made_by', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('made_at', 'timestamptz', (col) => col.notNull())
    .addColumn('sent_at', 'timestamptz')
    .addUniqueConstraint('fill_beds_bed', ['plate_id', 'name', 'count'])
    .execute();
  await describeTable(
    db,
    'fill_beds',
    'A bed of a slicer project the farm laid out and the plate it belongs to (fill the plate design 6). The first file sent from that bed finds its plate by this row; a slicer plate link takes over from there.',
    {
      id: 'The bed.',
      plate_id: 'The plate its file goes to; deleting the plate deletes the bed.',
      source_version_id:
        'The plate version whose project the parts were taken from; null once that version is gone.',
      file_name:
        'The project’s file name without its extension, such as `Bracket Cat Tower 0.4`: the slicer’s job name begins with it.',
      name: 'What the beds of the project are named after, such as `Bracket`; the bed’s own name adds the count, `Bracket ×5`.',
      count: 'How many sets are on the bed.',
      objects:
        'The objects of one set: `name` as the project has it, `count`, and `partId`, the part it prints: null for “not a part”, left out when the farm cannot tell.',
      made_by: 'Who asked for the plates; null when that account is gone.',
      made_at: 'When the plates were last asked for.',
      sent_at: 'When a file from the bed arrived; null while the farm waits for it.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('fill_beds').execute();
}
