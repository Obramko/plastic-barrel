import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';

/** A kiosk with its roles, what it shows and its connected screens. */
export type Kiosk =
  paths['/api/kiosks']['get']['responses'][200]['content']['application/json'][number];
export type KioskScreen = Kiosk['screens'][number];
export type KioskShows = NonNullable<Kiosk['shows']>;
export type KioskSettings =
  paths['/api/kiosks/{id}/settings']['get']['responses'][200]['content']['application/json'];
export type KioskFarmValues =
  paths['/api/kiosks/settings']['put']['responses'][200]['content']['application/json'];

export const KIOSKS_KEY = ['kiosks'] as const;

export function kiosksQuery(api: Api) {
  return queryOptions({
    queryKey: KIOSKS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/kiosks');
      if (data === undefined) throw new ApiError('GET /api/kiosks', response.status);
      return data;
    },
  });
}

export function kioskSettingsQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: [...KIOSKS_KEY, id, 'settings'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/kiosks/{id}/settings', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET /api/kiosks/{id}/settings', response.status);
      return data;
    },
  });
}

/** How many kiosks there are, for the line on the Access page (`users.manage`). */
export function kioskCountQuery(api: Api) {
  return queryOptions({
    queryKey: [...KIOSKS_KEY, 'count'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/kiosks/count');
      if (data === undefined) throw new ApiError('GET /api/kiosks/count', response.status);
      return data.count;
    },
  });
}

/** Whether a screen was seen within two minutes (kiosk design, section 13). */
export function isOnline(screen: KioskScreen, now: Date): boolean {
  return (
    screen.lastSeenAt !== null &&
    now.getTime() - new Date(screen.lastSeenAt).getTime() <= 2 * 60_000
  );
}
