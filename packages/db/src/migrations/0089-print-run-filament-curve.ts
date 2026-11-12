import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * Each run's record of how much filament it extruded over its print time, and the spool runout it
 * predicted, so a plate version knows its consumption and the runout period its width (main design
 * 4.5.14).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('print_runs')
    .addColumn('filament_curve', 'jsonb', (col) =>
      col.check(sql`jsonb_typeof(filament_curve) = 'array'`),
    )
    .addColumn('runout_check', 'jsonb', (col) =>
      col.check(sql`jsonb_typeof(runout_check) = 'object'`),
    )
    .execute();
  await describeTable(
    db,
    'print_runs',
    'One print on one printer (M2b spec 4.1). The partial unique index keeps one open run per printer; a one-off print has a path and no version.',
    {
      filament_curve:
        "The run's filament use over its print, as [print_duration_s, filament_used_mm, tool] points: the first once the file has extruded 60 mm (past the purge), then one a minute of printing, one at each change of tool and one at the end. Moonraker's print_duration leaves pauses out; filament_used is the file's filament of all tools, without the flow multiplier; tool is from 0, null when the printer does not say. Null before the first point and for runs from before it was kept. The median of a version's last five complete runs that skipped no object is its consumption, which places a spool's runout.",
      runout_check:
        "The spool runout the run predicted when it first could, to measure later estimates by: {spoolId, filamentId, material, tool, fromMm, leftMm, runoutMm}. fromMm is the tool's extrusion then and leftMm the spool's length left in the file's millimetres (Spoolman's remaining weight over density and cross-section, divided by the flow multiplier); runoutMm is the extrusion at which a runout paused the print with that spool, null while none did. Null when nothing was predicted.",
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('print_runs').dropColumn('runout_check').execute();
  await db.schema.alterTable('print_runs').dropColumn('filament_curve').execute();
}
