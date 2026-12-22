import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useApi } from './api.ts';

/**
 * Follows push notifications on this device while the signed-in app is open. The code loads after the
 * page, and only in a browser that can have a service worker.
 */
export function usePush(): void {
  const api = useApi();
  const queryClient = useQueryClient();
  const router = useRouter();
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    let stopped = false;
    let stop: (() => void) | null = null;
    import('../features/push/follow.ts')
      .then(({ followPush }) => {
        if (stopped) return;
        const open = (path: string) => void router.navigate({ href: path });
        stop = followPush({ api, queryClient, open });
      })
      // Without the network it starts with the next visit.
      .catch(() => {});
    return () => {
      stopped = true;
      stop?.();
    };
  }, [api, queryClient, router]);
}
