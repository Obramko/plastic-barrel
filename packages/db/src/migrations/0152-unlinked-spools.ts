import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const CAUSES = sql`('printer', 'picked', 'replaced', 'taken', 'archived', 'unlinked', 'history')`;
const OLD_CAUSES = sql`('printer', 'picked', 'replaced', 'taken', 'archived', 'history')`;

/**
 * A person unlinks the Spoolman spool from a printer (untracked filament design): the printer is then
 * empty, which the runtime keeps beside the "filament ran out" mark, or holds filament the farm does
 * not track, which the printer and its spool history keep as a list of filament profiles with colours.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table printers
    add column untracked_filament jsonb,
    add column untracked_filament_last jsonb,
    add column empty_since timestamptz,
    add column empty_by text check (empty_by in ('by_hand', 'taken')),
    add column empty_sensor_seen boolean not null default false,
    add constraint printers_empty_check check ((empty_since is null) = (empty_by is null)),
    add constraint printers_empty_or_untracked_check
      check (empty_since is null or untracked_filament is null)`.execute(db);
  const printers = await sql<{ text: string | null }>`
    select obj_description('printers'::regclass, 'pg_class') as text`.execute(db);
  await describeTable(
    db,
    'printers',
    printers.rows[0]?.text ?? 'A printer the farm manages, reached through one adapter.',
    {
      untracked_filament:
        'Filament the farm does not track, after a person unlinked the spool: `{ since, changedAt, entries }`, `entries` a list of `{ filamentProfileId, namedColourIds }` (no colour ids: any colour of the profile), `since` when tracking went off, `changedAt` when the list was last saved, as ISO times. Null while the printer is tracked, has no spool chosen, or is empty.',
      untracked_filament_last:
        'The last list `untracked_filament` held, as its `entries`, offered again the next time a spool is unlinked; null before the first.',
      empty_since:
        'When the printer became empty: a person said nothing is loaded, or its spool went to another printer. No print starts while it is set. Null unless empty.',
      empty_by: 'How it became empty: `by_hand` or `taken`; null unless empty.',
      empty_sensor_seen:
        'Whether a switched-on filament sensor of the printer has read no filament since it became empty; once it has, the sensor reading filament again ends the empty mark. False unless empty.',
    },
  );

  await sql`alter table printer_spool_history add column untracked jsonb`.execute(db);
  await sql`alter table printer_spool_history drop constraint printer_spool_history_holds_check`.execute(
    db,
  );
  await sql`alter table printer_spool_history add constraint printer_spool_history_holds_check check (
    (spool_id is not null)::int + (manual_material is not null)::int + (untracked is not null)::int = 1
    and (manual_material is null) = (manual_colour is null)
  )`.execute(db);
  await replaceCauseChecks(db, CAUSES);
  const history = await sql<{ text: string | null }>`
    select obj_description('printer_spool_history'::regclass, 'pg_class') as text`.execute(db);
  await describeTable(
    db,
    'printer_spool_history',
    history.rows[0]?.text ?? 'Which spool sat on which printer and tool, from when to when.',
    {
      spool_id:
        "Spoolman's id of the spool, as text; null for a filament entered by hand or filament without tracking.",
      untracked:
        'Filament without tracking: the list a person gave of what may be loaded, `[{ filamentProfileId, namedColourIds }]`, as last saved while the stretch was open; null for a spool or a filament entered by hand.',
      loaded_by:
        'What put it there: `printer` (the printer reported it), `picked` (a person picked the spool or entered the filament by hand), `replaced` ("spool replaced" picked it), `unlinked` (a person unlinked the spool and said what is loaded without tracking), `history` (built from the printer\'s job history).',
      unloaded_by:
        "What took it off: the cause of the spool that followed it, `printer` when the printer reported no spool, `taken` when it went to another printer, `unlinked` when a person unlinked it, `archived` when the printer was archived, `history` for a stretch from the printer's job history; null while it is on.",
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from printer_spool_history where untracked is not null`.execute(db);
  await sql`update printer_spool_history set unloaded_by = 'printer' where unloaded_by = 'unlinked'`.execute(
    db,
  );
  await replaceCauseChecks(db, OLD_CAUSES);
  await sql`alter table printer_spool_history drop constraint printer_spool_history_holds_check`.execute(
    db,
  );
  await sql`alter table printer_spool_history add constraint printer_spool_history_holds_check check (
    (spool_id is null) = (manual_material is not null) and (manual_material is null) = (manual_colour is null)
  )`.execute(db);
  await sql`alter table printer_spool_history drop column untracked`.execute(db);
  await sql`alter table printers
    drop constraint printers_empty_or_untracked_check,
    drop constraint printers_empty_check,
    drop column untracked_filament, drop column untracked_filament_last,
    drop column empty_since, drop column empty_by, drop column empty_sensor_seen`.execute(db);
}

async function replaceCauseChecks(db: Kysely<unknown>, causes: ReturnType<typeof sql>) {
  await sql`alter table printer_spool_history drop constraint printer_spool_history_loaded_by_check, drop constraint printer_spool_history_unloaded_by_check`.execute(
    db,
  );
  await sql`alter table printer_spool_history add constraint printer_spool_history_loaded_by_check check (loaded_by in ${causes}), add constraint printer_spool_history_unloaded_by_check check (unloaded_by in ${causes})`.execute(
    db,
  );
}
