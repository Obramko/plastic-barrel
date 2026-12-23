import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';
import { QUEUES_KEY } from '../production/queries.ts';

export type TeamWithQueues =
  paths['/api/teams']['get']['responses'][200]['content']['application/json'][number];
/** A team with its people, as a queue carries the ones its conditions name (teams spec). */
export type Team = Omit<TeamWithQueues, 'queues'>;

/** Under the queues' key: a change to a team reaches the queues that name it, and the other way. */
export function teamsQuery(api: Api) {
  return queryOptions({
    queryKey: [...QUEUES_KEY, 'teams'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/teams');
      if (data === undefined) throw new ApiError('GET /api/teams', response.status);
      return data;
    },
  });
}

/** A team's people in the order of `people`, by name; an account that was removed comes last. */
export function byName(
  userIds: readonly string[],
  people: readonly { userId: string }[],
): string[] {
  const known = people.map((one) => one.userId).filter((id) => userIds.includes(id));
  return [...known, ...userIds.filter((id) => !known.includes(id))];
}
