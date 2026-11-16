import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const FREE_HOURS =
  'Array of hours that repeat every week in which whoever the schedule belongs to has time for hassle plates (scheduler spec 17.4), each with days (ISO weekdays, 1 is Monday), from and to (local "HH:MM", to later than from). They mark the weekly stretches on those days and add no presence.';

/** Free hours beside a person's week and a location's staffed hours (scheduler spec 17.4). */
export async function up(db: Kysely<unknown>): Promise<void> {
  for (const table of ['person_schedules', 'location_hours']) {
    await db.schema
      .alterTable(table)
      .addColumn('free_hours', 'jsonb', (col) => col.notNull().defaultTo(sql`'[]'::jsonb`))
      .execute();
  }
  await describeTable(
    db,
    'person_schedules',
    "A person's weekly schedule at one location (scheduler spec 4.1): the stretches they are usually there.",
    { free_hours: FREE_HOURS },
  );
  await describeTable(
    db,
    'location_hours',
    "A location's staffed hours (scheduler spec 4.1a): when someone is there, without saying who.",
    { free_hours: FREE_HOURS },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of ['person_schedules', 'location_hours']) {
    await db.schema.alterTable(table).dropColumn('free_hours').execute();
  }
}
