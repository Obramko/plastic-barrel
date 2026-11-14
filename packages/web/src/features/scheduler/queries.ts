import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';

type DecisionsAnswer =
  paths['/api/scheduler/decisions']['get']['responses'][200]['content']['application/json'];
/** What the scheduler decided for one printer at its last run, or expects at its next clear. */
export type Decision = DecisionsAnswer['decisions'][number];
export type StartDecision = NonNullable<Decision['start']>;
/** A plate the scheduler weighed for a printer. */
export type Candidate = StartDecision['plate'];
/** A stretch of time in which print blocks keep a printer from starting. */
export type Stretch = NonNullable<StartDecision['stretch']>;

/** Made stale by the event stream's `scheduler` messages. */
export const SCHEDULER_DECISIONS_KEY = ['scheduler', 'decisions'] as const;

export function schedulerDecisionsQuery(api: Api) {
  return queryOptions({
    queryKey: SCHEDULER_DECISIONS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/scheduler/decisions');
      if (data === undefined) throw new ApiError('GET /api/scheduler/decisions', response.status);
      return data;
    },
  });
}
