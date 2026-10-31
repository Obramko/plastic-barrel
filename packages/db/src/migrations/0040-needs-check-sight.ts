import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const OLD_REASONS =
  "'first_connection', 'klipper_error', 'emergency_stop', 'print_failed', 'print_cancelled', 'left_out_of_service', 'unclean_shutdown'";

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

export async function up(db: Kysely<unknown>): Promise<void> {
  await allow(db, `${OLD_REASONS}, 'restart', 'reconnected'`);
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    needs_check_reason:
      'Why the printer needs a check by a person before it may run again; null when it does not. `restart` and `reconnected`: the manager started again, or lost and regained the connection, while the printer was not printing or paused (spec 4.1.4).',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`update printers set needs_check_reason = 'unclean_shutdown' where needs_check_reason in ('restart', 'reconnected')`.execute(
    db,
  );
  await allow(db, OLD_REASONS);
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    needs_check_reason:
      'Why the printer needs a check by a person before it may run again; null when it does not.',
  });
}
