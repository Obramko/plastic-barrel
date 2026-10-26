import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';

/** Recent temperatures of one printer (`GET /api/printers/{id}/temperatures`). */
export type TemperatureHistory =
  paths['/api/printers/{id}/temperatures']['get']['responses'][200]['content']['application/json'];
export type TemperatureSeries = TemperatureHistory['series'][number];

/** How often an open chart asks for new points; the server keeps one every few seconds. */
export const TEMPERATURE_REFRESH_MS = 10_000;

/** Under `['printers', id]`, so a new stream connection refreshes it with the printer. */
export function temperaturesKey(id: string, minutes: number) {
  return [...PRINTERS_KEY, id, 'temperatures', minutes] as const;
}

export function temperaturesQuery(api: Api, id: string, minutes: number) {
  return queryOptions({
    queryKey: temperaturesKey(id, minutes),
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/temperatures', {
        params: { path: { id }, query: { minutes } },
      });
      if (data === undefined) throw new ApiError('GET temperatures', response.status);
      return data;
    },
    refetchInterval: TEMPERATURE_REFRESH_MS,
  });
}

export interface SeriesSummary {
  /** The latest temperature, or null when none is known. */
  now: number | null;
  /** The latest target; 0 means the heater is off. Null for a sensor or when unknown. */
  target: number | null;
  lowest: number | null;
  highest: number | null;
}

function lastKnown(values: ReadonlyArray<number | null>): number | null {
  for (let i = values.length - 1; i >= 0; i--) {
    const value = values[i];
    if (value !== null && value !== undefined) return value;
  }
  return null;
}

/** What a reader needs instead of the line: the latest value, the target and the range. */
export function summarise(series: TemperatureSeries): SeriesSummary {
  const known = series.temperatures.filter((value): value is number => value !== null);
  return {
    now: lastKnown(series.temperatures),
    target: series.targets === null ? null : lastKnown(series.targets),
    lowest: known.length === 0 ? null : Math.min(...known),
    highest: known.length === 0 ? null : Math.max(...known),
  };
}

export interface TemperatureScale {
  min: number;
  max: number;
  ticks: number[];
}

const STEPS = [10, 25, 50, 100];

/**
 * The temperature axis: from 0 (or below, for a sensor in the cold) to a round number above the
 * highest temperature or target, with at most five steps.
 */
export function temperatureScale(series: readonly TemperatureSeries[]): TemperatureScale {
  const values = series.flatMap((one) => [
    ...one.temperatures,
    ...(one.targets ?? []).filter((target) => target !== null && target > 0),
  ]);
  const known = values.filter((value): value is number => value !== null);
  const low = known.length === 0 ? 0 : Math.min(0, ...known);
  const high = known.length === 0 ? 50 : Math.max(...known) + 5;
  const min = Math.floor(low / 10) * 10;
  const step = STEPS.find((candidate) => (high - min) / candidate <= 5) ?? 100;
  const max = Math.max(min + step, Math.ceil(high / step) * step);
  const ticks: number[] = [];
  for (let tick = Math.ceil(min / step) * step; tick <= max; tick += step) ticks.push(tick);
  return { min, max, ticks };
}

/**
 * An SVG path through the values, broken wherever a value is missing. With `skipZero`, zeros break
 * it too: a target of 0 means the heater is off, which a dashed line at 0 would misstate.
 */
export function linePath(
  values: ReadonlyArray<number | null>,
  x: (index: number) => number,
  y: (value: number) => number,
  skipZero = false,
): string {
  const parts: string[] = [];
  let drawing = false;
  values.forEach((value, index) => {
    if (value === null || (skipZero && value === 0)) {
      drawing = false;
      return;
    }
    const point = `${x(index).toFixed(1)} ${y(value).toFixed(1)}`;
    parts.push(drawing ? `L${point}` : `M${point}`);
    drawing = true;
  });
  return parts.join(' ');
}

/** Times between `startMs` and `endMs` on whole multiples of `everyMin` minutes. */
export function timeTicks(startMs: number, endMs: number, everyMin: number): number[] {
  const every = everyMin * 60_000;
  const ticks: number[] = [];
  for (let tick = Math.ceil(startMs / every) * every; tick <= endMs; tick += every) {
    ticks.push(tick);
  }
  return ticks;
}
