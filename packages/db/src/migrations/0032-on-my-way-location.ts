import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('on_my_way')
    .addColumn('location_id', 'uuid', (col) => col.references('locations.id').onDelete('cascade'))
    .execute();
  await sql`update on_my_way set location_id = (select id from locations where is_default)`.execute(
    db,
  );
  await sql`alter table on_my_way alter column location_id set not null`.execute(db);
  // At most one person is on the way to each location at a time.
  await sql`drop index on_my_way_open_idx`.execute(db);
  await sql`create unique index on_my_way_open_idx on on_my_way (location_id) where ended_at is null`.execute(
    db,
  );
  await describeTable(
    db,
    'on_my_way',
    'Answers of "I\'m going" to visit reminders (spec 4.8.6a): who is on the way to a location, since when and until when. Ended ones stay as history; at most one is open per location.',
    {
      location_id: 'The location they are on the way to. Deleting the location deletes its rows.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Only one answer may stay open on the farm: keep the newest, end the others as replaced.
  await sql`update on_my_way set ended_at = since, end_reason = 'replaced'
    where ended_at is null and id <> (
      select id from on_my_way where ended_at is null order by since desc limit 1)`.execute(db);
  await sql`drop index on_my_way_open_idx`.execute(db);
  await sql`create unique index on_my_way_open_idx on on_my_way ((true)) where ended_at is null`.execute(
    db,
  );
  await db.schema.alterTable('on_my_way').dropColumn('location_id').execute();
  await describeTable(
    db,
    'on_my_way',
    'Answers of "I\'m going" to visit reminders (spec 4.8.6a): who is on the way to the farm, since when and until when. Ended ones stay as history; at most one is open.',
    {},
  );
}
