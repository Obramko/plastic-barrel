import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const LEVELS = ['location', 'place', 'printer', 'model', 'profile', 'order'];

async function allowLevels(db: Kysely<unknown>, levels: readonly string[]): Promise<void> {
  await db.schema
    .alterTable('setting_values')
    .dropConstraint('setting_values_level_check')
    .execute();
  await db.schema
    .alterTable('setting_values')
    .addCheckConstraint(
      'setting_values_level_check',
      sql`level in (${sql.join(levels.map((level) => sql.lit(level)))})`,
    )
    .execute();
}

/** A queue holds setting values (ADR 0027), and every Night the farm made prefers less idle time. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await allowLevels(db, [...LEVELS, 'queue']);
  await sql`
    insert into setting_values (level, target_id, key, value, updated_at)
    select 'queue', id, 'groupPick', '"least_idle"', now() from queues where preset = 'night'
  `.execute(db);
  await describeTable(
    db,
    'setting_values',
    'Setting values of a location, a place, a printer, a printer model, a printer profile, an order or a queue, over the farm value (ADR 0013, ADR 0027); a missing row means the next level up applies.',
    {
      level:
        'What the value is set for: `location`, `place`, `printer`, `model`, `profile`, `order` or `queue`.',
      target_id:
        'The id of that location, place, printer, printer model, printer profile, order or queue. Deleting it deletes its rows in the same transaction.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from setting_values where level = 'queue'`.execute(db);
  await allowLevels(db, LEVELS);
  await describeTable(
    db,
    'setting_values',
    'Setting values of a location, a place, a printer, a printer model, a printer profile or an order, over the farm value (ADR 0013); a missing row means the next level up applies.',
    {
      level:
        'What the value is set for: `location`, `place`, `printer`, `model`, `profile` or `order`.',
      target_id:
        'The id of that location, place, printer, printer model, printer profile or order. Deleting it deletes its rows in the same transaction.',
    },
  );
}
