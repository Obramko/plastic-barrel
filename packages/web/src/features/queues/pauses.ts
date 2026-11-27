import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { type Api, ApiError, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';

type PausesAnswer = paths['/api/pauses']['get']['responses'][200]['content']['application/json'];
/** A pause in force (rethink spec 11.7). */
export type Pause = PausesAnswer['pauses'][number];
export type PauseKind = Pause['kind'];

/** Made stale with the queues: every pause tells the queues it touches. */
export const PAUSES_KEY = ['queues', 'pauses'] as const;

export function pausesQuery(api: Api) {
  return queryOptions({
    queryKey: PAUSES_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/pauses');
      if (data === undefined) throw new ApiError('GET /api/pauses', response.status);
      return data.pauses;
    },
    // A pause with an end lifts by itself.
    refetchInterval: 60_000,
  });
}

/** The pause of a queue, a row, a part or a product, or undefined. */
export function usePauses(): (kind: PauseKind, id: string | null | undefined) => Pause | undefined {
  const api = useApi();
  const me = useMe().data;
  const pauses =
    useQuery({ ...pausesQuery(api), enabled: me != null && can(me, 'queues.view') }).data ?? [];
  return (kind, id) =>
    id == null ? undefined : pauses.find((one) => one.kind === kind && one.targetId === id);
}
