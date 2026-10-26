import { queryOptions, useQueryClient } from '@tanstack/react-query';
import { type Api, ApiError, type Notification, useApi } from '../../app/api.ts';
import { NOTIFICATIONS_KEY } from '../../app/printers.ts';

/** How much history the page shows under "Earlier"; older read ones stay on the server. */
export const HISTORY_LIMIT = 200;
/** The largest page the server gives, and the most ids one "mark read" request takes. */
const PAGE = 500;

async function page(
  api: Api,
  query: { unread?: boolean; limit: number; before?: string },
): Promise<Notification[]> {
  const { data, response } = await api.GET('/api/notifications', { params: { query } });
  if (data === undefined) throw new ApiError('GET /api/notifications', response.status);
  return data;
}

/**
 * Every notification I have not read, newest first, however many and however old: page after page
 * until the server has no more. Every key starts with `['notifications']`, which events invalidate.
 */
export function unreadNotificationsQuery(api: Api) {
  return queryOptions({
    queryKey: [...NOTIFICATIONS_KEY, 'unread'],
    queryFn: async () => {
      const all: Notification[] = [];
      for (;;) {
        const before = all.at(-1)?.id;
        const next = await page(api, {
          unread: true,
          limit: PAGE,
          ...(before === undefined ? {} : { before }),
        });
        all.push(...next);
        if (next.length < PAGE) return all;
      }
    },
  });
}

/** The latest notifications, read or not, newest first: the history. */
export function recentNotificationsQuery(api: Api) {
  return queryOptions({
    queryKey: [...NOTIFICATIONS_KEY, 'recent'],
    queryFn: () => page(api, { limit: HISTORY_LIMIT }),
  });
}

/** How many notifications I have not read, for the badge in the navigation. */
export function unreadCountQuery(api: Api) {
  return queryOptions({
    queryKey: [...NOTIFICATIONS_KEY, 'unread-count'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/notifications/unread-count');
      if (data === undefined) {
        throw new ApiError('GET /api/notifications/unread-count', response.status);
      }
      return data.count;
    },
  });
}

/** Marks notifications as read for me and refreshes every list and the count. False when it failed. */
export function useMarkRead() {
  const api = useApi();
  const queryClient = useQueryClient();
  return async (ids: string[]): Promise<boolean> => {
    if (ids.length === 0) return true;
    let marked = 0;
    let ok = true;
    try {
      for (; marked < ids.length; marked += PAGE) {
        const { response } = await api.POST('/api/notifications/read', {
          body: { ids: ids.slice(marked, marked + PAGE) },
        });
        if (!response.ok) {
          ok = false;
          break;
        }
      }
    } catch {
      ok = false;
    }
    // Nothing changed after a failure on the first request; refetching then would only retry it.
    if (marked > 0 || ok) await queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
    return ok;
  };
}
