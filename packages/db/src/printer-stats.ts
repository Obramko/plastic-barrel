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

/**
 * How a printer spent a period, in seconds. The parts add up to the period, which starts no earlier
 * than the printer was added.
 */
export interface PrinterTime {
  periodS: number;
  /** From a run's start, upload and heating included, to its end, its pauses left out. */
  printingS: number;
  /**
   * A run's pauses, and the time from a run's end until its plate was cleared or the next run began.
   */
  waitingS: number;
  /** Out of reach, Klipper in error or out of service, outside the two above. */
  unavailableS: number;
  /** The rest: the printer could print and did not. */
  idleS: number;
}

/** A printer's bed over time: how long a measurement takes and where its deviation went. */
export interface PrinterBed {
  /** The median duration of the last five controlled measurements that ended done; null without. */
  measureS: number | null;
  /**
   * The oldest and the newest deviation in the period, in millimetres, of the controlled
   * measurements when the period has any, else of the quick meshes; null with fewer than two.
   */
  firstMm: number | null;
  lastMm: number | null;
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

  /**
   * How each active printer spent `[since, until)`, by id. Runs and pauses come from the farm's own
   * records; unavailable spans only from when the farm began to keep them, so earlier time counts
   * as idle.
   */
  async time(since: Date, until: Date): Promise<Map<string, PrinterTime>> {
    const { rows } = await sql<{
      printer_id: string;
      period_s: string | number;
      printing_s: string | number;
      waiting_s: string | number;
      unavailable_s: string | number;
    }>`
      with periods as (
        select id as printer_id,
          tstzmultirange(tstzrange(greatest(${since}::timestamptz, created_at), ${until}::timestamptz)) as period
        from printers
        where archived_at is null and greatest(${since}::timestamptz, created_at) < ${until}::timestamptz
      ),
      runs as (
        select r.printer_id, r.created_at as began, r.state, r.settled_at,
          case
            when r.state = 'ended' then coalesce((r.reached_at ->> 'ended')::timestamptz, r.created_at)
            when r.state = 'unclear'
              then coalesce((r.reached_at ->> 'unclear')::timestamptz, r.created_at)
            else ${until}::timestamptz
          end as ended,
          lead(r.created_at) over (partition by r.printer_id order by r.created_at) as next_at
        from print_runs r
        join periods p on p.printer_id = r.printer_id
        where r.created_at < ${until}::timestamptz
      ),
      busy as (
        select printer_id, range_agg(tstzrange(began, greatest(began, ended))) as spans
        from runs group by printer_id
      ),
      waits as (
        select printer_id, range_agg(span) as spans from (
          -- A plate waits from its run's end until it is cleared or the next run begins.
          select printer_id, tstzrange(ended, greatest(ended, least(
            coalesce(settled_at, ${until}::timestamptz),
            coalesce(next_at, ${until}::timestamptz),
            ${until}::timestamptz
          ))) as span
          from runs where state = 'ended'
          union all
          select l.printer_id, tstzrange(l.raised_at, greatest(l.raised_at, l.cleared_at))
          from printer_log l join periods p on p.printer_id = l.printer_id
          where l.condition = 'paused' and l.cleared_at is not null
          union all
          select p.id, tstzrange(p.paused_at, greatest(p.paused_at, ${until}::timestamptz))
          from printers p join periods on periods.printer_id = p.id
          where p.paused_at is not null
        ) spans
        group by printer_id
      ),
      downs as (
        select d.printer_id,
          range_agg(tstzrange(d.started_at, greatest(d.started_at, coalesce(d.ended_at, ${until}::timestamptz)))) as spans
        from printer_downtime d join periods p on p.printer_id = d.printer_id
        group by d.printer_id
      ),
      cut as (
        select p.printer_id, p.period,
          coalesce(w.spans, '{}'::tstzmultirange) * p.period as waiting,
          coalesce(b.spans, '{}'::tstzmultirange) * p.period as busy,
          coalesce(d.spans, '{}'::tstzmultirange) * p.period as down
        from periods p
        left join busy b on b.printer_id = p.printer_id
        left join waits w on w.printer_id = p.printer_id
        left join downs d on d.printer_id = p.printer_id
      ),
      parts as (
        select printer_id, period, waiting,
          busy - waiting as printing,
          down - busy - waiting as unavailable
        from cut
      )
      select printer_id,
        (select coalesce(sum(extract(epoch from upper(r) - lower(r))), 0) from unnest(period) r) as period_s,
        (select coalesce(sum(extract(epoch from upper(r) - lower(r))), 0) from unnest(printing) r) as printing_s,
        (select coalesce(sum(extract(epoch from upper(r) - lower(r))), 0) from unnest(waiting) r) as waiting_s,
        (select coalesce(sum(extract(epoch from upper(r) - lower(r))), 0) from unnest(unavailable) r) as unavailable_s
      from parts
    `.execute(this.#db);
    return new Map(
      rows.map((row) => {
        const periodS = Math.round(Number(row.period_s));
        const printingS = Math.round(Number(row.printing_s));
        const waitingS = Math.round(Number(row.waiting_s));
        const unavailableS = Math.round(Number(row.unavailable_s));
        return [
          row.printer_id,
          {
            periodS,
            printingS,
            waitingS,
            unavailableS,
            idleS: Math.max(0, periodS - printingS - waitingS - unavailableS),
          },
        ];
      }),
    );
  }

  /**
   * Each printer's bed, by id: the time its measurement takes from its last five, and its deviation
   * at both ends of the period that starts at `since`. A printer with no measurement is missing.
   */
  async bed(since: Date): Promise<Map<string, PrinterBed>> {
    const { rows } = await sql<{
      printer_id: string;
      measure_s: string | number | null;
      first_mm: number | null;
      last_mm: number | null;
    }>`
      with last_five as (
        select printer_id, duration_s,
          row_number() over (partition by printer_id order by started_at desc) as n
        from bed_measurements
        where kind = 'controlled' and outcome = 'done' and duration_s is not null
      ),
      measure as (
        select printer_id, percentile_cont(0.5) within group (order by duration_s) as measure_s
        from last_five where n <= 5 group by printer_id
      ),
      in_period as (
        select printer_id, kind, deviation_mm, started_at,
          bool_or(kind = 'controlled') over (partition by printer_id) as has_controlled
        from bed_measurements
        where outcome = 'done' and deviation_mm is not null and started_at >= ${since}
      ),
      chosen as (
        select printer_id, deviation_mm, started_at
        from in_period
        where kind = case when has_controlled then 'controlled' else 'quick' end
      ),
      drift as (
        select printer_id,
          (array_agg(deviation_mm order by started_at))[1] as first_mm,
          (array_agg(deviation_mm order by started_at desc))[1] as last_mm,
          count(*) as n
        from chosen group by printer_id
      ),
      printers as (
        select printer_id from measure union select printer_id from drift
      )
      select p.printer_id, measure.measure_s,
        case when drift.n >= 2 then drift.first_mm end as first_mm,
        case when drift.n >= 2 then drift.last_mm end as last_mm
      from printers p
      left join measure on measure.printer_id = p.printer_id
      left join drift on drift.printer_id = p.printer_id
    `.execute(this.#db);
    return new Map(
      rows.map((row) => [
        row.printer_id,
        {
          measureS: row.measure_s === null ? null : Math.round(Number(row.measure_s)),
          firstMm: row.first_mm,
          lastMm: row.last_mm,
        },
      ]),
    );
  }
}
