import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** The searches for filled beds that the server runs for a person (fill the plate design 3). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('fill_jobs')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('plate_id', 'uuid', (col) =>
      col.notNull().references('plates.id').onDelete('cascade'),
    )
    .addColumn('source_version_id', 'uuid', (col) =>
      col.notNull().references('plate_versions.id').onDelete('cascade'),
    )
    .addColumn('request', 'jsonb', (col) => col.notNull())
    .addColumn('results', 'jsonb', (col) => col.notNull())
    .addColumn('state', 'text', (col) =>
      col.notNull().check(sql`state in ('waiting', 'running', 'ended', 'interrupted', 'failed')`),
    )
    .addColumn('problem', 'text')
    .addColumn('queued_at', 'timestamptz', (col) => col.notNull())
    .addColumn('ended_at', 'timestamptz')
    .addUniqueConstraint('fill_jobs_person_plate', ['user_id', 'plate_id'])
    .execute();
  await describeTable(
    db,
    'fill_jobs',
    'A search for filled beds that the server runs for a person (fill the plate design 3). A person has one for a plate, and asking again changes it. The server runs one at a time, in the order of `queued_at`, and deletes one a week after it ended.',
    {
      id: 'The job.',
      user_id: 'Whose it is; only this person sees it.',
      plate_id: 'The plate it fills beds from.',
      source_version_id: 'The plate version whose project the parts are taken from.',
      request:
        'What was asked for: `groups` of parts, `counts` and `most`, `spacing`, and the `printers` with the version each takes its settings from.',
      results:
        'What was found, one entry for each printer and group in the order of the request: the state of its search and the placements of the wanted beds and the largest.',
      state:
        '`waiting` for its turn, `running`, `ended`, `interrupted` by a stop of the server, or `failed` for the reason in `problem`.',
      problem: 'Why the whole job failed, such as `memory`; null otherwise.',
      queued_at: 'When it was put in the queue, which is its place there.',
      ended_at: 'When it ended, was interrupted or failed; null before that.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('fill_jobs').execute();
}
