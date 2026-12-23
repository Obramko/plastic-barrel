import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';
import { QUEUES_KEY } from '../production/queries.ts';

export { QUEUES_KEY };

type Ok<P extends keyof paths, M extends 'get' | 'post'> = paths[P][M] extends {
  responses: { 200: { content: { 'application/json': infer T } } };
}
  ? T
  : never;

/** A queue of a location or a printer with its rows and rough end (scheduler rethink spec 14.1). */
export type Queue = Ok<'/api/locations/{id}/queues', 'get'>[number];
export type QueueRow = Queue['rows'][number];
export type QueuePreset = NonNullable<Queue['preset']>;
export type PrinterQueues = Ok<'/api/printers/{id}/queues', 'get'>;
export type NextRow = Ok<'/api/printers/{id}/next-row', 'get'>;
export type GroupChoice = { join: number } | { newAt: number };

async function read<T>(
  request: string,
  call: Promise<{ data?: T; response: Response }>,
): Promise<T> {
  const { data, response } = await call;
  if (data === undefined) throw new ApiError(request, response.status);
  return data;
}

export function locationQueuesQuery(api: Api, locationId: string) {
  return queryOptions({
    queryKey: [...QUEUES_KEY, 'location', locationId],
    queryFn: () =>
      read(
        'GET /api/locations/{id}/queues',
        api.GET('/api/locations/{id}/queues', { params: { path: { id: locationId } } }),
      ),
  });
}

/** The rows of a printer's queues whose colour rules its loaded spool does not meet (spec 6.5). */
export function rowColourRefusalsQuery(api: Api, printerId: string) {
  return queryOptions({
    queryKey: [...QUEUES_KEY, 'printer', printerId, 'colour-refusals'],
    queryFn: () =>
      read(
        'GET /api/printers/{id}/row-colour-refusals',
        api.GET('/api/printers/{id}/row-colour-refusals', {
          params: { path: { id: printerId } },
        }),
      ),
  });
}

/**
 * A queue's own settings, with its location's and the farm's values. Read again each time a dialog
 * opens, since a change on the location or the farm moves them too.
 */
export function queueSettingsQuery(api: Api, queueId: string) {
  return queryOptions({
    queryKey: [...QUEUES_KEY, 'settings', queueId],
    staleTime: 0,
    queryFn: () =>
      read(
        'GET /api/settings/queue/{id}',
        api.GET('/api/settings/queue/{id}', { params: { path: { id: queueId } } }),
      ),
  });
}

export function printerQueuesQuery(api: Api, printerId: string) {
  return queryOptions({
    queryKey: [...QUEUES_KEY, 'printer', printerId],
    queryFn: () =>
      read(
        'GET /api/printers/{id}/queues',
        api.GET('/api/printers/{id}/queues', { params: { path: { id: printerId } } }),
      ),
  });
}

/**
 * What the schedulers would start on a printer now; nothing while auto starts are off, unless
 * `asIfOn` asks what would start once they are on (rethink spec 11.6c).
 */
export function nextRowQuery(api: Api, printerId: string, asIfOn = false) {
  return queryOptions({
    queryKey: [...QUEUES_KEY, 'next', printerId, asIfOn],
    queryFn: () =>
      read(
        'GET /api/printers/{id}/next-row',
        api.GET('/api/printers/{id}/next-row', {
          params: { path: { id: printerId }, ...(asIfOn ? { query: { asIfOn: true } } : {}) },
        }),
      ),
  });
}

/** The groups of a queue in order, each with its active rows. Done rows stand apart. */
export function groupsOf(queue: Pick<Queue, 'rows'>): Array<{ group: number; rows: QueueRow[] }> {
  const groups = new Map<number, QueueRow[]>();
  for (const row of queue.rows.filter((candidate) => !candidate.done)) {
    groups.set(row.group, [...(groups.get(row.group) ?? []), row]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([group, rows]) => ({ group, rows: rows.sort((a, b) => a.position - b.position) }));
}
