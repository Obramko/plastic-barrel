import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** A person's quiet hours for chat notifications (spec 4.8.3a). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('quiet_hours')
    .addColumn('user_id', 'uuid', (col) =>
      col.primaryKey().references('users.id').onDelete('cascade'),
    )
    .addColumn('weekly', 'jsonb', (col) => col.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('until', 'timestamptz')
    .addColumn('danger_rings', 'boolean', (col) => col.notNull().defaultTo(true))
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await describeTable(
    db,
    'quiet_hours',
    "A person's quiet hours (spec 4.8.3a): while they last, the bot writes to the person's private chat without a sound. A person without a row has none.",
    {
      user_id: 'The person.',
      weekly:
        'Array of windows, at most one per weekday, each with day (ISO weekday, 1 is Monday), from and to (local "HH:MM" in the person\'s time zone; a to at or before from ends the next day).',
      until:
        'The end of a "do not disturb" stretch the person set by hand, on top of the week; null for none. A past value means none.',
      danger_rings:
        'Whether warnings about danger to the hardware (heaters left on, overheating, a shorted driver, under-voltage) still ring during quiet hours.',
      updated_at: 'When the person last changed any of it.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('quiet_hours').execute();
}
