import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * The queue condition "who is on shift" (queue who is on shift spec): the people of each of its
 * four lines. The user id has no foreign key on purpose: a removed account stays in the lines and
 * is never at the farm, so a queue limited to that person closes instead of opening to everyone.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table queue_shift_people (
      queue_id uuid not null references queues(id) on delete cascade,
      kind text not null check (kind in ('only', 'not_only', 'some_of', 'none_of')),
      user_id uuid not null,
      primary key (queue_id, kind, user_id)
    )`.execute(db);
  await describeTable(
    db,
    'queue_shift_people',
    'The people of each line of the queue condition "who is on shift": a plate passes when every line with people holds for who is at the location when it can be taken off.',
    {
      queue_id: 'The queue the condition belongs to.',
      kind: '`only`: only these people are there; `not_only`: someone else is there too; `some_of`: at least one of them is there; `none_of`: none of them is there.',
      user_id:
        'A person of the line. No foreign key: a removed account stays in the line and is never there.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table queue_shift_people`.execute(db);
}
