import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { type Api, ApiError, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';

type DecisionsAnswer =
  paths['/api/scheduler/decisions']['get']['responses'][200]['content']['application/json'];
/** What the scheduler decided for one printer at its last run, or expects at its next clear. */
export type Decision = DecisionsAnswer['decisions'][number];
export type StartDecision = NonNullable<Decision['start']>;
/** A plate the scheduler weighed for a printer. */
export type Candidate = StartDecision['plate'];
/** A stretch of time in which print blocks keep a printer from starting. */
export type Stretch = NonNullable<StartDecision['stretch']>;
/** Why a printer gets no plate. */
export type Wait = NonNullable<Decision['wait']>;

type DecisionLogAnswer =
  paths['/api/scheduler/decision-log']['get']['responses'][200]['content']['application/json'];
/** A printer's decision as the decision log keeps it, from the moment it last changed. */
export type LoggedDecision = DecisionLogAnswer['entries'][number];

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

/** The scheduler's decisions, read only by a person who may see the printers. */
export function useSchedulerDecisions() {
  const api = useApi();
  const me = useMe().data;
  const canView = me != null && can(me, 'printers.view');
  return useQuery({ ...schedulerDecisionsQuery(api), enabled: canView });
}

/** A printer's decision; undefined while the scheduler is off or has none for it. */
export function decisionOf(
  answer: DecisionsAnswer | undefined,
  printerId: string,
): Decision | undefined {
  if (answer === undefined || answer.mode === 'off') return undefined;
  return (answer.decisions ?? []).find((decision) => decision.printerId === printerId);
}

/**
 * The newest entry of a printer's decision log. Its key starts like the decisions' key, so what
 * refreshes the decisions refreshes it too.
 */
export function lastLoggedDecisionQuery(api: Api, printerId: string) {
  return queryOptions({
    queryKey: [...SCHEDULER_DECISIONS_KEY, 'log', printerId] as const,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/scheduler/decision-log', {
        params: { query: { printerId, limit: 1 } },
      });
      if (data === undefined) {
        throw new ApiError('GET /api/scheduler/decision-log', response.status);
      }
      return data.entries[0] ?? null;
    },
  });
}

type ShadowComparisonAnswer =
  paths['/api/printers/{id}/shadow-comparison']['get']['responses'][200]['content']['application/json'];
/** A decision the scheduler made in shadow mode next to what people started after it. */
export type ShadowRow = ShadowComparisonAnswer['rows'][number];

/**
 * A printer's shadow comparison. Its key starts like the decisions' key, so what refreshes the
 * decisions refreshes it too.
 */
export function shadowComparisonQuery(api: Api, printerId: string) {
  return queryOptions({
    queryKey: [...SCHEDULER_DECISIONS_KEY, 'shadow-comparison', printerId] as const,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/shadow-comparison', {
        params: { path: { id: printerId } },
      });
      if (data === undefined) {
        throw new ApiError('GET /api/printers/{id}/shadow-comparison', response.status);
      }
      return data.rows;
    },
  });
}
