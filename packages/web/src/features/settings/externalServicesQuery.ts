import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';

export const EXTERNAL_SERVICES_KEY = ['external-services'] as const;

/**
 * The connected services and how each one is doing. Kept apart from the settings tab, so a page
 * that only reads the state does not load the tab and its forms.
 */
export function externalServicesQuery(api: Api) {
  return queryOptions({
    queryKey: EXTERNAL_SERVICES_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/external-services');
      if (data === undefined) throw new ApiError('GET /api/external-services', response.status);
      return data;
    },
  });
}
