import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** The days whose working hours say only that someone may be there (location hours mode spec 2). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('location_hours')
    .addColumn('assumed_days', 'jsonb', (col) => col.notNull().defaultTo(sql`'[]'::jsonb`))
    .execute();
  await describeTable(
    db,
    'location_hours',
    "A location's working hours (scheduler spec 4.1a, location hours mode spec 2). On most days someone is always there during them, without saying who; on the days in assumed_days they only say that someone may be there.",
    {
      assumed_days:
        'Array of ISO weekdays (1 is Monday) whose hours are only an assumption: they count while no operating person has hours that start that day, and once anyone has, only people count for the whole day. Empty: someone is always there on every day.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('location_hours').dropColumn('assumed_days').execute();
}
