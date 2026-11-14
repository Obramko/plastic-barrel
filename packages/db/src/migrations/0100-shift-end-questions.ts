import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** The question until when a person on site stays (shift-end spec 11). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('shift_end_questions')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('location_id', 'uuid', (col) =>
      col.notNull().references('locations.id').onDelete('cascade'),
    )
    .addColumn('day', 'date', (col) => col.notNull())
    .addColumn('shown_at', 'timestamptz', (col) => col.notNull())
    .addColumn('asked_at', 'timestamptz')
    .addColumn('asks', 'integer', (col) => col.notNull().defaultTo(0))
    .addColumn('waits_until', 'timestamptz')
    .addColumn('answer', 'text', (col) =>
      col.check(sql`answer in ('time', 'unknown', 'stop_today')`),
    )
    .addColumn('answered_at', 'timestamptz')
    .addColumn('answered_via', 'text', (col) => col.check(sql`answered_via in ('web', 'bot')`))
    .addColumn('answered_until', 'timestamptz')
    .addColumn('outcome', 'jsonb')
    .addUniqueConstraint('shift_end_questions_day_key', ['user_id', 'location_id', 'day'])
    .execute();
  await describeTable(
    db,
    'shift_end_questions',
    'The question until when a person on site stays, when their shift has a flexible end (shift-end spec 11.2): one per person, location and local day, with its asks, the wait for the answer and the answer.',
    {
      id: 'The question.',
      user_id: 'The person asked.',
      location_id: 'The location their shift is at.',
      day: "The local date in the location's time zone.",
      shown_at: 'When the app first showed the question.',
      asked_at: 'When a chat last asked; null while only the app has shown it.',
      asks: 'How many times a chat asked that day (at most 3).',
      waits_until:
        'Until when the printers that depend on the answer wait for it; null when they do not.',
      answer:
        '`time` (the person said until when; answered_until holds it), `unknown` ("Don\'t know yet") or `stop_today` ("Don\'t ask today"); null while unanswered.',
      answered_at: 'When the last answer came.',
      answered_via: 'Where it came from: `web` or `bot`.',
      answered_until: 'The time the person gave, for `time`.',
      outcome:
        'What the scheduler planned when the wait of the last ask ran out with no answer: when, the end it planned for, whether it started the prints, and per printer the plate and its end. Null otherwise.',
    },
  );
  await sql`comment on column person_schedules.weekly is ${sql.lit(
    'Array of stretches, each with day (ISO weekday, 1 is Monday), from and to (local "HH:MM"; a to at or before from ends the next day), and an optional latest (local "HH:MM"): the flexible end until which the person may stay (shift-end spec 2).',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('shift_end_questions').execute();
}
