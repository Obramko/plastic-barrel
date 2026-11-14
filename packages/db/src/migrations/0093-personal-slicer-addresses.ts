import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * A slicer address belongs to one person and one printer profile (personal slicer addresses design).
 * The shared addresses go: everyone sets up their own after the release. `slicer.keys`, which managed
 * the shared keys, leaves every role and token.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`delete from slicer_endpoints`.execute(db);
  await db.schema
    .alterTable('slicer_endpoints')
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .execute();
  await db.schema
    .alterTable('slicer_endpoints')
    .dropConstraint('slicer_endpoints_printer_profile_id_key')
    .execute();
  await db.schema
    .alterTable('slicer_endpoints')
    .addUniqueConstraint('slicer_endpoints_profile_user_key', ['printer_profile_id', 'user_id'])
    .execute();
  await db.schema
    .createIndex('slicer_endpoints_user_idx')
    .on('slicer_endpoints')
    .column('user_id')
    .execute();
  for (const table of ['roles', 'api_tokens'] as const) {
    await sql`update ${sql.table(table)} set permissions = array_remove(permissions, 'slicer.keys')
      where 'slicer.keys' = any(permissions)`.execute(db);
  }
  await describeTable(
    db,
    'slicer_endpoints',
    'A slicer address of one person for one printer profile (personal slicer addresses design): its own address under /slicer/ and a key, through which a slicer sends files as it would to OctoPrint. A file sent through it is recorded as sent by its owner.',
    {
      printer_profile_id:
        'The printer profile every file sent here is taken for; one address per person and profile.',
      user_id:
        'The person it belongs to, recorded as the sender of every file that comes through it; it works only while they hold files.upload, and goes with their account.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from slicer_endpoints`.execute(db);
  await db.schema.dropIndex('slicer_endpoints_user_idx').execute();
  await db.schema
    .alterTable('slicer_endpoints')
    .dropConstraint('slicer_endpoints_profile_user_key')
    .execute();
  await db.schema.alterTable('slicer_endpoints').dropColumn('user_id').execute();
  await db.schema
    .alterTable('slicer_endpoints')
    .addUniqueConstraint('slicer_endpoints_printer_profile_id_key', ['printer_profile_id'])
    .execute();
}
