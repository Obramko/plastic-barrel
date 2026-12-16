import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * A plate remembers the version a person chose as current, and a deleted version keeps its row and
 * number for history (plate current version spec 7).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table plates
    add column chosen_version_id uuid references plate_versions(id) on delete set null`.execute(db);
  await sql`alter table plate_versions add column deleted_at timestamptz`.execute(db);
  await describeTable(
    db,
    'plates',
    'One sliced file with the parts it prints, such as "Wand handles x4" (M2a spec 2.5). It has no colour; its versions hold the file, the yields, the slots and the role map.',
    {
      chosen_version_id:
        'The version a person marked as current; null while the newest printable version is current.',
    },
  );
  await describeTable(
    db,
    'plate_versions',
    'An immutable version of a plate (M2a spec 2.5). Its files are in plate_version_files; a version without a marked file never prints.',
    {
      deleted_at:
        'When a person deleted this version. It keeps its row and number for history but leaves the plate and never prints.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table plates drop column chosen_version_id`.execute(db);
  await sql`alter table plate_versions drop column deleted_at`.execute(db);
}
