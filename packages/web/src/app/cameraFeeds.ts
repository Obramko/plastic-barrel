import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQueryClient } from '@tanstack/react-query';
import { type Api, ApiError, errorMessage, useApi } from './api.ts';

/** Every camera with how other apps may watch it, and old farm entries (`GET /api/camera-feeds`). */
export type CameraFeeds =
  paths['/api/camera-feeds']['get']['responses'][200]['content']['application/json'];
export type CameraFeedRow = CameraFeeds['rows'][number];
export type CameraFeedStatus = CameraFeedRow['status'];
export type LeftoverWebcam = CameraFeeds['leftovers'][number];

export const CAMERA_FEEDS_KEY = ['camera-feeds'] as const;

export function cameraFeedsQuery(api: Api) {
  return queryOptions({
    queryKey: CAMERA_FEEDS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/camera-feeds');
      if (data === undefined) throw new ApiError('GET camera feeds', response.status);
      return data;
    },
  });
}

/** How an action went: done, or the server's reason (null when it gave none). */
export type FeedAction = { ok: true } | { ok: false; error: string | null };

/** Turns cameras on and off for other apps, and removes old farm entries. */
export function useCameraFeedActions() {
  const api = useApi();
  const queryClient = useQueryClient();
  const done = async (ok: boolean, error: unknown): Promise<FeedAction> => {
    await queryClient.invalidateQueries({ queryKey: CAMERA_FEEDS_KEY });
    return ok ? { ok: true } : { ok: false, error: errorMessage(error) };
  };
  return {
    async turnOn(printerId: string, camera: string): Promise<FeedAction> {
      const { response, error } = await api.PUT('/api/camera-feeds/{printerId}/{camera}', {
        params: { path: { printerId, camera } },
      });
      return done(response.ok, error);
    },
    async turnOff(printerId: string, camera: string): Promise<FeedAction> {
      const { response, error } = await api.DELETE('/api/camera-feeds/{printerId}/{camera}', {
        params: { path: { printerId, camera } },
      });
      return done(response.ok, error);
    },
    async turnOnAll(): Promise<FeedAction> {
      const { response, error } = await api.POST('/api/camera-feeds/turn-on-all');
      return done(response.ok, error);
    },
    async removeLeftover(printerId: string, uid: string): Promise<FeedAction> {
      const { response, error } = await api.DELETE('/api/printers/{printerId}/farm-webcams/{uid}', {
        params: { path: { printerId, uid } },
      });
      return done(response.ok, error);
    },
  };
}
