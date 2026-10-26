import { queryOptions, useQueryClient } from '@tanstack/react-query';
import { type Api, ApiError, useApi } from '../../app/api.ts';
import { NOTIFICATIONS_KEY } from '../../app/printers.ts';

/** The most notifications one list shows; older ones stay on the server. */
export const LIST_LIMIT = 200;
/** The unread count stops here; the badge then says "99+" anyway. */
const COUNT_LIMIT = 500;

/** Notifications, newest first. Every key starts with `['notifications']`, which events invalidate. */
export function notificationsQuery(api: Api, unreadOnly: boolean) {
  return queryOptions({
    queryKey: [...NOTIFICATIONS_KEY, unreadOnly ? 'unread' : 'all'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/notifications', {
        params: { query: unreadOnly ? { unread: true, limit: LIST_LIMIT } : { limit: LIST_LIMIT } },
      });
      if (data === undefined) throw new ApiError('GET /api/notifications', response.status);
      return data;
    },
  });
}

/** How many notifications nobody has read yet, for the badge in the navigation. */
export function unreadCountQuery(api: Api) {
  return queryOptions({
    queryKey: [...NOTIFICATIONS_KEY, 'unread-count'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/notifications', {
        params: { query: { unread: true, limit: COUNT_LIMIT } },
      });
      if (data === undefined) throw new ApiError('GET /api/notifications', response.status);
      return data.length;
    },
  });
}

/** Marks notifications as read and refreshes every list and the count. False when it failed. */
export function useMarkRead() {
  const api = useApi();
  const queryClient = useQueryClient();
  return async (ids: string[]): Promise<boolean> => {
    if (ids.length === 0) return true;
    try {
      const { response } = await api.POST('/api/notifications/read', { body: { ids } });
      if (!response.ok) return false;
    } catch {
      return false;
    }
    await queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
    return true;
  };
}
