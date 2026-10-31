import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('person_schedules')
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('location_id', 'uuid', (col) =>
      col.notNull().references('locations.id').onDelete('cascade'),
    )
    .addColumn('weekly', 'jsonb', (col) => col.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull())
    .addPrimaryKeyConstraint('person_schedules_pkey', ['user_id', 'location_id'])
    .execute();
  await describeTable(
    db,
    'person_schedules',
    "A person's weekly schedule at one location (scheduler spec 4.1): the stretches they are usually there.",
    {
      user_id: 'The person.',
      location_id: 'The location the schedule is for.',
      weekly:
        'Array of stretches, each with day (ISO weekday, 1 is Monday), from and to (local "HH:MM"; a to at or before from ends the next day).',
      updated_at: 'When the schedule was last set.',
    },
  );

  await db.schema
    .createTable('location_hours')
    .addColumn('location_id', 'uuid', (col) =>
      col.primaryKey().references('locations.id').onDelete('cascade'),
    )
    .addColumn('weekly', 'jsonb', (col) => col.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await describeTable(
    db,
    'location_hours',
    "A location's staffed hours (scheduler spec 4.1a): when someone is there, without saying who.",
    {
      location_id: 'The location.',
      weekly: 'Array of stretches in the same shape as person_schedules.weekly.',
      updated_at: 'When the hours were last set.',
    },
  );

  await db.schema
    .createTable('schedule_exceptions')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('location_id', 'uuid', (col) =>
      col.notNull().references('locations.id').onDelete('cascade'),
    )
    .addColumn('user_id', 'uuid', (col) => col.references('users.id').onDelete('cascade'))
    .addColumn('date', 'date', (col) => col.notNull())
    .addColumn('kind', 'text', (col) => col.notNull().check(sql`kind in ('off', 'present')`))
    .addColumn('from_hhmm', 'text')
    .addColumn('to_hhmm', 'text')
    .addColumn('avoid_runouts', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  // One exception per person and day; the location's own rows (user_id null) count as one too.
  await sql`alter table schedule_exceptions
    add constraint schedule_exceptions_day_key unique nulls not distinct (location_id, user_id, date)`.execute(
    db,
  );
  await describeTable(
    db,
    'schedule_exceptions',
    "A day that differs from the weekly schedule (scheduler spec 4.1): a person's day off or an extra stretch, or the same for the location's staffed hours.",
    {
      id: 'Identifier.',
      location_id: 'The location the exception is at.',
      user_id: "The person; null means the location's staffed hours.",
      date: "The local date in the location's time zone.",
      kind: 'off (nobody that day) or present (an extra stretch from from_hhmm to to_hhmm).',
      from_hhmm: 'Local start "HH:MM" of a present stretch; null for off.',
      to_hhmm: 'Local end "HH:MM" of a present stretch; null for off.',
      avoid_runouts:
        'On a location row: whether prints are planned to avoid running out of staffed time that day. Not read on a person row.',
      created_at: 'When the exception was added.',
    },
  );

  await db.schema
    .createTable('presence_changes')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('user_id', 'uuid', (col) => col.references('users.id').onDelete('cascade'))
    .addColumn('location_id', 'uuid', (col) =>
      col.notNull().references('locations.id').onDelete('cascade'),
    )
    .addColumn('kind', 'text', (col) =>
      col.notNull().check(sql`kind in ('stay_until', 'leave_at', 'not_coming', 'coming')`),
    )
    .addColumn('at', 'timestamptz')
    .addColumn('from_at', 'timestamptz')
    .addColumn('to_at', 'timestamptz')
    .addColumn('said_at', 'timestamptz', (col) => col.notNull())
    .addColumn('said_by_id', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('said_by_name', 'text', (col) => col.notNull())
    .execute();
  await sql`create index presence_changes_said_idx on presence_changes (location_id, said_at)`.execute(
    db,
  );
  await describeTable(
    db,
    'presence_changes',
    'Changes of presence announced during the day (scheduler spec 4.2): "I stay until 23:00", "I leave at 18:00", "nobody tomorrow", "I come at 14:00". Old ones are pruned.',
    {
      id: 'Identifier.',
      user_id: "Whose presence changes; null means the location's staffed hours.",
      location_id: 'The location.',
      kind: 'stay_until, leave_at, not_coming or coming.',
      at: 'The time for stay_until (until when) and leave_at (when they leave); null for the others.',
      from_at: 'Start of the span for not_coming and coming; null for the others.',
      to_at: 'End of the span for not_coming and coming; null for the others.',
      said_at: 'When the change was announced; changes apply in this order.',
      said_by_id: 'Who announced it; null once that account is deleted.',
      said_by_name: 'Their username at the time.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('presence_changes').execute();
  await db.schema.dropTable('schedule_exceptions').execute();
  await db.schema.dropTable('location_hours').execute();
  await db.schema.dropTable('person_schedules').execute();
}
