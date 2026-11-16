import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** Who switched the scheduler's mode and when (scheduler switch spec, section 7). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('scheduler_mode_changes')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('from_mode', 'text', (col) =>
      col.notNull().check(sql`from_mode in ('off', 'shadow', 'on')`),
    )
    .addColumn('to_mode', 'text', (col) =>
      col.notNull().check(sql`to_mode in ('off', 'shadow', 'on')`),
    )
    .addColumn('changed_by_id', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('changed_by_name', 'text', (col) => col.notNull())
    .addColumn('at', 'timestamptz', (col) => col.notNull())
    .addColumn('seq', 'bigint', (col) => col.generatedAlwaysAsIdentity())
    .execute();
  await db.schema
    .createIndex('scheduler_mode_changes_at')
    .on('scheduler_mode_changes')
    .column('at')
    .execute();
  await describeTable(
    db,
    'scheduler_mode_changes',
    'Every change of the scheduler mode, from the switch on the farm page or the farm settings (scheduler switch spec 7.1). The farm page shows the latest as "since 19:30, Bob". Kept for good.',
    {
      id: 'Identifier.',
      from_mode: 'The mode before the change: `off`, `shadow` or `on`.',
      to_mode: 'The mode after the change: `off`, `shadow` or `on`.',
      changed_by_id:
        'Who changed it; null for a change nobody made by hand and once the account is deleted.',
      changed_by_name: 'Their username at the time, kept for when the account is gone.',
      at: 'When the mode changed.',
      seq: 'The order of the changes, for two made within the same moment.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('scheduler_mode_changes').execute();
}
