import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .addColumn('hidden_temperature_series', sql`text[]`, (col) =>
      col.notNull().defaultTo(sql`'{}'`),
    )
    .execute();
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    hidden_temperature_series:
      'Heaters and sensors, by their key in the temperature history (such as heater_bed or mcu), that the printer page leaves off its temperature chart for everyone; empty to show all.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('printers').dropColumn('hidden_temperature_series').execute();
}
