import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const SLOTS_DESCRIPTION =
  "The filament slots of a plate version as the file numbers them, each with the slicer's filament profile and the grams it uses.";

/**
 * What is really left on each spool, and the density the slicer counted a plate's grams with
 * (corrected grams design). Versions that keep their slicer settings get the density from them.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('spool_weights')
    .addColumn('spool_id', 'text', (col) => col.primaryKey())
    .addColumn('registered_at', 'timestamptz')
    .addColumn('seen_used_g', 'double precision', (col) => col.notNull())
    .addColumn('density', 'double precision')
    .addColumn('printer_id', 'uuid', (col) => col.references('printers.id').onDelete('set null'))
    .addColumn('point_used_g', 'double precision', (col) => col.notNull())
    .addColumn('real_g', 'double precision', (col) => col.notNull())
    .addColumn('legs', 'jsonb', (col) => col.notNull())
    .addColumn('real_from', 'jsonb', (col) => col.notNull())
    .addColumn('point_at', 'timestamptz', (col) => col.notNull())
    .addColumn('not_printed_g', 'double precision', (col) => col.notNull())
    .addColumn('runout_at', 'timestamptz')
    .addColumn('due_at', 'timestamptz')
    .addColumn('write_from_g', 'double precision')
    .addColumn('write_to_g', 'double precision')
    .addCheckConstraint(
      'spool_weights_write_check',
      sql`(write_from_g is null) = (write_to_g is null)`,
    )
    .execute();
  await describeTable(
    db,
    'spool_weights',
    'What the farm knows of the weight of each Spoolman spool (corrected grams design). A printer pulls a little more or less filament than it reports; the farm corrects the use after a point where both weights were known.',
    {
      spool_id: "Spoolman's id of the spool, as text.",
      registered_at:
        'When Spoolman registered the spool. Another date under the same id is another spool, as after a change to another Spoolman.',
      seen_used_g: "Spoolman's used weight of the spool as last seen, in grams.",
      density:
        "Spoolman's density of the filament that the use since the point is counted at, g/cm³; null when it has none.",
      printer_id:
        'The printer the use since the point counts for: the one the spool is on or was on last; null when unknown.',
      point_used_g: "Spoolman's used weight at the point, in grams.",
      real_g: 'What was really used by the point, in grams, without `legs`.',
      legs: 'Use before the point still to be added to `real_g`, because the densities on the printers were not known then: a list of `usedG`, `printerId` and `density`.',
      real_from:
        "The ids of the printers whose use made `real_g` differ from Spoolman's, as a list.",
      point_at: 'When the point was set.',
      not_printed_g:
        'The sum of every change of the used weight that was not printing, up or down, in grams: what the farm wrote and what a person set. The learning of densities takes it off.',
      runout_at:
        'When a runout paused a print on the spool; null when none did since it was loaded.',
      due_at:
        'When the spool, having left a printer, is to be corrected or archived in Spoolman; null when nothing is due.',
      write_from_g:
        'The used weight Spoolman had when the farm began to write another one, in grams; null when no write is under way.',
      write_to_g: 'The used weight being written, in grams; null when no write is under way.',
    },
  );
  await db.schema
    .alterTable('plate_version_slots')
    .addColumn('slicer_density', 'double precision')
    .execute();
  await describeTable(db, 'plate_version_slots', SLOTS_DESCRIPTION, {
    slicer_density:
      "The density the slicer counted the slot's grams with, g/cm³ (the slicer's filament_density); null when the file does not say.",
  });
  await sql`
    update plate_version_slots as slots
    set slicer_density = nullif(read.density::double precision, 0)
    from (
      select s.version_id, s.slot,
        trim(split_part(v.settings -> 'values' ->> 'filament_density', ',', s.slot + 1)) as density
      from plate_version_slots s
      join plate_version_settings v on v.version_id = s.version_id
    ) as read
    where read.version_id = slots.version_id and read.slot = slots.slot
      and read.density ~ '^[0-9]+(\\.[0-9]+)?$'
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('plate_version_slots').dropColumn('slicer_density').execute();
  await db.schema.dropTable('spool_weights').execute();
}
