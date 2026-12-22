import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from './api.ts';

/** Which kinds of questions the farm answers, by the names of the AI connections that do. */
export type QuestionUses =
  paths['/api/questions']['get']['responses'][200]['content']['application/json'];

export const QUESTION_USES_KEY = ['questions', 'uses'] as const;

export function questionUsesQuery(api: Api) {
  return queryOptions({
    queryKey: QUESTION_USES_KEY,
    queryFn: async (): Promise<QuestionUses> => {
      const { data, response } = await api.GET('/api/questions');
      if (data === undefined) throw new ApiError('GET /api/questions', response.status);
      return data;
    },
    staleTime: 5 * 60_000,
  });
}
