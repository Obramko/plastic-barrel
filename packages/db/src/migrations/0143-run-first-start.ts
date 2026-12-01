import { type Kysely, sql } from 'kysely';

/**
 * A resume after a pause used to overwrite a run's `printing` time, so a paused and resumed run
 * seemed to start at the resume. Such a run has its last pause before its `printing`; it now
 * starts when the farm sent it (`starting`) or, for a print begun on the printer, when the farm made
 * the run. The real first printing time was never stored, so that is as close as it gets.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`update print_runs
    set reached_at = jsonb_set(
      reached_at,
      '{printing}',
      coalesce(reached_at->'starting', to_jsonb(to_char(
        created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
      )))
    )
    where reached_at ? 'printing' and reached_at ? 'paused'
      and (reached_at->>'paused')::timestamptz < (reached_at->>'printing')::timestamptz`.execute(
    db,
  );
  await sql`comment on column print_runs.reached_at is ${sql.lit(
    'The time each state was reached, state to timestamp: the first time for printing, so a resume after a pause does not move it, and the latest time for every other state.',
  )}`.execute(db);
}

/** The overwritten resume times are gone; down only puts the old description back. */
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`comment on column print_runs.reached_at is ${sql.lit(
    'The time each state was reached, state to timestamp.',
  )}`.execute(db);
}
