import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * What each tool of a printer with several holds: the spool its `T<n>` macro names, or what a person
 * said when the spool was taken off (untracked filament per head design 8.1).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table printer_tools (
    printer_id uuid not null references printers (id) on delete cascade,
    tool integer not null check (tool >= 0),
    spool_id text,
    untracked jsonb,
    untracked_last jsonb,
    empty_since timestamptz,
    empty_by text check (empty_by in ('by_hand', 'taken')),
    primary key (printer_id, tool),
    constraint printer_tools_empty_check check ((empty_since is null) = (empty_by is null)),
    constraint printer_tools_holds_check check (
      (spool_id is not null)::int + (untracked is not null)::int + (empty_since is not null)::int <= 1
    )
  )`.execute(db);
  await describeTable(
    db,
    'printer_tools',
    'What each tool of a printer with tool macros (`T0`, `T1`) holds, as the printer last reported it or a person said; a printer without them has no rows.',
    {
      printer_id: 'The printer.',
      tool: 'The tool, from 0.',
      spool_id:
        "Spoolman's id of the spool the tool's macro or saved variable names, as text; null when it names none.",
      untracked:
        'Filament the farm does not track on the tool: `{ since, changedAt, entries }`, as `printers.untracked_filament`. Null unless a person said so.',
      untracked_last:
        'The last list `untracked` held, as its `entries`, offered again the next time the spool is unlinked from the tool; null before the first.',
      empty_since:
        'When the tool became empty: a person said nothing is loaded, or its spool went elsewhere. No print that uses the tool starts while it is set. Null unless empty.',
      empty_by: 'How it became empty: `by_hand` or `taken`; null unless empty.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table printer_tools`.execute(db);
}
