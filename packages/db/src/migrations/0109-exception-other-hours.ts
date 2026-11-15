import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

const DESCRIPTION =
  "A day that differs from the weekly schedule (scheduler spec 4.1): a person's day off, an extra stretch or other hours in place of the week, or the same for the location's staffed hours.";

/**
 * Other hours on a date (presence calendar spec 9.4): a `present` exception may take the place of
 * the week's stretches that day instead of adding to them, and may have a flexible end.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('schedule_exceptions')
    .addColumn('latest_hhmm', 'text')
    .addColumn('instead', 'boolean', (col) => col.notNull().defaultTo(false))
    .execute();
  await describeTable(db, 'schedule_exceptions', DESCRIPTION, {
    latest_hhmm:
      'Local "HH:MM" of the flexible end of a present stretch: the person may stay until then (shift-end spec 2); at or before from_hhmm it falls on the next day. Null for none and for off.',
    instead:
      "On a present row: whether its stretch takes the place of the week's stretches that start that date, with their breaks, rather than adding to them.",
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('schedule_exceptions')
    .dropColumn('latest_hhmm')
    .dropColumn('instead')
    .execute();
}
