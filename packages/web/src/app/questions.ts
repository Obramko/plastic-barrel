import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { type Api, ApiError, useApi } from './api.ts';
import { can, useMe } from './session.ts';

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

/** Whether the person may ask about a printer or a print: the farm answers, and never on a kiosk. */
export function useMayAskAbout(): boolean {
  const me = useMe().data;
  const allowed = me != null && me.kiosk == null && can(me, 'questions.ask');
  const { data } = useQuery({ ...questionUsesQuery(useApi()), enabled: allowed });
  return allowed && data !== undefined && data.farm !== null;
}
