import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * A plate's hassle level (scheduler spec 17.3) and the `free` and `busy` presence changes
 * (scheduler spec 17.4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('plates')
    .addColumn('hassle', 'text', (col) =>
      col.notNull().defaultTo('normal').check(sql`hassle in ('calm', 'normal', 'hassle')`),
    )
    .execute();
  await describeTable(
    db,
    'plates',
    'One sliced file with the parts it prints, such as "Wand handles x4" (M2a spec 2.5). It has no colour; its versions hold the file, the yields, the slots and the role map.',
    {
      hassle:
        "How much of a person's attention a print takes (scheduler spec 17.3): calm, normal or hassle. Hassle plates need someone to come often or to pick off and sort many parts; the scheduler gives them to people who said they have time.",
    },
  );

  await sql`alter table presence_changes drop constraint presence_changes_kind_check`.execute(db);
  await sql`alter table presence_changes add constraint presence_changes_kind_check check (kind in ('stay_until', 'leave_at', 'not_coming', 'coming', 'free', 'busy'))`.execute(
    db,
  );
  await describeTable(
    db,
    'presence_changes',
    'Changes of presence announced during the day (scheduler spec 4.2): "I stay until 23:00", "I leave at 18:00", "nobody tomorrow", "I come at 14:00", and "I have time until 14:00" or "busy" (spec 17.4). Old ones are pruned.',
    {
      kind: 'stay_until, leave_at, not_coming, coming, free or busy. free and busy only mark whether the person has time for hassle plates; they do not change presence.',
      at: 'The time for stay_until (until when), leave_at (when they leave) and busy (from when); null for the others.',
      from_at: 'Start of the span for not_coming, coming and free; null for the others.',
      to_at: 'End of the span for not_coming, coming and free; null for the others.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from presence_changes where kind in ('free', 'busy')`.execute(db);
  await sql`alter table presence_changes drop constraint presence_changes_kind_check`.execute(db);
  await sql`alter table presence_changes add constraint presence_changes_kind_check check (kind in ('stay_until', 'leave_at', 'not_coming', 'coming'))`.execute(
    db,
  );
  await db.schema.alterTable('plates').dropColumn('hassle').execute();
}
