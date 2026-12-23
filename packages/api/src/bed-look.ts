import { textModelFor } from '@plastic-barrel/adapter-ai';
import {
  BED_CHECK_REQUEST,
  BED_CHECK_SYSTEM,
  type BedLook,
  type BedLookContext,
  type CameraLightDeps,
  type Clock,
  greyThumb,
  readBedCheck,
  type Scheduler,
  sameLight,
  TextModelError,
  tooDark,
  withCameraLight,
} from '@plastic-barrel/core';
import { type AiConnectionRepository, detectImageType } from '@plastic-barrel/db';
import { decode } from 'jpeg-js';
import type { CheckOutcome } from './ai-key-watch.ts';
import type { CameraProxy } from './camera-proxy.ts';
import { CameraUnreachable } from './mjpeg.ts';
import { isUpright, turned } from './upright.ts';

/** How long the camera gets between two pictures, and how many it may take to settle. */
const NEXT_PICTURE_MS = 1_000;
const MOST_PICTURES = 8;
/** The longest the model may think about a picture: the bed is heating meanwhile. */
export const BED_LOOK_LIMIT_MS = 20_000;

export interface BedLookDeps {
  proxy: Pick<CameraProxy, 'snapshot'>;
  light: CameraLightDeps;
  connections: Pick<AiConnectionRepository, 'connectionFor'>;
  /** Records how the key did, as every use of it does. */
  recordCheck(connectionId: string, outcome: CheckOutcome): Promise<unknown>;
  fetchFn: typeof fetch;
  /** The longest a request to the model may take. */
  limitMs: number;
  clock: Clock;
  schedule: Scheduler;
  onError(error: unknown): void;
}

/** Resolves after `ms`, or rejects as soon as `signal` aborts. */
function after(schedule: Scheduler, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stopped = () => {
      cancel();
      reject(signal.reason);
    };
    const cancel = schedule.after(ms, () => {
      signal.removeEventListener('abort', stopped);
      resolve();
    });
    if (signal.aborted) stopped();
    else signal.addEventListener('abort', stopped, { once: true });
  });
}

/**
 * Looks at a printer's bed through its camera and asks the AI picked for it whether the bed is empty
 * (empty bed check spec, "The look"). Answers nothing when no AI is picked or the printer has no
 * camera that gives pictures; throws when the camera or the AI fails. The picture leaves the farm
 * only for the picked connection, and only when it shows something.
 */
export function bedLooker(
  deps: BedLookDeps,
): (context: BedLookContext) => Promise<BedLook | undefined> {
  return async ({ printer, signal }) => {
    const camera = printer.cameras.find(
      ({ enabled, snapshotUrl, name }) =>
        enabled && snapshotUrl !== null && !printer.hiddenCameras.includes(name),
    );
    const url = camera?.snapshotUrl ?? null;
    if (camera === undefined || url === null) return undefined;
    const connection = await deps.connections.connectionFor('bed_check');
    if (connection === null) return undefined;

    /** Pictures until two in a row agree: a light that came on just now blinds a camera for a while. */
    const settled = async () => {
      let last = null as { body: Buffer; thumb: number[] } | null;
      for (let taken = 0; taken < MOST_PICTURES; taken += 1) {
        if (taken > 0) await after(deps.schedule, NEXT_PICTURE_MS, signal);
        signal.throwIfAborted();
        const { body } = await deps.proxy.snapshot(url);
        // The proxy keeps a picture for a second: the same one again tells nothing of the light.
        if (body === last?.body) continue;
        if (detectImageType(body) !== 'image/jpeg') {
          throw new CameraUnreachable('The camera did not answer a JPEG picture');
        }
        const thumb = greyThumb(decode(body, { useTArray: true, formatAsRGBA: true }));
        const same = last !== null && sameLight(last.thumb, thumb);
        last = { body, thumb };
        if (same) break;
      }
      return last;
    };
    const request = { printerId: printer.id, camera: camera.name, purpose: 'bed_check' };
    const { result: shot } = await withCameraLight(deps.light, request, settled);
    if (shot === null || tooDark(shot.thumb)) return { state: 'cannot_tell' };
    const takenAt = deps.clock.now();
    const data = isUpright(camera) ? shot.body : turned(shot.body, camera);
    const picture = { type: 'image/jpeg' as const, data, takenAt };

    const record = (outcome: CheckOutcome) =>
      deps.recordCheck(connection.id, outcome).catch(deps.onError);
    try {
      const answer = await textModelFor(connection.config, deps.fetchFn).complete(
        { system: BED_CHECK_SYSTEM, user: BED_CHECK_REQUEST, images: [picture] },
        { json: false, signal: AbortSignal.any([signal, AbortSignal.timeout(deps.limitMs)]) },
      );
      await record({ ok: true });
      return { state: readBedCheck(answer), picture };
    } catch (error) {
      // A look that was called off says nothing about the key.
      if (error instanceof TextModelError && !signal.aborted) {
        await record({ ok: false, failure: error.failure });
      }
      throw error;
    }
  };
}
