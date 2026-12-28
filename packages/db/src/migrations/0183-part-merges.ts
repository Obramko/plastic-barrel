import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * Merging parts (merging parts spec): what became of a part that was merged into another. Merging is a
 * permission of its own; everyone who manages the catalog gets it.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('part_merges')
    .addColumn('old_id', 'uuid', (col) => col.primaryKey())
    .addColumn('part_id', 'uuid', (col) => col.notNull().references('parts.id').onDelete('cascade'))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('merged_at', 'timestamptz', (col) => col.notNull())
    .addColumn('merged_by', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .execute();
  await describeTable(
    db,
    'part_merges',
    'Parts that were merged into another and are gone (merging parts spec 2). Links to them lead to the part that stayed, and files from the slicer are known by their names.',
    {
      old_id: 'The id the merged part had. No reference: the part is gone.',
      part_id:
        'The part that stayed. When it is merged itself, this follows to the part it went into.',
      name: 'The name the merged part had.',
      merged_at: 'When it was merged.',
      merged_by: 'Who merged it; null when that account is gone.',
    },
  );
  await sql`create index part_merges_part on part_merges (part_id)`.execute(db);
  for (const table of ['roles', 'api_tokens'] as const) {
    await sql`update ${sql.table(table)}
      set permissions = array_append(permissions, 'catalog.merge')
      where 'catalog.manage' = any(permissions) and not ('catalog.merge' = any(permissions))`.execute(
      db,
    );
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of ['roles', 'api_tokens'] as const) {
    await sql`update ${sql.table(table)}
      set permissions = array_remove(permissions, 'catalog.merge')
      where 'catalog.merge' = any(permissions)`.execute(db);
  }
  await db.schema.dropTable('part_merges').execute();
}
