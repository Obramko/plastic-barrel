import type {
  BedMeasurement,
  BedMeasurementKind,
  BedMeasurementOutcome,
  BedMeasurementTrigger,
} from '@plastic-barrel/core';
import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

/** A measurement as the lists show it: everything but the probed points and their area. */
export type BedMeasurementSummary = Omit<BedMeasurement, 'matrix' | 'min' | 'max'>;

export interface BedMeasurementListOptions {
  /** Only measurements that started at or after this time. */
  since: Date;
  /** Only measurements that started before this time. */
  before?: Date | undefined;
  kind?: BedMeasurementKind | undefined;
  limit: number;
}

/** The newest measurement of each sort of one printer; null where there is none. */
export interface LatestBedMeasurements {
  quick: BedMeasurement | null;
  controlled: BedMeasurement | null;
  /** The newest measurement of each kind that finished with outcome `done`. */
  done: { quick: BedMeasurement | null; controlled: BedMeasurement | null };
}

/** The newest mesh of each kind of one printer: a finished measurement with its points; null where none. */
export interface LatestBedMeshes {
  quick: BedMeasurement | null;
  controlled: BedMeasurement | null;
}

type Row = {
  id: string;
  printer_id: string;
  kind: string;
  outcome: string;
  trigger: string | null;
  started_at: Date;
  duration_s: number | null;
  bed_temperature_c: number | null;
  nozzle_temperature_c: number | null;
  deviation_mm: number | null;
  limit_mm: number | null;
  error: string | null;
};

type FullRow = Row & { points: unknown; area_min: unknown; area_max: unknown };

function toSummary(row: Row): BedMeasurementSummary {
  return {
    id: row.id,
    printerId: row.printer_id,
    kind: row.kind as BedMeasurementKind,
    outcome: row.outcome as BedMeasurementOutcome,
    trigger: row.trigger as BedMeasurementTrigger | null,
    startedAt: row.started_at,
    durationS: row.duration_s,
    bedTemperatureC: row.bed_temperature_c,
    nozzleTemperatureC: row.nozzle_temperature_c,
    deviationMm: row.deviation_mm,
    limitMm: row.limit_mm,
    error: row.error,
  };
}

function toMeasurement(row: FullRow): BedMeasurement {
  return {
    ...toSummary(row),
    matrix: row.points as number[][] | null,
    min: row.area_min as [number, number] | null,
    max: row.area_max as [number, number] | null,
  };
}

/** The bed measurements of every printer. Rows go when their printer is deleted. */
export class BedMeasurementRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async add(measurement: Omit<BedMeasurement, 'id'>): Promise<string> {
    const row = await this.#db
      .insertInto('bed_measurements')
      .values({
        printer_id: measurement.printerId,
        kind: measurement.kind,
        outcome: measurement.outcome,
        trigger: measurement.trigger,
        started_at: measurement.startedAt,
        duration_s: measurement.durationS,
        bed_temperature_c: measurement.bedTemperatureC,
        nozzle_temperature_c: measurement.nozzleTemperatureC,
        points: measurement.matrix === null ? null : JSON.stringify(measurement.matrix),
        area_min: measurement.min === null ? null : JSON.stringify(measurement.min),
        area_max: measurement.max === null ? null : JSON.stringify(measurement.max),
        deviation_mm: measurement.deviationMm,
        limit_mm: measurement.limitMm,
        error: measurement.error,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  /**
   * The newest measurement of each kind, and the newest of each kind that is `done`: a failed or
   * interrupted run never hides the last result.
   */
  async latest(printerId: string): Promise<LatestBedMeasurements> {
    const [quick, controlled, doneQuick, doneControlled] = await Promise.all([
      this.#newest(printerId, { kind: 'quick' }),
      this.#newest(printerId, { kind: 'controlled' }),
      this.#newest(printerId, { kind: 'quick', outcome: 'done' }),
      this.#newest(printerId, { kind: 'controlled', outcome: 'done' }),
    ]);
    return { quick, controlled, done: { quick: doneQuick, controlled: doneControlled } };
  }

  /**
   * The newest finished measurement of each kind that has points: what a picture of the bed needs. A
   * run that failed or was interrupted has no mesh, so it never hides the last one.
   */
  async latestMeshes(printerId: string): Promise<LatestBedMeshes> {
    const [quick, controlled] = await Promise.all([
      this.#newest(printerId, { kind: 'quick', outcome: 'done', withPoints: true }),
      this.#newest(printerId, { kind: 'controlled', outcome: 'done', withPoints: true }),
    ]);
    return { quick, controlled };
  }

  /** One printer's measurements without their points, newest first (ties by id). */
  async list(
    printerId: string,
    options: BedMeasurementListOptions,
  ): Promise<BedMeasurementSummary[]> {
    let query = this.#db
      .selectFrom('bed_measurements')
      .select([
        'id',
        'printer_id',
        'kind',
        'outcome',
        'trigger',
        'started_at',
        'duration_s',
        'bed_temperature_c',
        'nozzle_temperature_c',
        'deviation_mm',
        'limit_mm',
        'error',
      ])
      .where('printer_id', '=', printerId)
      .where('started_at', '>=', options.since)
      .orderBy('started_at', 'desc')
      .orderBy('id', 'desc')
      .limit(options.limit);
    if (options.before !== undefined) query = query.where('started_at', '<', options.before);
    if (options.kind !== undefined) query = query.where('kind', '=', options.kind);
    return (await query.execute()).map(toSummary);
  }

  /** How long the last controlled measurements that finished took, in seconds, newest first. */
  async recentDurationsS(printerId: string, count: number): Promise<number[]> {
    const rows = await this.#db
      .selectFrom('bed_measurements')
      .select('duration_s')
      .where('printer_id', '=', printerId)
      .where('kind', '=', 'controlled')
      .where('outcome', '=', 'done')
      .where('duration_s', 'is not', null)
      .orderBy('started_at', 'desc')
      .orderBy('id', 'desc')
      .limit(count)
      .execute();
    return rows.flatMap((row) => (row.duration_s === null ? [] : [row.duration_s]));
  }

  async #newest(
    printerId: string,
    only: { kind?: BedMeasurementKind; outcome?: BedMeasurementOutcome; withPoints?: boolean },
  ): Promise<BedMeasurement | null> {
    let query = this.#db
      .selectFrom('bed_measurements')
      .selectAll()
      .where('printer_id', '=', printerId);
    if (only.kind !== undefined) query = query.where('kind', '=', only.kind);
    if (only.outcome !== undefined) query = query.where('outcome', '=', only.outcome);
    if (only.withPoints === true) query = query.where('points', 'is not', null);
    const row = await query
      .orderBy('started_at', 'desc')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row === undefined ? null : toMeasurement(row);
  }
}
