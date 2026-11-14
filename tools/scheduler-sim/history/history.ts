/**
 * The tables a replay of a farm's print history needs (main spec 8.6), read from a database or
 * from an export of one. Rows come back as the database has them; `farm-at.ts` rebuilds the farm
 * at one moment from them.
 *
 * A farm's database may be older than this code: a table it does not have yet reads as empty, and
 * a column it does not have yet is missing from its rows. Code that reads a column added after
 * the first replays (marked `newer` below) treats it as possibly absent.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from '@plastic-barrel/db';
import { type Kysely, type Selectable, sql } from 'kysely';

type Row<T extends keyof Database> = Selectable<Database[T]>;

/** A schedule exception with its date as the database's local date, "YYYY-MM-DD". */
export type ExceptionRow = Omit<Row<'schedule_exceptions'>, 'date'> & { date: string };

/** Which table each part of the history comes from. */
export const TABLES = {
  printers: 'printers',
  places: 'places',
  locations: 'locations',
  powerSources: 'power_sources',
  runs: 'print_runs',
  runSlots: 'print_run_slots',
  spoolChanges: 'print_run_spool_changes',
  allocations: 'print_run_allocations',
  plates: 'plates',
  versions: 'plate_versions',
  versionParts: 'plate_version_parts',
  versionSlots: 'plate_version_slots',
  versionRoles: 'plate_version_roles',
  filamentProfiles: 'filament_profiles',
  profileFilaments: 'filament_profile_filaments',
  partRoles: 'part_roles',
  colourFilaments: 'colour_filaments',
  orders: 'orders',
  colourRules: 'order_colour_rules',
  batches: 'batches',
  batchParts: 'batch_parts',
  bomLines: 'bom_lines',
  lots: 'stock_lots',
  movements: 'stock_movements',
  queues: 'queues',
  queuePrinters: 'queue_printers',
  schedules: 'person_schedules',
  hours: 'location_hours',
  exceptions: 'schedule_exceptions',
  changes: 'presence_changes',
  blocks: 'print_blocks',
  farmSettings: 'farm_settings',
  printerLog: 'printer_log',
} as const satisfies Record<string, keyof Database>;

type Tables = typeof TABLES;

export type History = {
  [K in keyof Tables]: K extends 'exceptions' ? ExceptionRow[] : Row<Tables[K]>[];
};

/** A column's values as the export keeps them: a time as an ISO string, a date as "YYYY-MM-DD". */
type ColumnKind = 'timestamp' | 'date';

/** What an export holds besides the rows: enough to read them back as the database gave them. */
interface Manifest {
  format: 1;
  /** The last migration of the database the export came from, null when it has none. */
  migration: string | null;
  /** The time and date columns of each table, so they read back as `Date` and local dates. */
  columns: Record<string, Record<string, ColumnKind>>;
}

const MANIFEST = 'manifest.json';

/** "YYYY-MM-DD" of a `date` column, which the driver gives as local midnight. */
function localDay(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

function sortHistory(history: History): History {
  const byTime = <T>(rows: T[], at: (row: T) => Date) =>
    [...rows].sort((a, b) => at(a).getTime() - at(b).getTime());
  return {
    ...history,
    runs: byTime(history.runs, (r) => r.created_at),
    spoolChanges: byTime(history.spoolChanges, (c) => c.at),
    orders: byTime(history.orders, (o) => o.created_at),
    changes: byTime(history.changes, (c) => c.said_at),
  };
}

async function columnKinds(db: Kysely<Database>): Promise<Manifest['columns']> {
  const { rows } = await sql<{ table_name: string; column_name: string; data_type: string }>`
    select table_name, column_name, data_type from information_schema.columns
    where table_schema = current_schema() and (data_type like 'timestamp%' or data_type = 'date')
  `.execute(db);
  const columns: Manifest['columns'] = {};
  for (const row of rows) {
    const kind: ColumnKind = row.data_type === 'date' ? 'date' : 'timestamp';
    columns[row.table_name] = { ...columns[row.table_name], [row.column_name]: kind };
  }
  return columns;
}

/** Reads the history from a database: a restored copy of a farm, never a live one. */
export async function readHistory(db: Kysely<Database>): Promise<History> {
  const { rows } = await sql<{ table_name: string }>`
    select table_name from information_schema.tables where table_schema = current_schema()
  `.execute(db);
  const present = new Set(rows.map((r) => r.table_name));
  const read = async (table: keyof Database) =>
    present.has(table)
      ? ((await db.selectFrom(table).selectAll().execute()) as unknown as Record<string, unknown>[])
      : [];
  const history: Record<string, unknown[]> = {};
  for (const [key, table] of Object.entries(TABLES)) {
    history[key] = await read(table);
  }
  history.exceptions = (history.exceptions as Array<Row<'schedule_exceptions'>>).map((row) => ({
    ...row,
    date: localDay(row.date),
  }));
  return sortHistory(history as History);
}

/**
 * Writes the history of a database as an export: one JSON file per table and a manifest. The
 * directory must stay out of the repository (`.local-data/` is ignored).
 */
export async function exportHistory(db: Kysely<Database>, dir: string): Promise<History> {
  const history = await readHistory(db);
  const migration = await sql<{
    name: string;
  }>`select name from kysely_migration order by name desc limit 1`
    .execute(db)
    .then((r) => r.rows[0]?.name ?? null)
    .catch(() => null);
  writeExport(history, dir, { migration, columns: await columnKinds(db) });
  return history;
}

/** Writes `history` into `dir`. Without column kinds, every `Date` value counts as a timestamp. */
export function writeExport(
  history: History,
  dir: string,
  meta: { migration?: string | null; columns?: Manifest['columns'] } = {},
): void {
  mkdirSync(dir, { recursive: true });
  const columns: Manifest['columns'] = { ...meta.columns };
  for (const [key, table] of Object.entries(TABLES)) {
    const rows = history[key as keyof History] as unknown as Record<string, unknown>[];
    if (meta.columns === undefined) {
      for (const row of rows) {
        for (const [column, value] of Object.entries(row)) {
          if (value instanceof Date) {
            columns[table] = { ...columns[table], [column]: 'timestamp' };
          }
        }
      }
    }
    writeFileSync(join(dir, `${table}.json`), `${JSON.stringify(rows, null, 1)}\n`);
  }
  // The exception dates are written as local dates already.
  columns.schedule_exceptions = { ...columns.schedule_exceptions, date: 'date' };
  const manifest: Manifest = { format: 1, migration: meta.migration ?? null, columns };
  writeFileSync(join(dir, MANIFEST), `${JSON.stringify(manifest, null, 1)}\n`);
}

/** Reads an export written by `exportHistory` or `writeExport`; a missing table reads as empty. */
export function readExport(dir: string): History {
  const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as Manifest;
  if (manifest.format !== 1) throw new Error(`Unknown export format ${String(manifest.format)}`);
  const history: Record<string, unknown[]> = {};
  for (const [key, table] of Object.entries(TABLES)) {
    let rows: Record<string, unknown>[];
    try {
      rows = JSON.parse(readFileSync(join(dir, `${table}.json`), 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      rows = [];
    }
    const kinds = manifest.columns[table] ?? {};
    history[key] = rows.map((row) => {
      const out: Record<string, unknown> = { ...row };
      for (const [column, kind] of Object.entries(kinds)) {
        const value = out[column];
        if (typeof value !== 'string') continue;
        out[column] = kind === 'date' ? value.slice(0, 10) : new Date(value);
      }
      return out;
    });
  }
  return sortHistory(history as History);
}
