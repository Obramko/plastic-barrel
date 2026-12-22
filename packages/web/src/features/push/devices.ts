import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';

export const PUSH_KEY = ['push'] as const;

/** The farm's public key and the devices I turned push on in. */
export function pushQuery(api: Api) {
  return queryOptions({
    queryKey: PUSH_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/push');
      if (data === undefined) throw new ApiError('GET /api/push', response.status);
      return data;
    },
  });
}
