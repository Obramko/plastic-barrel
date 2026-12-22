import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';

type ConsoleAnswer =
  paths['/api/printers/{id}/console']['get']['responses'][200]['content']['application/json'];
/** One line of the console: a command some program sent, or what the printer said. */
export type ConsoleLine = ConsoleAnswer['lines'][number];
/** The console as this page has it: the lines read so far and what the printer last answered. */
export type ConsoleState = Omit<ConsoleAnswer, 'reset'>;
/** A command the printer describes (`GET …/console/commands`). */
export type ConsoleCommand =
  paths['/api/printers/{id}/console/commands']['get']['responses'][200]['content']['application/json'][number];

/** The most lines a page keeps; Moonraker keeps as many. */
const KEPT_LINES = 1000;

/** Under `['printers']`, so a new stream connection refreshes it along with the list. */
export function consoleKey(id: string) {
  return [...PRINTERS_KEY, id, 'console'] as const;
}

/** The console after an answer: its lines added to those before, or in their place. */
export function withAnswer(
  before: ConsoleState | undefined,
  { reset, ...answer }: ConsoleAnswer,
): ConsoleState {
  const known = reset ? [] : (before?.lines ?? []);
  // The same array when nothing is new, so the page draws nothing again.
  const lines = answer.lines.length === 0 ? known : [...known, ...answer.lines].slice(-KEPT_LINES);
  return { ...answer, lines };
}

/** Asks for the lines after the last one it has, once a second while the page is in view. */
export function consoleQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: consoleKey(id),
    queryFn: async ({ client }) => {
      const before = client.getQueryData<ConsoleState>(consoleKey(id));
      const since = before?.lines.at(-1)?.time;
      const { data, response } = await api.GET('/api/printers/{id}/console', {
        params: { path: { id }, query: since === undefined ? {} : { since } },
      });
      if (data === undefined) throw new ApiError('GET printer console', response.status);
      return withAnswer(before, data);
    },
    refetchInterval: 1000,
  });
}

export function consoleCommandsQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: [...consoleKey(id), 'commands'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/console/commands', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET console commands', response.status);
      return data;
    },
    staleTime: 5 * 60_000,
  });
}
