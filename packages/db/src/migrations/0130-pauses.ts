import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * Pauses of queues, rows, parts and products (scheduler rethink spec 11.7): what is paused neither
 * starts nor is suggested until a person resumes it or the moment it was set to end.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('pauses')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('target_kind', 'text', (col) =>
      col.notNull().check(sql`target_kind in ('queue', 'row', 'part', 'product')`),
    )
    .addColumn('target_id', 'uuid', (col) => col.notNull())
    .addColumn('until', 'timestamptz')
    .addColumn('paused_by_id', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('paused_by_name', 'text', (col) => col.notNull())
    .addColumn('paused_at', 'timestamptz', (col) => col.notNull())
    .addUniqueConstraint('pauses_target', ['target_kind', 'target_id'])
    .execute();
  await describeTable(
    db,
    'pauses',
    'Pauses of queues, rows, parts and products (scheduler rethink spec 11.7). Nothing paused starts or is suggested. A queue’s and a row’s pause hold in their queue; a part’s and a product’s across the farm.',
    {
      id: 'Identifier.',
      target_kind:
        'queue, row, part, or product: a product’s pause reaches the rows of orders for that product.',
      target_id:
        'The paused queue, row, part or product. No reference: the pause goes with it in the code that removes it.',
      until: 'When the pause ends by itself; null while it lasts until a person resumes it.',
      paused_by_id: 'Who paused it; null once that account is deleted.',
      paused_by_name: 'Their username at the time.',
      paused_at: 'When it was paused.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('pauses').execute();
}
