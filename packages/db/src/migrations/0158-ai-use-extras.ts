import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * What each use of an AI may send besides what it cannot do without, as the farm allowed it (part
 * suggestions spec, "What is sent"). Empty until someone allows something.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table ai_uses add column sends text[] not null default '{}'`.execute(db);
  await describeTable(
    db,
    'ai_uses',
    'Which AI connection a place in the farm asks. A use with no row is not used.',
    {
      sends:
        'What the farm allowed the use to send besides what it always needs, such as `file_name` or `product_names` for `part_suggestions`. Empty: only the necessary.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table ai_uses drop column sends`.execute(db);
}
