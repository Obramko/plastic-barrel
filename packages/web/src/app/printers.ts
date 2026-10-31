import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from './api.ts';

/** Whether a query failed because the server refused the user, such as a missing permission. */
export function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

export const PRINTERS_KEY = ['printers'] as const;
/** The archived printers; invalidate it after a printer enters or leaves the archive. */
export const ARCHIVE_PRINTERS_KEY = ['archive', 'printers'] as const;
export const NOTIFICATIONS_KEY = ['notifications'] as const;
export const VISIT_KEY = ['visit'] as const;
export const PLACES_KEY = ['places'] as const;

export function printersQuery(api: Api) {
  return queryOptions({
    queryKey: PRINTERS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers');
      if (data === undefined) throw new ApiError('GET /api/printers', response.status);
      return data;
    },
  });
}

export function placesQuery(api: Api) {
  return queryOptions({
    queryKey: PLACES_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/places');
      if (data === undefined) throw new ApiError('GET /api/places', response.status);
      return data;
    },
  });
}

export function visitQuery(api: Api) {
  return queryOptions({
    queryKey: VISIT_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/visit');
      if (data === undefined) throw new ApiError('GET /api/visit', response.status);
      return data;
    },
  });
}

/** Under `['printers']`, so a new stream connection refreshes it along with the list. */
export function connectionKey(id: string) {
  return [...PRINTERS_KEY, id, 'connection'] as const;
}

/** The lights of one printer; under `['printers']` too, so a new stream connection refreshes them. */
export function lightsKey(id: string) {
  return [...PRINTERS_KEY, id, 'lights'] as const;
}

/** Where the core reaches a printer; only for `printers.manage`. */
export function connectionQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: connectionKey(id),
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/connection', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET connection', response.status);
      return data;
    },
  });
}
