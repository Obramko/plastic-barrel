import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('on_my_way')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('user_id', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('username', 'text', (col) => col.notNull())
    .addColumn('since', 'timestamptz', (col) => col.notNull())
    .addColumn('until', 'timestamptz', (col) => col.notNull())
    .addColumn('ended_at', 'timestamptz')
    .addColumn('end_reason', 'text', (col) =>
      col.check(sql`end_reason in ('visit', 'cancelled', 'timed_out', 'replaced')`),
    )
    .addColumn('reminds_again', 'boolean', (col) => col.notNull().defaultTo(false))
    .execute();
  // At most one person is on the way at a time.
  await sql`create unique index on_my_way_open_idx on on_my_way ((true)) where ended_at is null`.execute(
    db,
  );
  await describeTable(
    db,
    'on_my_way',
    'Answers of "I\'m going" to visit reminders (spec 4.8.6a): who is on the way to the farm, since when and until when. Ended ones stay as history; at most one is open.',
    {
      id: 'Identifier.',
      user_id: 'Who is on the way; null once that account is deleted.',
      username: 'Their username at the time.',
      since: 'When they answered.',
      until: 'When the answer runs out if nobody has recorded a visit by then.',
      ended_at: 'When it ended; for a timeout, the time it ran out. Null while it is open.',
      end_reason:
        'Why it ended: visit (a visit was recorded), cancelled (they took it back), timed_out (the time ran out) or replaced (someone else answered). Null while it is open.',
      reminds_again:
        'Whether its end reminded everyone again: a cancel or a timeout, but not a cancel within two minutes of answering, and at most once in five minutes.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('on_my_way').execute();
}
