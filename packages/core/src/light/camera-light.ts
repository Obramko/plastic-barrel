import type { Scheduler } from './runner.ts';

/** Which camera a picture is for, and why the server takes it. */
export interface CameraLightRequest {
  printerId: string;
  /** The camera's name on its printer, such as `Whisker cam`. */
  camera: string;
  /** What the picture is for, written to the printer's event log, such as `print_end_picture`. */
  purpose: string;
}

/** What `withCameraLight` needs; the light service provides it. */
export interface CameraLightDeps {
  /**
   * Opens a lease for the server itself on the lights of this camera, with the printer's own settings
   * and no person's level. Null when the printer or camera is unknown or nothing lights the camera.
   * `active` is false when the printer's auto light is off.
   */
  openSystemLease(
    request: CameraLightRequest,
  ): Promise<{ leaseId: string; lightIds: string[]; active: boolean } | null>;
  /** Keeps the lease alive; the engine ends a lease after 45 s without one. */
  renew(leaseId: string): void;
  release(leaseId: string): void;
  /** The runner's `waitReady`: waits out the turn-on delay of every light wanted on; lists the ones that failed. */
  waitReady(lightIds: string[], signal?: AbortSignal): Promise<{ failed: string[] }>;
  /** A light's turn-on delay in seconds. */
  onDelayS(lightId: string): number;
  /** Timers, as the runner's `Scheduler`. */
  schedule: Scheduler;
}

/** How often the lease is renewed while the picture is taken (camera light spec, section 4). */
const RENEW_EVERY_MS = 15_000;
/** How long a wait may take beyond the longest turn-on delay; room for a failed "on" and its retry. */
const WAIT_ALLOWANCE_MS = 30_000;

/**
 * Runs `action`, a picture of a camera that nobody asked for, with the camera lit. The server takes a
 * lease on the camera's lights, waits out their turn-on delay, runs the action and gives the lease
 * back, after which the off grace applies. It uses the printer's own light settings, with no person's
 * level (camera light spec, section 4.5).
 *
 * The action runs whatever the light does, because a dark picture beats none (spec 9): when a light
 * fails to come on, or the lease cannot be opened, `lightFailed` is true and the caller marks the
 * picture "the light did not come on". A camera nothing lights, or a printer whose auto light is off,
 * runs the action at once and `lightFailed` stays false.
 *
 * The wait ends at the longest turn-on delay of the lights plus 30 s, and the action then runs with
 * `lightFailed` true. Only the wait ends: a command to a light may stand behind the printer's own
 * G-code for many minutes, and it goes on, so the light comes on late and goes off with the lease.
 *
 * @example
 * const { result, lightFailed } = await withCameraLight(
 *   deps,
 *   { printerId: 'mittens', camera: 'Whisker cam', purpose: 'print_end_picture' },
 *   () => takeSnapshot('Whisker cam'),
 * );
 */
export async function withCameraLight<T>(
  deps: CameraLightDeps,
  request: CameraLightRequest,
  action: () => Promise<T>,
): Promise<{ result: T; lightFailed: boolean }> {
  let lease: Awaited<ReturnType<CameraLightDeps['openSystemLease']>>;
  try {
    lease = await deps.openSystemLease(request);
  } catch {
    return { result: await action(), lightFailed: true };
  }
  if (lease === null) return { result: await action(), lightFailed: false };

  const { leaseId, lightIds, active } = lease;
  if (!active) {
    deps.release(leaseId);
    return { result: await action(), lightFailed: false };
  }

  // Renewal starts with the wait, not the action: a long turn-on delay must not let the lease lapse.
  let cancelRenewal: () => void = () => {};
  const renewLater = (): void => {
    cancelRenewal = deps.schedule.after(RENEW_EVERY_MS, () => {
      deps.renew(leaseId);
      renewLater();
    });
  };
  renewLater();
  try {
    const limit = new AbortController();
    const longestDelayS = Math.max(0, ...lightIds.map((lightId) => deps.onDelayS(lightId)));
    const cancelLimit = deps.schedule.after(longestDelayS * 1000 + WAIT_ALLOWANCE_MS, () =>
      limit.abort(),
    );
    let lightFailed = true;
    try {
      const { failed } = await deps.waitReady(lightIds, limit.signal);
      lightFailed = failed.length > 0;
    } catch {
      // A dark picture beats none (spec 9).
    }
    cancelLimit();
    return { result: await action(), lightFailed };
  } finally {
    cancelRenewal();
    deps.release(leaseId);
  }
}
