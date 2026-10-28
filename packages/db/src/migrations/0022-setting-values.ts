import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('setting_values')
    .addColumn('level', 'text', (col) => col.notNull().check(sql`level in ('model', 'printer')`))
    .addColumn('target_id', 'uuid', (col) => col.notNull())
    .addColumn('key', 'text', (col) => col.notNull())
    .addColumn('value', 'jsonb', (col) => col.notNull())
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull())
    .addPrimaryKeyConstraint('setting_values_pk', ['level', 'target_id', 'key'])
    .execute();
  await describeTable(
    db,
    'setting_values',
    'Setting values of a printer model or a printer, over the farm value (ADR 0013); a missing row means the next level up applies.',
    {
      level: 'What the value is set for: `model` or `printer`.',
      target_id:
        'The id of that printer model or printer. Deleting it deletes its rows in the same transaction.',
      key: 'Setting name, for example `coolingMin`.',
      value: 'JSON value; ignored when it is no longer valid for the setting or the level.',
      updated_at: 'When the value was last changed.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('setting_values').execute();
}
