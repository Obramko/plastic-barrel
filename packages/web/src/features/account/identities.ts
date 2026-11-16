import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';

export const IDENTITIES_KEY = ['identities'] as const;

/** How the signed-in person signs in: whether they have a password, and the linked Google account. */
export function identitiesQuery(api: Api) {
  return queryOptions({
    queryKey: IDENTITIES_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/me/identities');
      if (data === undefined) throw new ApiError('GET /api/me/identities', response.status);
      return data;
    },
  });
}
