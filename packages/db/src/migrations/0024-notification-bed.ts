import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('notifications').addColumn('bed', 'jsonb').execute();
  await describeTable(
    db,
    'notifications',
    'Events shown in the notification centre and sent to channels.',
    {
      bed: 'For a `printer_warning` about a bed out of level: `{ kind, deviationMm, limitMm }`, the kind of measurement (`quick` or `controlled`), how far the bed deviates and the limit it was judged against, in millimetres; null for other kinds.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('notifications').dropColumn('bed').execute();
}
