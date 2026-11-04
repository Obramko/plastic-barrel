import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('external_services')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('type', 'text', (col) => col.notNull().check(sql`type in ('spoolman')`))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('url', 'text', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`create unique index external_services_one_spoolman on external_services (type) where type = 'spoolman'`.execute(
    db,
  );
  await describeTable(
    db,
    'external_services',
    'Services outside the farm that the server calls, set on Farm settings, External services. The farm has at most one Spoolman: filament and spool ids of two Spoolman instances overlap (M2a plan R2).',
    {
      id: 'Identifier.',
      type: 'What the service is: spoolman.',
      name: 'Name shown to people, such as "Shelf Spoolman".',
      url: 'The address the server calls, such as http://10.0.0.5:7912; it must be in a private network unless the server allows public addresses.',
      created_at: 'When the service was added.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('external_services').execute();
}
