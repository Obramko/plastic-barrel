import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';

/** What a printer did, for a page about its condition: its runs in a period and its mileage overall. */
export interface PrinterStats {
  /**
   * Runs started since the period's start that have ended, whatever their outcome, with the jobs of
   * the printer's own history that no run recorded (see `printer_job_history`).
   */
  ended: number;
  /** Of them, the ones that stopped with an error or were cancelled, or that Klipper or Moonraker cut off. */
  failed: number;
  /** Parts the runs of the period that ended complete and were settled made, from their yields. */
  parts: number;
  /** Of those parts, how many were rejected. */
  rejected: number;
  /** Every run that ended complete, and every completed job of the printer's own history. */
  prints: number;
  /** How long the printer printed in all its runs and history jobs, in seconds, pauses left out. */
  printedS: number;
  /**
   * Filament the printer extruded, in millimetres: each run's last recorded point, else what the
   * history job of its own job counted, and what each other history job counted.
   */
  filamentMm: number;
  /** When a person last marked a check on the printer as done; null when never. */
  lastCheckedAt: Date | null;
  /**
   * When a configuration file of the printer last changed, by the printer's own time of the file;
   * the first copy of each file is where the farm started, not a change. Null when none changed.
   */
  configChangedAt: Date | null;
}

const EMPTY: PrinterStats = {
  ended: 0,
  failed: 0,
  parts: 0,
  rejected: 0,
  prints: 0,
  printedS: 0,
  filamentMm: 0,
  lastCheckedAt: null,
  configChangedAt: null,
};

type Row = {
  printer_id: string;
  ended: string | number | null;
  failed: string | number | null;
  parts: string | number | null;
  rejected: string | number | null;
  prints: string | number | null;
  printed_s: string | number | null;
  filament_mm: string | number | null;
  last_checked_at: Date | null;
  config_changed_at: Date | null;
};

const count = (value: string | number | null) => (value === null ? 0 : Number(value));

/**
 * Per-printer statistics over print runs, the printers' own job histories, farm actions and
 * configuration versions.
 */
export class PrinterStatsRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /**
   * Every printer with anything to count, by id; a printer with nothing is missing. The period
   * counts runs started at or after `since`.
   */
  async stats(since: Date): Promise<Map<string, PrinterStats>> {
    const { rows } = await sql<Row>`
      with first_runs as (
        select printer_id, min(created_at) as first_at
        from print_runs where printer_id is not null group by printer_id
      ),
      -- The printer's own history counts what no run recorded: a job with a run's job id is that
      -- run, and from the first run on the farm followed the printer itself.
      history as (
        select h.printer_id, h.started_at, h.status, h.printed_s, h.filament_mm
        from printer_job_history h
        left join first_runs f on f.printer_id = h.printer_id
        where (f.first_at is null or h.started_at < f.first_at)
          and not exists (
            select 1 from print_runs r where r.printer_id = h.printer_id and r.job_id = h.job_id
          )
      ),
      activity as (
        -- A run's filament is its curve's last point; a run with no curve (a one-off file, a file
        -- printed once from the printer's list, an external print) takes what the printer's history
        -- counted for its own job. Such a job is no history row of its own, so it counts once.
        select r.printer_id, r.created_at as at, r.outcome, r.printed_s,
          coalesce(
            (r.filament_curve -> -1 ->> 1)::numeric,
            (select j.filament_mm::numeric from printer_job_history j
              where j.printer_id = r.printer_id and j.job_id = r.job_id)
          ) as filament_mm
        from print_runs r
        where r.printer_id is not null
        union all
        select printer_id, started_at,
          case
            when status = 'completed' then 'complete'
            when status = 'cancelled' then 'cancelled'
            when status in ('error', 'klippy_shutdown', 'klippy_disconnect', 'interrupted', 'server_exit')
              then 'error'
          end,
          printed_s, filament_mm::numeric
        from history
      ),
      runs as (
        select printer_id,
          count(*) filter (where outcome is not null and at >= ${since}) as ended,
          count(*) filter (where outcome in ('error', 'cancelled') and at >= ${since}) as failed,
          count(*) filter (where outcome = 'complete') as prints,
          coalesce(sum(printed_s), 0) as printed_s,
          coalesce(sum(filament_mm), 0) as filament_mm
        from activity
        group by printer_id
      ),
      parts as (
        select r.printer_id,
          coalesce((select sum(value::numeric) from jsonb_each_text(r.yields)), 0) as made,
          coalesce((select sum(value::numeric) from jsonb_each_text(r.rejects)), 0) as rejected
        from print_runs r
        where r.printer_id is not null and r.outcome = 'complete' and r.settled_at is not null
          and r.created_at >= ${since}
      ),
      parts_by_printer as (
        select printer_id, sum(made) as parts, sum(rejected) as rejected
        from parts group by printer_id
      ),
      checks as (
        select printer_id, max(at) as last_checked_at
        from farm_actions
        where kind = 'check_confirmed' and printer_id is not null
        group by printer_id
      ),
      changes as (
        select v.printer_id, max(v.modified_at) as config_changed_at
        from config_versions v
        where exists (
          select 1 from config_versions earlier
          where earlier.printer_id = v.printer_id and earlier.path = v.path and earlier.id < v.id
        )
        group by v.printer_id
      ),
      printers as (
        select printer_id from runs
        union select printer_id from history
        union select printer_id from checks
        union select printer_id from changes
      )
      select p.printer_id, runs.ended, runs.failed, parts_by_printer.parts,
        parts_by_printer.rejected, runs.prints, runs.printed_s, runs.filament_mm,
        checks.last_checked_at, changes.config_changed_at
      from printers p
      left join runs on runs.printer_id = p.printer_id
      left join parts_by_printer on parts_by_printer.printer_id = p.printer_id
      left join checks on checks.printer_id = p.printer_id
      left join changes on changes.printer_id = p.printer_id
    `.execute(this.#db);
    return new Map(
      rows.map((row) => [
        row.printer_id,
        {
          ...EMPTY,
          ended: count(row.ended),
          failed: count(row.failed),
          parts: count(row.parts),
          rejected: count(row.rejected),
          prints: count(row.prints),
          printedS: count(row.printed_s),
          filamentMm: Math.round(count(row.filament_mm)),
          lastCheckedAt: row.last_checked_at,
          configChangedAt: row.config_changed_at,
        },
      ]),
    );
  }
}
