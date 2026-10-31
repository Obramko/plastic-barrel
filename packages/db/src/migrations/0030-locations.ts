import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('locations')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('time_zone', 'text')
    .addColumn('is_default', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('sort', 'integer', (col) => col.notNull().defaultTo(0))
    .addColumn('last_visit_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  // Exactly one location is the default; the insert below creates it.
  await sql`create unique index locations_default_idx on locations ((true)) where is_default`.execute(
    db,
  );
  await describeTable(
    db,
    'locations',
    'Sites of the farm (spec 3.1, 5.1.7), each with its own places, printers, schedule and time zone. One default location exists from the start and cannot be deleted.',
    {
      id: 'Identifier.',
      name: 'Name shown to people, such as "Farm" or "Home".',
      time_zone: "IANA time zone the location's wall times are read in; null uses the farm's.",
      is_default:
        'Whether this is the default location: printers without a place belong to it. Exactly one row has it.',
      sort: 'Order in lists; lower comes first.',
      last_visit_at:
        'The last time a person acted at this location (spec 2.1.8); null before the first visit.',
      created_at: 'When the location was created.',
    },
  );

  const lastVisit = await sql<{ value: unknown }>`
    select value from system_state where key = 'last_visit_at'`.execute(db);
  const raw = lastVisit.rows[0]?.value;
  const lastVisitAt = typeof raw === 'string' ? raw : null;
  const inserted = await sql<{ id: string }>`
    insert into locations (name, is_default, sort, last_visit_at)
    values ('Farm', true, 0, ${lastVisitAt}::timestamptz) returning id`.execute(db);
  const defaultId = inserted.rows[0]?.id as string;

  await db.schema
    .alterTable('places')
    .addColumn('location_id', 'uuid', (col) => col.references('locations.id'))
    .execute();
  await sql`update places set location_id = ${defaultId}`.execute(db);
  await sql`alter table places alter column location_id set not null`.execute(db);
  await describeTable(
    db,
    'places',
    'A named spot where printers stand: a rack, a table or the floor, with a grid of cells.',
    {
      location_id: 'The location the place is at; its printers belong to that location.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // The farm had one last visit: the latest of its locations', so a rollback loses no visit.
  const latest = await sql<{ at: Date | null }>`
    select max(last_visit_at) as at from locations`.execute(db);
  const at = latest.rows[0]?.at ?? null;
  if (at !== null) {
    await sql`insert into system_state (key, value)
      values ('last_visit_at', ${JSON.stringify(new Date(at).toISOString())}::jsonb)
      on conflict (key) do update set value = excluded.value`.execute(db);
  }
  await db.schema.alterTable('places').dropColumn('location_id').execute();
  await db.schema.dropTable('locations').execute();
}
