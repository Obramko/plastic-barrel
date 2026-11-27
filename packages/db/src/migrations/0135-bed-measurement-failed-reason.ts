import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const OLD_REASONS =
  "'first_connection', 'klipper_error', 'emergency_stop', 'print_failed', 'print_cancelled', 'left_out_of_service', 'unclean_shutdown', 'restart', 'reconnected', 'preheat_timeout', 'homing_failed'";

async function allow(db: Kysely<unknown>, reasons: string): Promise<void> {
  await db.schema
    .alterTable('printers')
    .dropConstraint('printers_needs_check_reason_check')
    .execute();
  await db.schema
    .alterTable('printers')
    .addCheckConstraint(
      'printers_needs_check_reason_check',
      sql`needs_check_reason is null or needs_check_reason in (${sql.raw(reasons)})`,
    )
    .execute();
}

const RESTART =
  '`restart` and `reconnected`: the manager started again, or lost and regained the connection, while the printer was not printing or paused (spec 4.1.4).';
const PREHEAT =
  "`preheat_timeout`: the bed did not reach the farm's target within three times the pre-heat time of a start (M2b spec 5.7).";
const HOMING =
  '`homing_failed`: the homing a start sent while the bed heated failed (M2b spec 5.7).';

/** A printer whose automatic bed measurement failed needs a check (bed level 5.8). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await allow(db, `${OLD_REASONS}, 'bed_measurement_failed'`);
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    needs_check_reason: `Why the printer needs a check by a person before it may run again; null when it does not. ${RESTART} ${PREHEAT} ${HOMING} \`bed_measurement_failed\`: a bed measurement the farm started by itself failed (bed level 5.8).`,
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`update printers set needs_check_reason = 'homing_failed' where needs_check_reason = 'bed_measurement_failed'`.execute(
    db,
  );
  await allow(db, OLD_REASONS);
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    needs_check_reason: `Why the printer needs a check by a person before it may run again; null when it does not. ${RESTART} ${PREHEAT} ${HOMING}`,
  });
}
