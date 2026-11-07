import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from './api.ts';

/** The planned visits ahead and the runout advice per printer, as `GET /api/visits/forecast` answers. */
export type VisitForecast =
  paths['/api/visits/forecast']['get']['responses'][200]['content']['application/json'];
export type RunoutAdvice = VisitForecast['advice'][string];

export const VISIT_FORECAST_KEY = ['visits', 'forecast'] as const;

/** The forecast of the planned visits; the event stream replaces it when it changes. */
export function visitForecastQuery(api: Api) {
  return queryOptions({
    queryKey: VISIT_FORECAST_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/visits/forecast');
      if (data === undefined) throw new ApiError('GET /api/visits/forecast', response.status);
      return data;
    },
  });
}
