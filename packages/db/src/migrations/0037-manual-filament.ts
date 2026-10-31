import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('printers').addColumn('manual_filament', 'jsonb').execute();
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    manual_filament:
      'A filament a person entered by hand for a printer without Spoolman (I18): `{ material, colour, remainingG, initialG }`, grams null when unknown; it wins over the Spoolman spool. Null for none.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('printers').dropColumn('manual_filament').execute();
}
