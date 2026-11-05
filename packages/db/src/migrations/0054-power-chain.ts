import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

const LOCATIONS =
  'Sites of the farm (spec 3.1, 5.1.7), each with its own places, printers, schedule and time zone. One default location exists from the start and cannot be deleted.';
const PLACES =
  'A named spot where printers stand: a rack, a table or the floor, with a grid of cells.';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('locations')
    .addColumn('power_source_id', 'uuid', (col) => col.references('power_sources.id'))
    .execute();
  await describeTable(db, 'locations', LOCATIONS, {
    power_source_id:
      'The power source of every printer at the location that has none of its own and stands in no place with one; null for none. It must be one of the location’s sources.',
  });
  await db.schema
    .alterTable('places')
    .addColumn('power_source_id', 'uuid', (col) => col.references('power_sources.id'))
    .execute();
  await describeTable(db, 'places', PLACES, {
    power_source_id:
      'The power source of the printers in the place that have none of their own; null to follow the location. It must be a source of the place’s location.',
  });
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    power_source_id:
      'The printer’s own power source; null to follow its place, then its location, and with none of them the printer has no power limit. A source in use cannot be deleted.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('places').dropColumn('power_source_id').execute();
  await db.schema.alterTable('locations').dropColumn('power_source_id').execute();
}
