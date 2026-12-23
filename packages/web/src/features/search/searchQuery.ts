import type { paths } from '@plastic-barrel/sdk';
import { keepPreviousData, queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';

export type SearchAnswer =
  paths['/api/search']['get']['responses'][200]['content']['application/json'];
export type SearchKind = SearchAnswer['sections'][number]['kind'];
export type SearchHit = SearchAnswer['sections'][number]['hits'][number];

/**
 * What the farm has by this text. The previous answer stays until the new one is here, so each says
 * which text it is for. A failure is not tried again: the next letter asks anew.
 */
export function searchQuery(api: Api, text: string) {
  return queryOptions({
    queryKey: ['search', text] as const,
    queryFn: async ({ signal }) => {
      const { data, response } = await api.GET('/api/search', {
        params: { query: { q: text } },
        signal,
      });
      if (data === undefined) throw new ApiError('GET /api/search', response.status);
      return { text, answer: data };
    },
    enabled: text !== '',
    placeholderData: keepPreviousData,
    retry: false,
    // Offline it fails at once instead of waiting for the network, so the pages still show.
    networkMode: 'always',
  });
}
