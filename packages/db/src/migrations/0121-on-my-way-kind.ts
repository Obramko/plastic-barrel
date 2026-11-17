import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * "I'll go on the next one" is an answer like "I'm going" (notifications design 5.3, plan R10): it
 * keeps its kind and when the person is called again.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('on_my_way')
    .addColumn('kind', 'text', (col) =>
      col.notNull().defaultTo('going').check(sql`kind in ('going', 'postponed')`),
    )
    .addColumn('call_at', 'timestamptz')
    .execute();
  await describeTable(
    db,
    'on_my_way',
    'Answers of "I\'m going" to visit reminders (spec 4.8.6a): who is on the way to a location, since when and until when. Ended ones stay as history; at most one is open per location.',
    {
      kind: '`going` for "I\'m going"; `postponed` for "I\'ll go on the next one", which calls the person again at the next visit\'s time (notifications design 5.3).',
      call_at:
        'For a postponed answer, when the person is called again: the next visit\'s time. Null for "I\'m going".',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('on_my_way').dropColumn('call_at').dropColumn('kind').execute();
}
