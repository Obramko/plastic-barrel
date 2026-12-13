import { randomBytes } from 'node:crypto';
import {
  CameraFeedService,
  type Clock,
  effectiveSettings,
  type FarmHooks,
  type FarmRuntime,
  type LightService,
  withCameraLight,
} from '@plastic-barrel/core';
import type { CameraFeedRepository } from '@plastic-barrel/db';
import type { SettingsService } from './settings.ts';

/** How often a viewer's lease on the camera's lights is renewed (camera light spec, section 4). */
const RENEW_EVERY_MS = 15_000;

/** The camera light of a viewer that watches through a feed (cameras in other apps spec, section 4). */
export interface FeedLight {
  /** Holds the camera's lights while a viewer watches; the function gives them back. */
  hold(printerId: string, camera: string): Promise<() => void>;
  /** Takes a picture with the camera lit, as the server's own pictures are. */
  picture<T>(printerId: string, camera: string, action: () => Promise<T>): Promise<T>;
}

/** The camera light of feed viewers, through the light service's leases of the server. */
export function feedLight(lights: LightService): FeedLight {
  return {
    async hold(printerId, camera) {
      const deps = lights.cameraLightDeps();
      const lease = await deps.openSystemLease({ printerId, camera, purpose: 'camera_feed' });
      if (lease === null) return () => {};
      let cancel = () => {};
      const renewLater = () => {
        cancel = deps.schedule.after(RENEW_EVERY_MS, () => {
          deps.renew(lease.leaseId);
          renewLater();
        });
      };
      renewLater();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        cancel();
        deps.release(lease.leaseId);
      };
    },
    async picture(printerId, camera, action) {
      const { result } = await withCameraLight(
        lights.cameraLightDeps(),
        { printerId, camera, purpose: 'camera_feed_snapshot' },
        action,
      );
      return result;
    },
  };
}

/** A new feed key: 32 random bytes as base64url, 43 characters. */
export function newFeedKey(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * The farm's camera feeds, started: kept on the printers, rewritten when the farm's public address
 * changes.
 */
export function startCameraFeeds(deps: {
  store: CameraFeedRepository;
  farm: FarmRuntime;
  hooks: FarmHooks;
  clock: Clock;
  settings: SettingsService;
  onError: (error: unknown) => void;
}): CameraFeedService {
  const publicUrl = async () => {
    const address = effectiveSettings(await deps.settings.farm(), {}).publicUrl.replace(/\/+$/, '');
    return address === '' ? null : address;
  };
  const service = new CameraFeedService({
    store: deps.store,
    farm: deps.farm,
    hooks: deps.hooks,
    clock: deps.clock,
    publicUrl,
    newKey: newFeedKey,
    onError: deps.onError,
  });
  service.start();
  let last: Promise<string | null> = publicUrl();
  deps.settings.onChange((change) => {
    if (change.userId !== null) return;
    const before = last;
    last = publicUrl();
    void Promise.all([before, last])
      .then(async ([was, now]) => {
        if (was !== now && now !== null) await service.publicUrlChanged();
      })
      .catch(deps.onError);
  });
  return service;
}
