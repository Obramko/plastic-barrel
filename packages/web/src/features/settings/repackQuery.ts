import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';

export type RepackStatus =
  paths['/api/files/repack']['get']['responses'][200]['content']['application/json'];

/** The state of a repack; `file_repack_changed` on the event stream keeps it up to date. */
export const REPACK_KEY = ['file-repack'] as const;

export function repackQuery(api: Api) {
  return queryOptions({
    queryKey: REPACK_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/files/repack');
      if (data === undefined) throw new ApiError('GET /api/files/repack', response.status);
      return data;
    },
  });
}
