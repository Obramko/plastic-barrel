import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * The route of each notification (notifications plan R5, R6, R14, R17): its shelf, whether it waits
 * for the next shift, when channels may send it, and Klipper's own words for a stop.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('notifications')
    .addColumn('shelf', 'text', (col) =>
      col.notNull().defaultTo('now').check(sql`shelf in ('now', 'visit', 'dispatcher', 'log')`),
    )
    .addColumn('held', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('deliver_at', 'timestamptz')
    .addColumn('detail', 'text')
    .execute();
  await describeTable(
    db,
    'notifications',
    'Events shown in the notification centre and sent to channels.',
    {
      shelf:
        'Where channels tell it (notifications design section 4): `now` at once, `visit` with the next visit, `dispatcher` to the people who start prints, `log` in the app only. Rows stored before routes read as `now`.',
      held: 'True for a `now` notification raised while nobody was on site: it reached only the people who asked to be woken and waits for the first call of the next shift (notifications plan R6).',
      deliver_at:
        'When channels may send it; one that closes before is never sent (notifications plan R17). Null means at once.',
      detail:
        "Klipper's own words for a failure, a cancel or a check its stop caused, such as \"Lost communication with MCU 'mcu'\"; null for every other notification.",
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('notifications')
    .dropColumn('detail')
    .dropColumn('deliver_at')
    .dropColumn('held')
    .dropColumn('shelf')
    .execute();
}
