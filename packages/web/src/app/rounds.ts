import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from './api.ts';

/** The rounds ahead and the runout advice per printer, as `GET /api/rounds` answers. */
export type RoundForecast =
  paths['/api/rounds']['get']['responses'][200]['content']['application/json'];
export type RunoutAdvice = RoundForecast['advice'][string];

export const ROUNDS_KEY = ['rounds'] as const;

/** The forecast of the rounds; the event stream replaces it when it changes. */
export function roundsQuery(api: Api) {
  return queryOptions({
    queryKey: ROUNDS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/rounds');
      if (data === undefined) throw new ApiError('GET /api/rounds', response.status);
      return data;
    },
  });
}
