import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const DESCRIPTION =
  'Setting values of a location, a place, a printer, a printer model, a printer profile or an order, over the farm value (ADR 0013); a missing row means the next level up applies.';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('setting_values')
    .dropConstraint('setting_values_level_check')
    .execute();
  await db.schema
    .alterTable('setting_values')
    .addCheckConstraint(
      'setting_values_level_check',
      sql`level in ('location', 'place', 'printer', 'model', 'profile', 'order')`,
    )
    .execute();
  await describeTable(db, 'setting_values', DESCRIPTION, {
    level:
      'What the value is set for: `location`, `place`, `printer`, `model`, `profile` or `order`.',
    target_id:
      'The id of that location, place, printer, printer model, printer profile or order. Deleting it deletes its rows in the same transaction.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from setting_values where level in ('location', 'place', 'order')`.execute(db);
  await db.schema
    .alterTable('setting_values')
    .dropConstraint('setting_values_level_check')
    .execute();
  await db.schema
    .alterTable('setting_values')
    .addCheckConstraint('setting_values_level_check', sql`level in ('model', 'profile', 'printer')`)
    .execute();
  await describeTable(
    db,
    'setting_values',
    'Setting values of a printer model, a printer profile or a printer, over the farm value (ADR 0013); a missing row means the next level up applies.',
    {
      level: 'What the value is set for: `model`, `profile` or `printer`.',
      target_id:
        'The id of that printer model, printer profile or printer. Deleting it deletes its rows in the same transaction.',
    },
  );
}
