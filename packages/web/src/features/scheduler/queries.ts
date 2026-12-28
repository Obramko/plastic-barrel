import { useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type Api, ApiError, errorMessage, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';

/** What `GET /api/scheduler/decisions` answers. */
export type DecisionsAnswer =
  paths['/api/scheduler/decisions']['get']['responses'][200]['content']['application/json'];
/** What the scheduler decided for one printer at its last run (rethink spec 11.1). */
export type Decision = DecisionsAnswer['decisions'][number];
/** The plate it starts, with its queue, row and why. */
export type StartDecision = NonNullable<Decision['start']>;
/** A queue the printer passed over, and why. */
export type PassedOver = Decision['passedOver'][number];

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
 * Switches the scheduler to a mode, `off` alone until a scheduler returns. The answer is the new
 * state; a refusal keeps the server's reason for the person to read.
 */
export function useSwitchScheduler() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (mode: SchedulerModeState['mode']) => {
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

/** A printer's decision; undefined while the scheduler is off or has none for it. */
export function decisionOf(
  answer: DecisionsAnswer | undefined,
  printerId: string,
): Decision | undefined {
  if (answer === undefined || answer.mode === 'off') return undefined;
  return (answer.decisions ?? []).find((decision) => decision.printerId === printerId);
}

/**
 * What a printer takes next (`GET /api/scheduler/next`): for one that prints, from the forecast,
 * with when it is cleared.
 */
export type NextDecision =
  paths['/api/scheduler/next']['get']['responses'][200]['content']['application/json']['decisions'][number];

export const SCHEDULER_NEXT_KEY = ['scheduler', 'next'] as const;

/** How often the tiles' "Next" is read again: time alone moves plates in and out of conditions. */
const NEXT_REFRESH_MS = 60_000;

/**
 * What the scheduler would start next on each printer in auto (`GET /api/scheduler/next`), read
 * only while the simple player runs; the tiles show it as "Next" (owner, 24 November).
 */
export function useSchedulerNext() {
  const api = useApi();
  const me = useMe().data;
  const mode = useSchedulerMode().data?.mode;
  const canView = me != null && can(me, 'printers.view');
  return useQuery({
    queryKey: SCHEDULER_NEXT_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/scheduler/next');
      if (data === undefined) throw new ApiError('GET /api/scheduler/next', response.status);
      return data.decisions;
    },
    enabled: canView && mode === 'on',
    refetchInterval: NEXT_REFRESH_MS,
  });
}

/** A plate no printer starts until a person settles its filament (`GET /api/scheduler/waiting-plates`). */
export type WaitingPlate =
  paths['/api/scheduler/waiting-plates']['get']['responses'][200]['content']['application/json']['plates'][number];

export const WAITING_PLATES_KEY = ['scheduler', 'waiting-plates'] as const;

/**
 * The plates that wait for a person to settle their filament while the printers print the rest
 * (rethink spec 6.5b), the most urgent first; read only while auto starts are on.
 */
export function useWaitingPlates(enabled: boolean) {
  const api = useApi();
  const me = useMe().data;
  const mode = useSchedulerMode().data?.mode;
  const canView = me != null && can(me, 'printers.view');
  return useQuery({
    queryKey: WAITING_PLATES_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/scheduler/waiting-plates');
      if (data === undefined)
        throw new ApiError('GET /api/scheduler/waiting-plates', response.status);
      return data.plates;
    },
    enabled: enabled && canView && mode === 'on',
    // Links and new rows change it with no message while every printer prints.
    refetchInterval: NEXT_REFRESH_MS,
    refetchOnMount: 'always',
  });
}

/**
 * The empty heads that keep each printer in auto from starting anything (untracked filament per
 * head design 10.3), for the "Needs you" list.
 */
export function useLackingHeads(): ReadonlyMap<string, readonly number[]> {
  const decisions = useSchedulerNext().data ?? [];
  return new Map(
    decisions.flatMap(({ printerId, nothing }) =>
      nothing?.emptyTools === undefined ? [] : [[printerId, nothing.emptyTools] as const],
    ),
  );
}

export type DecisionLogEntry =
  paths['/api/scheduler/decision-log']['get']['responses'][200]['content']['application/json']['entries'][number];

/** The newest entries of one printer's decision log (rethink spec 12.2). */
export function usePrinterDecisionLog(printerId: string, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: [...SCHEDULER_DECISIONS_KEY, 'log', printerId] as const,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/scheduler/decision-log', {
        params: { query: { printerId, limit: 20 } },
      });
      if (data === undefined)
        throw new ApiError('GET /api/scheduler/decision-log', response.status);
      return data.entries;
    },
    enabled,
  });
}

type SchedulersAnswer =
  paths['/api/schedulers']['get']['responses'][200]['content']['application/json'];
/** A scheduler a queue can name: the simple player or an outside one (rethink spec 11.6b). */
export type SchedulerEntry = SchedulersAnswer['schedulers'][number];

export const SCHEDULERS_KEY = ['scheduler', 'schedulers'] as const;

export function schedulersQuery(api: Api) {
  return queryOptions({
    queryKey: SCHEDULERS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/schedulers');
      if (data === undefined) throw new ApiError('GET /api/schedulers', response.status);
      return data.schedulers;
    },
    // Whether an outside scheduler keeps printers waiting changes without a stream message.
    refetchInterval: 30_000,
  });
}

/** The schedulers, read by a person who may see the queues. */
export function useSchedulers() {
  const api = useApi();
  const me = useMe().data;
  const canView = me != null && can(me, 'queues.view');
  return useQuery({ ...schedulersQuery(api), enabled: canView });
}

/** A scheduler's name by its id: the player's in the reader's language, an outside one's as it registered. */
export function useSchedulerName(): (schedulerId: string) => string {
  const { t } = useLingui();
  const schedulers = useSchedulers().data ?? [];
  return (schedulerId) =>
    schedulerId === 'player'
      ? t`Simple player`
      : (schedulers.find((one) => one.id === schedulerId)?.name ?? schedulerId);
}

/** Names the scheduler that picks a queue's plates; resolves to a message when refused. */
export function useSetQueueScheduler() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t } = useLingui();
  return useMutation({
    mutationFn: async ({ queueId, schedulerId }: { queueId: string; schedulerId: string }) => {
      const { error } = await api.PUT('/api/queues/{id}/scheduler', {
        params: { path: { id: queueId } },
        body: { schedulerId },
      });
      if (error !== undefined)
        throw new Error(errorMessage(error) ?? t`The scheduler was not changed.`);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['queues'] }),
  });
}
