import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const CAUSES = sql`('printer', 'picked', 'replaced', 'taken', 'archived', 'history')`;
const OLD_CAUSES = sql`('printer', 'picked', 'replaced', 'taken', 'archived')`;

/**
 * The spool history holds a filament entered by hand, without a spool, and stretches built from a
 * printer's own job history, from before the farm recorded it (F161).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table printer_spool_history alter column spool_id drop not null`.execute(db);
  await db.schema
    .alterTable('printer_spool_history')
    .addColumn('manual_material', 'text')
    .addColumn('manual_colour', 'text')
    .execute();
  await db.schema
    .alterTable('printer_spool_history')
    .addCheckConstraint(
      'printer_spool_history_holds_check',
      sql`(spool_id is null) = (manual_material is not null) and (manual_material is null) = (manual_colour is null)`,
    )
    .execute();
  await replaceCauseChecks(db, CAUSES);
  await describeTable(
    db,
    'printer_spool_history',
    'Which spool sat on which printer and tool, from when to when (spec 4.5.13): a Spoolman spool, or a filament a person entered by hand. Spoolman does not know where a spool is, so the farm keeps it from the spools printers report and people put on, and from before it recorded them, from the printers’ own job history.',
    {
      tool: "The tool, from 0, as the printer's T0, T1… macros name it; null for the active spool of a printer without tool macros, and for a stretch from the printer's job history, which does not say the tool.",
      spool_id: "Spoolman's id of the spool, as text; null for a filament entered by hand.",
      manual_material:
        'The material of a filament a person entered by hand for the printer; null for a Spoolman spool.',
      manual_colour:
        'The colour of a filament a person entered by hand, as they entered it; null for a Spoolman spool.',
      loaded_at:
        "When the farm learned the spool was on the tool. A change while the manager was down or the printer away counts from when it was seen. For a stretch from the printer's job history, the start of the first job with the spool; it went on at some time before.",
      loaded_by:
        'What put it there: `printer` (the printer reported it), `picked` (a person picked the spool or entered the filament by hand), `replaced` ("spool replaced" picked it), `history` (built from the printer\'s job history).',
      unloaded_at:
        "When the farm learned the spool left the tool; null while it is still on it. For a stretch from the printer's job history, the end of the last job with the spool; it came off at some time after.",
      unloaded_by:
        "What took it off: the cause of the spool that followed it, `printer` when the printer reported no spool, `taken` when it went to another printer, `archived` when the printer was archived, `history` for a stretch from the printer's job history; null while it is on.",
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from printer_spool_history where spool_id is null or loaded_by = 'history'`.execute(
    db,
  );
  await replaceCauseChecks(db, OLD_CAUSES);
  await db.schema
    .alterTable('printer_spool_history')
    .dropConstraint('printer_spool_history_holds_check')
    .execute();
  await db.schema
    .alterTable('printer_spool_history')
    .dropColumn('manual_material')
    .dropColumn('manual_colour')
    .execute();
  await sql`alter table printer_spool_history alter column spool_id set not null`.execute(db);
}

async function replaceCauseChecks(db: Kysely<unknown>, causes: ReturnType<typeof sql>) {
  await sql`alter table printer_spool_history drop constraint printer_spool_history_loaded_by_check, drop constraint printer_spool_history_unloaded_by_check`.execute(
    db,
  );
  await sql`alter table printer_spool_history add constraint printer_spool_history_loaded_by_check check (loaded_by in ${causes}), add constraint printer_spool_history_unloaded_by_check check (unloaded_by in ${causes})`.execute(
    db,
  );
}
