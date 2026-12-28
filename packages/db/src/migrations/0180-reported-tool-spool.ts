import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * What the printer last named for a tool, beside the spool that is on it: a spool made active at the
 * printer without naming a tool goes on the active one, while the tool's macro still names the old
 * spool (untracked filament per head design 2.5). Until now the two were always the same.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table printer_tools add column reported_spool_id text`.execute(db);
  await sql`update printer_tools set reported_spool_id = spool_id`.execute(db);
  await describeTable(
    db,
    'printer_tools',
    'What each tool of a printer with tool macros (`T0`, `T1`) holds, as the printer last reported it or a person said; a printer without them has no rows.',
    {
      spool_id:
        "Spoolman's id of the spool on the tool, as text: the one the tool's macro or saved variable names, or one made active at the printer without naming a tool while this tool was the active one; null for none.",
      reported_spool_id:
        "Spoolman's id of the spool the tool's macro or saved variable last named, as text; null when it named none. A report of the same value changes nothing.",
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table printer_tools drop column reported_spool_id`.execute(db);
}
