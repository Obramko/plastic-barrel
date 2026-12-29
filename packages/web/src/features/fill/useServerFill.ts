import { type QueryKey, queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type Api, ApiError, errorMessage, useApi } from '../../app/api.ts';
import {
  askedOf,
  askKey,
  type FillAnswer,
  type FillAsk,
  type FillJob,
  isWorking,
  type JobSearch,
  searchesOf,
} from './job.ts';

/** How long the page waits for another change before it sends one. */
const SETTLE_MS = 1000;
const POLL_MS = 1000;

const keyFor = (plateId: string): QueryKey => ['fill-job', plateId];

/** The person's search on the server for a plate, and where the farm lets them compute. */
export const fillQuery = (api: Api, plateId: string) =>
  queryOptions({
    queryKey: keyFor(plateId),
    // A page opened later begins with the job as it is then.
    gcTime: 0,
    queryFn: async (): Promise<FillAnswer> => {
      const { data, response } = await api.GET('/api/fills', { params: { query: { plateId } } });
      if (data === undefined) throw new ApiError('GET /api/fills', response.status);
      return data;
    },
    refetchInterval: ({ state }) =>
      state.data?.job != null && isWorking(state.data.job) ? POLL_MS : false,
  });

export interface ServerFill {
  /** Null until the server has taken the page's request. */
  job: FillJob | null;
  /** The job's searches by the page's keys, also when the browser has taken over. */
  searches: ReadonlyMap<string, JobSearch>;
  /** Why the server did not take the last request; null when it did. */
  refused: string | null;
  /** Another window of this person has changed the job. */
  elsewhere: boolean;
  /** Sends a refused request again. */
  retry: () => void;
  /** Sends a change that still waits to be sent; null when the server does not take it. */
  settled: () => Promise<FillJob | null>;
  enough: (project: number) => void;
  /** Looks for more in one project, or goes on with the whole job. */
  more: (project?: number) => void;
}

/** What the browser found before the server took over. */
interface Brought {
  found: NonNullable<FillAsk['found']>;
  /** The server has it. */
  onTaken: () => void;
}

/**
 * Keeps the person's job on the server the one the page asks for, while `on`. A job the page was
 * opened with, `begun`, is only shown until a person changes something.
 */
export function useServerFill(
  plateId: string,
  ask: FillAsk,
  on: boolean,
  begun: FillJob | null,
  { found, onTaken }: Brought,
): ServerFill {
  const api = useApi();
  const queryClient = useQueryClient();
  const query = useQuery({ ...fillQuery(api, plateId), enabled: on });
  const [refused, setRefused] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  /** What the server was asked for last; null when it is not to have a job. */
  const [asked, setAsked] = useState(() => (begun === null ? null : askKey(askedOf(begun))));
  const job = on && asked !== null ? (query.data?.job ?? null) : null;
  const text = askKey(ask);
  const latest = useRef(ask);
  latest.current = found.length === 0 ? ask : { ...ask, found };
  const empty = ask.printers.length * ask.groups.length === 0;

  /** Runs one request; the job it answers takes the place of any that is on its way. */
  async function send(
    request: () => Promise<{ data?: FillJob; error?: unknown; response: Response }>,
  ): Promise<boolean> {
    try {
      const { data, error, response } = await request();
      if (data === undefined) {
        setRefused(errorMessage(error) ?? `${response.status}`);
        return false;
      }
      await queryClient.cancelQueries({ queryKey: keyFor(plateId) });
      queryClient.setQueryData<FillAnswer>(keyFor(plateId), (before) => ({
        computeAt: before?.computeAt ?? 'choose',
        job: data,
      }));
      setRefused(null);
      return true;
    } catch (error) {
      setRefused(String(error));
      return false;
    }
  }

  /** Asks for what the page wants now, and says whether the server took it. */
  async function post(): Promise<boolean> {
    const body = latest.current;
    if (!(await send(() => api.POST('/api/fills', { body })))) return false;
    setAsked(text);
    if (body.found !== undefined) onTaken();
    return true;
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: `text` stands for `ask`, `tries` for "try again"
  useEffect(() => {
    if (!on || text === asked || (asked === null && empty)) return;
    const timer = setTimeout(
      () => void post(),
      // Nobody is still choosing when they move a search that has begun.
      latest.current.found === undefined ? SETTLE_MS : 0,
    );
    return () => clearTimeout(timer);
  }, [on, text, asked, tries]);

  // The browser takes over: the server need not go on, and is asked anew when it is wanted again.
  // A pause and not a stop, which would say that what was found is enough.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the place changes, also for a request that was on its way then
  useEffect(() => {
    if (on || asked === null) return;
    setAsked(null);
    const last = queryClient.getQueryData<FillAnswer>(keyFor(plateId))?.job;
    if (last != null && isWorking(last)) {
      const params = { path: { id: last.id } };
      void send(() => api.POST('/api/fills/{id}/pause', { params }));
    }
  }, [on, asked]);

  const act = (what: 'stop' | 'more', project?: number) => {
    if (job === null) return;
    const init = {
      params: { path: { id: job.id } },
      body: project === undefined ? {} : { project },
    };
    void send(() =>
      what === 'stop'
        ? api.POST('/api/fills/{id}/stop', init)
        : api.POST('/api/fills/{id}/more', init),
    );
  };
  const known = query.data?.job ?? null;
  const searches = useMemo(() => (known === null ? new Map() : searchesOf(known)), [known]);
  return {
    job,
    searches,
    refused: on ? refused : null,
    elsewhere: job !== null && asked === text && refused === null && askKey(askedOf(job)) !== asked,
    retry: () => {
      setRefused(null);
      setTries((count) => count + 1);
    },
    settled: async () => {
      if (text !== asked && !(await post())) return null;
      return queryClient.getQueryData<FillAnswer>(keyFor(plateId))?.job ?? null;
    },
    enough: (project) => act('stop', project),
    more: (project) => act('more', project),
  };
}
