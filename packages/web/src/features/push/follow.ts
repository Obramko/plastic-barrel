import { hashKey, type QueryClient } from '@tanstack/react-query';
import type { Api } from '../../app/api.ts';
import { unreadCountQuery, unreadNotificationsQuery } from '../notifications/notifications.ts';
import {
  deviceName,
  madeFor,
  shownNotifications,
  subscribe,
  subscribed,
  subscription,
  unsubscribe,
} from './browser.ts';
import { pushQuery } from './devices.ts';

interface FollowDeps {
  api: Api;
  queryClient: QueryClient;
  /** Goes to a page of the app by its own router. */
  open: (path: string) => void;
}

/**
 * Keeps push on this device right while the app is open (Web Push spec 2, 6 and 7): tells the farm the
 * browser's address, opens the page of a tapped notification and takes what closed or was read off the
 * screen. The answer stops it.
 */
export function followPush({ api, queryClient, open }: FollowDeps): () => void {
  const worker = navigator.serviceWorker;
  const onMessage = (event: MessageEvent) => {
    if (event.data?.type !== 'open' || typeof event.data.path !== 'string') return;
    event.ports[0]?.postMessage('ok');
    open(event.data.path);
  };
  const quietly = (work: Promise<void>) => void work.catch(() => {});
  const onVisible = () => {
    if (document.visibilityState === 'visible') quietly(tidy(api, queryClient));
  };
  worker.addEventListener('message', onMessage);
  document.addEventListener('visibilitychange', onVisible);
  // The count is read again whenever a notification comes, closes or is read.
  const count = hashKey(unreadCountQuery(api).queryKey);
  const stopCount = queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type === 'updated' &&
      event.action.type === 'success' &&
      event.query.queryHash === count
    )
      onVisible();
  });
  quietly(refresh(api, queryClient));
  onVisible();
  return () => {
    worker.removeEventListener('message', onMessage);
    document.removeEventListener('visibilitychange', onVisible);
    stopCount();
  };
}

/** Tells the farm what this browser's subscription is now, and drops one the farm does not know. */
export async function refresh(api: Api, queryClient: QueryClient): Promise<void> {
  const held = await subscription();
  if (held === null) return;
  const { publicKey } = await queryClient.fetchQuery(pushQuery(api));
  const now = madeFor(held, publicKey) ? held : await subscribe(publicKey);
  const { response } = await api.PUT('/api/push/devices/current', {
    body: { ...subscribed(now), name: deviceName(), knownAs: held.endpoint },
  });
  if (response.status === 404) await unsubscribe();
  await queryClient.invalidateQueries({ queryKey: pushQuery(api).queryKey });
}

/** The person looks at the app: only what is unread and still open stays on the screen. */
export async function tidy(api: Api, queryClient: QueryClient): Promise<void> {
  const shown = await shownNotifications();
  if (shown.length === 0) return;
  // Read after the screen, so a notification that comes in between is not taken away.
  const unread = await queryClient.fetchQuery({ ...unreadNotificationsQuery(api), staleTime: 0 });
  const open = new Set(unread.filter((each) => each.closedAt === null).map((each) => each.id));
  for (const each of shown) if (!open.has(each.tag) && each.tag !== 'turned-on') each.close();
}
