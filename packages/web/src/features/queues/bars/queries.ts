import type { paths } from '@plastic-barrel/sdk';
import { keepPreviousData, queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../../app/api.ts';
import { QUEUES_KEY } from '../queries.ts';

/** What the time bars of a location draw (scheduler rethink spec 14.2). */
export type TimeBarsData =
  paths['/api/locations/{id}/time-bars']['get']['responses'][200]['content']['application/json'];
export type PlannedStart = TimeBarsData['starts'][number];
export type BarRun = TimeBarsData['runs'][number];

/**
 * The time bars of a location; they play the forecast again every minute, as time moves plates.
 * With `toleranceMin` the visits are played with that tolerance instead of the farm's, a preview;
 * the bars before it stay on screen while it plays.
 */
export function timeBarsQuery(api: Api, locationId: string, toleranceMin: number | null = null) {
  return queryOptions({
    queryKey: [...QUEUES_KEY, 'bars', locationId, toleranceMin],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/locations/{id}/time-bars', {
        params: {
          path: { id: locationId },
          ...(toleranceMin === null ? {} : { query: { toleranceMin } }),
        },
      });
      if (data === undefined)
        throw new ApiError('GET /api/locations/{id}/time-bars', response.status);
      return data;
    },
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  });
}
