import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** Teams: named sets of people that queue conditions name in place of each person (teams spec). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table teams (
    id uuid primary key default gen_random_uuid(),
    name text not null check (name <> ''),
    created_at timestamptz not null default now()
  )`.execute(db);
  await sql`create unique index teams_name_unique on teams (lower(name))`.execute(db);
  await sql`create table team_people (
    team_id uuid not null references teams(id) on delete cascade,
    user_id uuid not null,
    primary key (team_id, user_id)
  )`.execute(db);
  await describeTable(
    db,
    'teams',
    'Named sets of people, such as "Evening", that a queue’s condition on who is on shift names in place of each person. A team gives no permissions and says nothing about hours.',
    {
      id: 'The id a condition names in `teamIds`.',
      name: 'Its name, unique whatever the case.',
      created_at: 'When it was made.',
    },
  );
  await describeTable(db, 'team_people', 'The people of each team; a team has at least one.', {
    team_id: 'The team.',
    user_id:
      'The person. No foreign key on purpose: a removed account stays in the team and is never at the farm, so a queue does not open to everyone.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table team_people`.execute(db);
  await sql`drop table teams`.execute(db);
}
