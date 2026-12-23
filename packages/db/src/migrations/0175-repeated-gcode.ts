import { type Kysely, sql } from 'kysely';

/** Files that print their plate several times: each pass is a run (repeated G-code design). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table plate_versions add column repeat jsonb`.execute(db);
  await sql`alter table plates
    add column clears_itself boolean not null default false`.execute(db);
  await sql`alter table print_runs
    add column loop_id uuid,
    add column loop_pass integer check (loop_pass >= 1),
    add column loop_mark_mm double precision,
    add column loop_mark_s double precision,
    add constraint print_runs_loop
      check (num_nulls(loop_id, loop_pass, loop_mark_mm, loop_mark_s) in (0, 4))`.execute(db);
  await sql`create index print_runs_loop_id on print_runs (loop_id)
    where loop_id is not null`.execute(db);
  await sql`comment on column plate_versions.repeat is
    'The loop with which its file prints the plate several times: "passes" (null for no end), "from" and "to" as shares of the file, "filamentMm" of one pass (null when the file does not say) and "inner", the loops inside a pass. Null for a file that prints once and for versions from before loops were read.'`.execute(
    db,
  );
  await sql`comment on column plates.clears_itself is
    'Whether a person said that the code of the plate takes the parts off the bed; it counts while the file of the version printed has a loop.'`.execute(
    db,
  );
  await sql`comment on column print_runs.loop_id is
    'The id of the first run of the loop: a file that repeats its plate is one run for each pass, and they share this id. Null for a file that does not repeat.'`.execute(
    db,
  );
  await sql`comment on column print_runs.loop_pass is
    'Which pass of its loop the run is, from 1; null for a file that does not repeat.'`.execute(db);
  await sql`comment on column print_runs.loop_mark_mm is
    'The filament the printer''s job had used when the pass began, in millimetres; null for a file that does not repeat.'`.execute(
    db,
  );
  await sql`comment on column print_runs.loop_mark_s is
    'How long the printer''s job had printed when the pass began, in seconds; null for a file that does not repeat.'`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index print_runs_loop_id`.execute(db);
  await sql`alter table print_runs
    drop constraint print_runs_loop,
    drop column loop_mark_s,
    drop column loop_mark_mm,
    drop column loop_pass,
    drop column loop_id`.execute(db);
  await sql`alter table plates drop column clears_itself`.execute(db);
  await sql`alter table plate_versions drop column repeat`.execute(db);
}
