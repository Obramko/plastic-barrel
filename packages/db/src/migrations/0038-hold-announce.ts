import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('clearing_holds')
    .addColumn('announce', 'jsonb', (col) =>
      col.notNull().defaultTo(sql`'{"recipients":"nobody","groupChats":false}'::jsonb`),
    )
    .execute();
  // Before this column every hold was told to everyone and the group chats: a hold open during the
  // upgrade keeps that, as near as the choices go, so its end is not silent.
  await sql`update clearing_holds set announce = '{"recipients":"location","groupChats":true}'::jsonb
    where ended_at is null`.execute(db);
  await describeTable(
    db,
    'clearing_holds',
    'Clearing holds (spec 4.2.15): while one is open and its end time has not come, people are told to leave finished prints on the beds and nobody is called to the farm. Ended holds stay as history; at most one is open.',
    {
      announce:
        'Whom the hold’s changes are told to, the same choice a print block offers: recipients (nobody, on_shift, location, admins or userIds) and groupChats. The end of a hold that ran out uses it; nobody for holds that had ended before this existed, everyone at a location and the group chats for one still open then.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('clearing_holds').dropColumn('announce').execute();
}
