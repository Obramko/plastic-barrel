import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('clearing_holds')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('note', 'text', (col) => col.notNull())
    .addColumn('set_by_id', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('set_by_name', 'text', (col) => col.notNull())
    .addColumn('started_at', 'timestamptz', (col) => col.notNull())
    .addColumn('ends_at', 'timestamptz')
    .addColumn('ended_at', 'timestamptz')
    .addColumn('ended_by_name', 'text')
    .execute();
  // At most one hold is open at a time.
  await sql`create unique index clearing_holds_open_idx on clearing_holds ((true)) where ended_at is null`.execute(
    db,
  );
  await describeTable(
    db,
    'clearing_holds',
    'Clearing holds (spec 4.2.15): while one is open and its end time has not come, people are told to leave finished prints on the beds and nobody is called to the farm. Ended holds stay as history; at most one is open.',
    {
      id: 'Identifier.',
      note: 'Why the farm is on hold, such as "visitors on site".',
      set_by_id: 'Who set the hold or changed it last; null once that account is deleted.',
      set_by_name: 'Their username at the time.',
      started_at: 'When the hold was first set; changing it keeps this time.',
      ends_at: 'When the hold ends by itself; null when only a person ends it.',
      ended_at: 'When the hold was ended, by hand or at its end time; null while it is open.',
      ended_by_name:
        'The username of whoever ended it by hand; null while open and when it ran out at its end time.',
    },
  );

  await sql`update roles set permissions = array_append(permissions, 'clearing.hold') where name = 'admin'`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`update roles set permissions = array_remove(permissions, 'clearing.hold')`.execute(db);
  await db.schema.dropTable('clearing_holds').execute();
}
