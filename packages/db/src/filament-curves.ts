import type { CurvePoint, RunoutCheck } from '@plastic-barrel/core';
import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';

/** How many of a version's latest complete runs its consumption looks at (as its print time does). */
const RUNS_FOR_CURVE = 5;
/** How many checked runouts the width of the period is chosen from, newest first. */
const CHECKS_KEPT = 200;

/** The spool runout a run predicted, and the runout that checked it (main design 4.5.14). */
export interface StoredRunoutCheck {
  spoolId: string;
  filamentId: string | null;
  material: string;
  /** The tool whose spool it is, from 0; null for a plate of one filament. */
  tool: number | null;
  fromMm: number;
  leftMm: number;
  /** The whole spool's length (what it had when new, as far as Spoolman knows); absent on older checks. */
  fullMm?: number | null;
  /** The tool's extrusion when a runout paused the print with that spool; null while none did. */
  runoutMm: number | null;
}

type StoredPoint = [number, number, number | null];

function pointsOf(raw: unknown): CurvePoint[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (!Array.isArray(entry)) return [];
    const [s, mm, tool] = entry as unknown[];
    if (typeof s !== 'number' || typeof mm !== 'number') return [];
    return [{ s, mm, tool: typeof tool === 'number' ? tool : null }];
  });
}

function checkOf(raw: unknown): StoredRunoutCheck | null {
  if (raw === null || typeof raw !== 'object') return null;
  return raw as StoredRunoutCheck;
}

/**
 * The record of each run's filament use over its print, and the spool runout it predicted
 * (`print_runs.filament_curve` and `runout_check`).
 */
export class FilamentCurveRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** A run's points, oldest first; empty without any. */
  async curve(runId: string): Promise<CurvePoint[]> {
    const row = await this.#db
      .selectFrom('print_runs')
      .select('filament_curve')
      .where('id', '=', runId)
      .executeTakeFirst();
    return pointsOf(row?.filament_curve);
  }

  /** Adds a point at the end of a run's record. */
  async addPoint(runId: string, point: CurvePoint): Promise<void> {
    const stored: StoredPoint = [point.s, point.mm, point.tool];
    await this.#db
      .updateTable('print_runs')
      .set({
        filament_curve: sql<string>`coalesce(filament_curve, '[]'::jsonb) || jsonb_build_array(${JSON.stringify(stored)}::jsonb)`,
      })
      .where('id', '=', runId)
      .execute();
  }

  /**
   * The records of a version's last five runs that ended complete, skipped no object and have one,
   * newest first.
   */
  async versionCurves(versionId: string): Promise<CurvePoint[][]> {
    const rows = await this.#db
      .selectFrom('print_runs')
      .select('filament_curve')
      .where('version_id', '=', versionId)
      .where('outcome', '=', 'complete')
      // The record of a file that repeats its plate spans several passes.
      .where('loop_id', 'is', null)
      .where('filament_curve', 'is not', null)
      .where(sql<boolean>`coalesce(jsonb_array_length(excluded_objects), 0) = 0`)
      .orderBy('created_at', 'desc')
      .limit(RUNS_FOR_CURVE)
      .execute();
    return rows.map((row) => pointsOf(row.filament_curve));
  }

  /**
   * The records of a one-off file's last five runs that ended complete, skipped no object and have
   * one, newest first (plain printing 5.2).
   */
  async uploadCurves(uploadId: string): Promise<CurvePoint[][]> {
    const rows = await this.#db
      .selectFrom('print_runs')
      .select('filament_curve')
      .where('upload_id', '=', uploadId)
      .where('outcome', '=', 'complete')
      .where('filament_curve', 'is not', null)
      .where(sql<boolean>`coalesce(jsonb_array_length(excluded_objects), 0) = 0`)
      .orderBy('created_at', 'desc')
      .limit(RUNS_FOR_CURVE)
      .execute();
    return rows.map((row) => pointsOf(row.filament_curve));
  }

  async check(runId: string): Promise<StoredRunoutCheck | null> {
    const row = await this.#db
      .selectFrom('print_runs')
      .select('runout_check')
      .where('id', '=', runId)
      .executeTakeFirst();
    return checkOf(row?.runout_check ?? null);
  }

  async setCheck(runId: string, check: StoredRunoutCheck): Promise<void> {
    await this.#db
      .updateTable('print_runs')
      .set({ runout_check: JSON.stringify(check) })
      .where('id', '=', runId)
      .execute();
  }

  /** The predictions a runout checked, newest first. */
  async runoutChecks(): Promise<RunoutCheck[]> {
    const rows = await this.#db
      .selectFrom('print_runs')
      .select('runout_check')
      .where(sql<boolean>`runout_check->'runoutMm' is not null`)
      .where(sql<boolean>`jsonb_typeof(runout_check->'runoutMm') = 'number'`)
      .orderBy('created_at', 'desc')
      .limit(CHECKS_KEPT)
      .execute();
    return rows.flatMap((row) => {
      const check = checkOf(row.runout_check);
      if (check === null || check.runoutMm === null) return [];
      const { filamentId, material, fromMm, leftMm, fullMm, runoutMm } = check;
      return [{ filamentId, material, fromMm, leftMm, fullMm: fullMm ?? null, runoutMm }];
    });
  }
}
