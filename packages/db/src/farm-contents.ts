/**
 * What a farm would lose when an archive replaces it, and what it is printing (restore over a farm
 * design, sections 2 and 3). The database may be at an older or a newer migration than this build, so
 * tables are read by name, and one that is missing counts as empty.
 */
import { type Kysely, type SqlBool, sql } from 'kysely';
import type { Database } from './database.ts';
import { tableExists } from './farm-backup.ts';

/** The tables a person would miss, in the order they are listed in. */
const COUNTED = [
  'orders',
  'print_runs',
  'printers',
  'parts',
  'products',
  'plates',
  'plate_versions',
  'customers',
  'queue_rows',
  'users',
] as const;

export type CountedTable = (typeof COUNTED)[number];

/** How many people are named; the count says how many more there are. */
const NAMES = 10;

export interface FarmLoss {
  table: CountedTable;
  total: number;
  /** How many of them were made after the archive. */
  newer: number;
  /** For people, the names of the newer ones, up to ten; empty for anything else. */
  names: string[];
}

/** The farm's rows, by table, and how many are newer than `since`; empty tables are left out. */
export async function farmLoss(db: Kysely<Database>, since: Date): Promise<FarmLoss[]> {
  const losses: FarmLoss[] = [];
  for (const table of COUNTED) {
    if (!(await tableExists(db, table))) continue;
    // A kiosk is a user of its own that nobody signs in as.
    const people =
      table === 'users' && (await tableExists(db, 'kiosks'))
        ? sql<SqlBool>`id not in (select user_id from kiosks)`
        : sql<SqlBool>`true`;
    const { rows } = await sql<{ total: number; newer: number }>`
      select count(*)::int as total, count(*) filter (where created_at > ${since})::int as newer
      from ${sql.table(table)} where ${people}`.execute(db);
    const { total, newer } = rows[0] ?? { total: 0, newer: 0 };
    if (total === 0) continue;
    let names: string[] = [];
    if (table === 'users' && newer > 0) {
      const joined = await sql<{ username: string }>`
        select username from users where ${people} and created_at > ${since}
        order by created_at, username limit ${NAMES}`.execute(db);
      names = joined.rows.map((row) => row.username);
    }
    losses.push({ table, total, newer, names });
  }
  return losses;
}

/** A run the farm last saw under way. */
export interface OpenRun {
  printer: string;
  /** The plate's name; null for a print of a file that is not a plate. */
  plate: string | null;
  state: string;
}

export async function openRuns(db: Kysely<Database>): Promise<OpenRun[]> {
  if (!(await tableExists(db, 'print_runs'))) return [];
  const { rows } = await sql<OpenRun>`
    select r.printer_name as printer, p.name as plate, r.state
    from print_runs r
    left join plate_versions v on v.id = r.version_id
    left join plates p on p.id = v.plate_id
    where r.state <> 'ended'
    order by r.printer_name, r.created_at`.execute(db);
  return rows;
}
