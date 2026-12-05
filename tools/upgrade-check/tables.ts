import { type Kysely, sql } from 'kysely';

/** The rows of every table of the database, by table name; the migrations' own tables left out. */
export async function tableCounts(db: Kysely<unknown>): Promise<Record<string, number>> {
  const { rows } = await sql<{ name: string; rows: string }>`
    select table_name as name,
      (xpath('/row/n/text()',
        query_to_xml(format('select count(*) as n from public.%I', table_name), false, true, '')))[1]::text as rows
    from information_schema.tables
    where table_schema = 'public' and table_type = 'BASE TABLE'
      and table_name not like 'kysely_migration%'
    order by table_name`.execute(db);
  return Object.fromEntries(rows.map((row) => [row.name, Number(row.rows)]));
}

/**
 * Tables that may lose rows on the way from the baseline to the candidate, and why. Every other
 * table keeps at least the rows it had: the server may add some at start, never take them away.
 */
export const EXPECTED_LOSSES: Readonly<Record<string, string>> = {
  queue_shift_people:
    'migration 0151 moves the people on shift into the queue conditions and drops the table',
  stored_file_bytes:
    'since migration 0150 a marked copy is made from its original when it is read, and its own bytes go',
};

/** Each table that lost rows, or went, without a reason in `allowed`: "table: before -> after". */
export function lostRows(
  before: Record<string, number>,
  after: Record<string, number>,
  allowed: Readonly<Record<string, string>> = EXPECTED_LOSSES,
): string[] {
  return Object.entries(before)
    .filter(([table, rows]) => !(table in allowed) && (after[table] ?? -1) < rows)
    .map(([table, rows]) => `${table}: ${rows} -> ${after[table] ?? 'gone'}`);
}
