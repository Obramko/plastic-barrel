import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

const SLOTS_DESCRIPTION =
  "The filament slots of a plate version as the file numbers them, each with the slicer's filament profile and the grams it uses.";

/**
 * The nozzle temperature the file gives each filament (visit preparation P4.2, notifications plan
 * Task 7.1).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('plate_version_slots').addColumn('nozzle_c', 'integer').execute();
  await describeTable(db, 'plate_version_slots', SLOTS_DESCRIPTION, {
    nozzle_c:
      "The nozzle temperature the file gives this filament after the first layer, in °C (the slicer's nozzle_temperature or temperature); null when the file does not say or the version is older than the column.",
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('plate_version_slots').dropColumn('nozzle_c').execute();
}
