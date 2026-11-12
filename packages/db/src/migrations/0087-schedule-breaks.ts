import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const BREAKS =
  'Array of breaks that repeat every week, such as lunch (scheduler spec 4.1b), each with days (ISO weekdays, 1 is Monday), from and to (local "HH:MM", to later than from). They cut the weekly stretches on those days.';

/** Weekly breaks beside a person's week and a location's staffed hours (scheduler spec 4.1b). */
export async function up(db: Kysely<unknown>): Promise<void> {
  for (const table of ['person_schedules', 'location_hours']) {
    await db.schema
      .alterTable(table)
      .addColumn('breaks', 'jsonb', (col) => col.notNull().defaultTo(sql`'[]'::jsonb`))
      .execute();
  }
  await describeTable(
    db,
    'person_schedules',
    "A person's weekly schedule at one location (scheduler spec 4.1): the stretches they are usually there.",
    { breaks: BREAKS },
  );
  await describeTable(
    db,
    'location_hours',
    "A location's staffed hours (scheduler spec 4.1a): when someone is there, without saying who.",
    { breaks: BREAKS },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of ['person_schedules', 'location_hours']) {
    await db.schema.alterTable(table).dropColumn('breaks').execute();
  }
}
