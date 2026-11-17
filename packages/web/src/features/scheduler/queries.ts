import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type Api, ApiError, errorMessage, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';

/** What `GET /api/scheduler/decisions` answers. */
export type DecisionsAnswer =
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

type ModeAnswer =
  paths['/api/scheduler/mode']['get']['responses'][200]['content']['application/json'];
/** The scheduler's mode and who changed it last (scheduler switch spec 10.2). */
export type SchedulerModeState = ModeAnswer;
type ModeChangesAnswer =
  paths['/api/scheduler/mode-changes']['get']['responses'][200]['content']['application/json'];
/** One recorded change of the scheduler's mode. */
export type SchedulerModeChange = ModeChangesAnswer['changes'][number];

/** Replaced by the event stream's `scheduler_mode` messages. */
export const SCHEDULER_MODE_KEY = ['scheduler', 'mode'] as const;

export function schedulerModeQuery(api: Api) {
  return queryOptions({
    queryKey: SCHEDULER_MODE_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/scheduler/mode');
      if (data === undefined) throw new ApiError('GET /api/scheduler/mode', response.status);
      return data;
    },
  });
}

/** The scheduler's mode, read only by a person who may see the printers. */
export function useSchedulerMode() {
  const api = useApi();
  const me = useMe().data;
  const canView = me != null && can(me, 'printers.view');
  return useQuery({ ...schedulerModeQuery(api), enabled: canView });
}

/**
 * Switches the scheduler between Auto and Shadow. The answer is the new state; a refusal keeps the
 * server's reason for the person to read.
 */
export function useSwitchScheduler() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (mode: 'on' | 'shadow') => {
      const { data, error } = await api.PUT('/api/scheduler/mode', { body: { mode } });
      // The server's reason, in the app language when its code is known; empty when it gave none.
      if (data === undefined) throw new Error(errorMessage(error) ?? '');
      return data;
    },
    onSuccess: (state) => {
      queryClient.setQueryData(SCHEDULER_MODE_KEY, state);
      void queryClient.invalidateQueries({ queryKey: SCHEDULER_DECISIONS_KEY });
      void queryClient.invalidateQueries({ queryKey: SCHEDULER_MODE_CHANGES_KEY });
    },
  });
}

export const SCHEDULER_MODE_CHANGES_KEY = ['scheduler', 'mode-changes'] as const;

/** The latest changes of the scheduler's mode, newest first. */
export function useSchedulerModeChanges(limit: number) {
  const api = useApi();
  return useQuery({
    queryKey: [...SCHEDULER_MODE_CHANGES_KEY, limit] as const,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/scheduler/mode-changes', {
        params: { query: { limit } },
      });
      if (data === undefined) {
        throw new ApiError('GET /api/scheduler/mode-changes', response.status);
      }
      return data.changes;
    },
  });
}

/**
 * A start the scheduler holds for a printer until its run opens, whatever later runs decide
 * meanwhile: the printer's decision may already be a likely one for the plate after it.
 */
export type ReservedStart = DecisionsAnswer['reservations'][number];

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
