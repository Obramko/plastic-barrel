import type { Clock } from '@plastic-barrel/core';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';

/** A printer's bed measurements (`GET /api/printers/{id}/bed-measurements`), newest first. */
export type BedMeasurements =
  paths['/api/printers/{id}/bed-measurements']['get']['responses'][200]['content']['application/json'];
export type BedMeasurement = BedMeasurements['items'][number];
export type BedKind = BedMeasurement['kind'];

/** The periods the chart offers, in days. */
export const BED_RANGES = { '30': 30, '365': 365 } as const;
export type BedRange = keyof typeof BED_RANGES;

/** The most the server returns in one answer; a chart of a year needs room for every print. */
const BED_LIMIT = 5000;
/** A fallback for a history that changes without a printer update; a new run shows on its own. */
const BED_REFRESH_MS = 60_000;

/** Under `['printers', id]`, so a new stream connection refreshes it with the printer. */
export function bedMeasurementsKey(id: string, range: BedRange, end?: Date) {
  return [
    ...PRINTERS_KEY,
    id,
    'bed-measurements',
    range,
    ...(end === undefined ? [] : [end.toISOString()]),
  ] as const;
}

/**
 * The start of `range` is read when the request goes out, so a long-open page keeps a true window.
 * A printer that no longer runs gives the `end` of the window, where its measurements stop; the
 * window then ends there rather than now.
 */
export function bedMeasurementsQuery(
  api: Api,
  id: string,
  range: BedRange,
  clock: Clock,
  end?: Date,
) {
  return queryOptions({
    queryKey: bedMeasurementsKey(id, range, end),
    queryFn: async () => {
      const endMs = (end ?? clock.now()).getTime();
      const since = new Date(endMs - BED_RANGES[range] * 86_400_000);
      const { data, response } = await api.GET('/api/printers/{id}/bed-measurements', {
        params: {
          path: { id },
          query: {
            since: since.toISOString(),
            limit: BED_LIMIT,
            ...(end === undefined ? {} : { before: new Date(endMs + 1).toISOString() }),
          },
        },
      });
      if (data === undefined) throw new ApiError('GET bed measurements', response.status);
      return data;
    },
    refetchInterval: BED_REFRESH_MS,
  });
}

/** One finished measurement that has a deviation. */
export interface BedPoint {
  id: string;
  kind: BedKind;
  atMs: number;
  deviationMm: number;
  /** The limit that applied to this measurement, which may differ from today's; null if unrecorded. */
  limitMm: number | null;
  over: boolean;
  /** What went wrong after the measurement itself, such as a mesh that was not put back. */
  error: string | null;
}

/** A run that stopped before it had a result. It is listed, never drawn. */
export interface UnfinishedRun {
  id: string;
  kind: BedKind;
  outcome: 'failed' | 'interrupted';
  atMs: number;
  error: string | null;
}

export interface BedHistory {
  /** Oldest first, as a line is drawn. */
  controlled: BedPoint[];
  quick: BedPoint[];
  /** Both series together, newest first, for the table. */
  table: BedPoint[];
  /** Newest first. */
  unfinished: UnfinishedRun[];
}

/** Sorts the server's answer into the two series, the table and the runs that did not finish. */
export function shapeHistory(items: readonly BedMeasurement[]): BedHistory {
  const table: BedPoint[] = [];
  const unfinished: UnfinishedRun[] = [];
  for (const item of items) {
    const atMs = Date.parse(item.startedAt);
    if (item.outcome !== 'done') {
      unfinished.push({
        id: item.id,
        kind: item.kind,
        outcome: item.outcome,
        atMs,
        error: item.error,
      });
    } else if (item.deviationMm !== null) {
      table.push({
        id: item.id,
        kind: item.kind,
        atMs,
        deviationMm: item.deviationMm,
        limitMm: item.limitMm,
        over: item.limitMm !== null && item.deviationMm > item.limitMm,
        error: item.error,
      });
    }
  }
  table.sort((a, b) => b.atMs - a.atMs);
  unfinished.sort((a, b) => b.atMs - a.atMs);
  const oldestFirst = (kind: BedKind) => table.filter((point) => point.kind === kind).reverse();
  return {
    controlled: oldestFirst('controlled'),
    quick: oldestFirst('quick'),
    table,
    unfinished,
  };
}

/** The limit each kind was last measured against; a kind never measured, or without one, is left out. */
export function recordedLimits(history: BedHistory): Partial<Record<BedKind, number>> {
  const limits: Partial<Record<BedKind, number>> = {};
  // The table is newest first, so the first limit found for a kind is its latest.
  for (const point of history.table) {
    if (point.limitMm !== null && limits[point.kind] === undefined)
      limits[point.kind] = point.limitMm;
  }
  return limits;
}

/** Whether there is nothing to draw: no finished measurement in the period. */
export function isEmpty(history: BedHistory): boolean {
  return history.table.length === 0;
}

export interface DeviationScale {
  min: number;
  max: number;
  ticks: number[];
}

const STEPS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5];

/** Rounds away binary noise, so 0.1 + 0.2 reads 0.3. */
function tidy(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * The deviation axis: from 0 to a round number just above the highest value, with at most five
 * steps. Pass the limits as well as the measurements, so a limit line always fits.
 */
export function deviationScale(values: readonly number[]): DeviationScale {
  const high = values.length === 0 ? 0.5 : Math.max(...values) * 1.05;
  const step = STEPS.find((candidate) => Math.ceil(high / candidate) <= 5) ?? 5;
  const max = tidy(Math.max(step, Math.ceil(high / step) * step));
  const ticks: number[] = [];
  for (let tick = 0; tick <= max + 1e-9; tick += step) ticks.push(tidy(tick));
  return { min: 0, max, ticks };
}

/** `count` times evenly spaced from `startMs` to `endMs`, both included. */
export function timeAxis(startMs: number, endMs: number, count: number): number[] {
  if (count < 2) return [startMs];
  return Array.from({ length: count }, (_, i) => startMs + ((endMs - startMs) * i) / (count - 1));
}

/** An SVG path through the points in time order. */
export function pointsPath(
  points: readonly BedPoint[],
  x: (atMs: number) => number,
  y: (mm: number) => number,
): string {
  return points
    .map(
      (point, index) =>
        `${index === 0 ? 'M' : 'L'}${x(point.atMs).toFixed(1)} ${y(point.deviationMm).toFixed(1)}`,
    )
    .join(' ');
}

/** A fallback for a mesh that changes without a printer update; a new run shows on its own. */
const MESH_REFRESH_MS = 60_000;

/** Under `['printers', id]`, so a new stream connection refreshes it with the printer. */
export function latestMeshesQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: [...PRINTERS_KEY, id, 'bed-meshes'] as const,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/bed-measurements/latest', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET latest bed meshes', response.status);
      return data;
    },
    refetchInterval: MESH_REFRESH_MS,
  });
}
