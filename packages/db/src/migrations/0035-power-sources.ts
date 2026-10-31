import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('power_sources')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('location_id', 'uuid', (col) =>
      col.notNull().references('locations.id').onDelete('cascade'),
    )
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('capacity', 'integer', (col) => col.notNull().check(sql`capacity > 0`))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await describeTable(
    db,
    'power_sources',
    'A circuit or outlet group of a location that limits how many printers heat at once (spec 4.4, scheduler spec 7). The limit is in abstract units; each printer draws its start cost from it while it heats.',
    {
      id: 'Identifier.',
      location_id:
        'The location the source is at; its printers stand there. Deleting the location deletes its sources.',
      name: 'Name shown to people, such as "Shelf circuit".',
      capacity: 'How many units of start cost may be held at once; at least 1.',
      created_at: 'When the source was created.',
    },
  );

  await db.schema
    .alterTable('printers')
    .addColumn('power_source_id', 'uuid', (col) => col.references('power_sources.id'))
    .addColumn('start_cost', 'integer', (col) =>
      col.notNull().defaultTo(1).check(sql`start_cost > 0`),
    )
    .execute();
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    power_source_id:
      'The power source the printer draws from while it heats; null for none, and the printer then has no power limit. A source in use cannot be deleted.',
    start_cost:
      'Units of the power source the printer holds while it heats (spec 4.4); at least 1.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .dropColumn('start_cost')
    .dropColumn('power_source_id')
    .execute();
  await db.schema.dropTable('power_sources').execute();
}
