import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const TABLE = 'A printer the farm manages, reached through one adapter.';

/**
 * A printer added from now on starts in manual mode, so nothing prints on it by itself (public
 * release spec, safe defaults). Only the column default changes: every existing printer keeps its mode.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table printers alter column mode set default 'manual'`.execute(db);
  await describeTable(db, 'printers', TABLE, {
    mode: 'Set by people: `auto` (the scheduler may use it), `manual`, `out_of_service`. A new printer starts in `manual`.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table printers alter column mode set default 'auto'`.execute(db);
  await describeTable(db, 'printers', TABLE, {
    mode: 'Set by people: `auto` (the scheduler may use it), `manual`, `out_of_service`.',
  });
}
