import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** The reasons every farm starts with, in order; a copy, as a migration must not follow the code. */
const KEYS = ['off_bed', 'stringing', 'layer_shift', 'wrong_colour', 'other'];

/** Why the parts of a print were rejected: a list the farm edits (reject reasons spec 4). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('reject_reasons')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('key', 'text', (col) => col.unique())
    .addColumn('name', 'text')
    .addColumn('position', 'integer', (col) => col.notNull())
    .addColumn('archived_at', 'timestamptz')
    .addCheckConstraint('reject_reasons_named', sql`key is not null or name is not null`)
    .execute();
  await sql`insert into reject_reasons (key, position)
    select key, ordinality - 1 from unnest(${KEYS}::text[]) with ordinality as list(key, ordinality)`.execute(
    db,
  );
  await sql`alter table print_runs
    add column reject_reason_id uuid references reject_reasons (id)`.execute(db);
  await describeTable(
    db,
    'reject_reasons',
    'Why the parts of a print were rejected: the farm’s list, which a person picks from in one tap.',
    {
      id: 'The reason’s id, which prints keep.',
      key: 'Which of the reasons a farm starts with it is (`off_bed`, `stringing`, `layer_shift`, `wrong_colour`, `other`); null for one the farm added.',
      name: 'The name a person gave it; null shows the translated name of `key`.',
      position: 'Order in the list, from 0.',
      archived_at:
        'When it was taken off the list; it is no longer offered and the prints that have it keep it. Null while it is on the list.',
    },
  );
  await sql`comment on column print_runs.reject_reason_id is
    'Why its parts were rejected, picked by a person; null when nobody said or nothing was rejected.'`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table print_runs drop column reject_reason_id`.execute(db);
  await db.schema.dropTable('reject_reasons').execute();
}
