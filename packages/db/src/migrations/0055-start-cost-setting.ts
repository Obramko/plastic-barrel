import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * The start cost becomes a setting on the catalog scale (farm, model, profile, printer): a printer's
 * own cost other than 1 moves to its setting values.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    insert into setting_values (level, target_id, key, value, updated_at)
    select 'printer', id, 'startCost', to_jsonb(start_cost), now()
    from printers where start_cost <> 1
    on conflict (level, target_id, key) do nothing
  `.execute(db);
  await db.schema.alterTable('printers').dropColumn('start_cost').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .addColumn('start_cost', 'integer', (col) =>
      col.notNull().defaultTo(1).check(sql`start_cost > 0`),
    )
    .execute();
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    start_cost:
      'Units of the power source the printer holds while it heats (spec 4.4); at least 1.',
  });
  await sql`
    update printers set start_cost = (v.value #>> '{}')::integer
    from setting_values v
    where v.level = 'printer' and v.target_id = printers.id and v.key = 'startCost'
  `.execute(db);
  await sql`delete from setting_values where key = 'startCost'`.execute(db);
}
