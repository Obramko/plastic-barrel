import {
  type Camera,
  type CameraRotation,
  jpegSize,
  type LightService,
  withCameraLight,
} from '@plastic-barrel/core';
import { detectImageType } from '@plastic-barrel/db';
import { decode, encode } from 'jpeg-js';
import type { CameraProxy, Picture } from '../camera-proxy.ts';
import { CameraUnreachable } from '../mjpeg.ts';
import type { ReadAs } from '../read-as.ts';
import { type FactsFor, within } from './facts.ts';

/** How long a picture waits for the light of its camera before it is taken dark. */
const LIGHT_MS = 10_000;
const TURNED_QUALITY = 85;

/** A printer the person may see, with the camera the app shows first; null without one. */
export interface CameraPrinter {
  id: string;
  name: string;
  camera: Camera | null;
}

/** One picture of a camera, upright. */
export interface CameraShot {
  /** As a `data:` address, so that it is the same picture for as long as the answer is there. */
  image: string;
  width: number | null;
  height: number | null;
}

/** Takes one picture of a printer's camera now; throws `CameraUnreachable` when there is none. */
export type TakeShot = (printerId: string, camera: Camera) => Promise<CameraShot>;

/** The printers whose cameras the person may look at, of the location the chat follows. */
export async function cameraPrinters(
  readAs: ReadAs,
  { person, locationId, signal }: FactsFor,
): Promise<CameraPrinter[]> {
  const { status, body } = await within(signal, readAs(person, '/api/printers'));
  if (status !== 200) return [];
  const printers = body as {
    id: string;
    name: string;
    location: { id: string };
    cameras: Camera[];
    hiddenCameras: string[];
  }[];
  return printers
    .filter(({ location }) => locationId === null || location.id === locationId)
    .map(({ id, name, cameras, hiddenCameras }) => ({
      id,
      name,
      camera:
        cameras.find(
          (camera) =>
            camera.enabled && camera.snapshotUrl !== null && !hiddenCameras.includes(camera.name),
        ) ?? null,
    }));
}

/** Takes a picture with the light of its camera on, where the printer's settings light it. */
export interface AnswerLight {
  picture<T>(printerId: string, camera: string, action: () => Promise<T>): Promise<T>;
}

export function answerLight(lights: LightService): AnswerLight {
  return {
    async picture(printerId, camera, action) {
      const request = { printerId, camera, purpose: 'answer_picture' };
      return (await withCameraLight(lights.cameraLightDeps(), request, action)).result;
    },
  };
}

type Turn = Pick<Camera, 'rotation' | 'flipHorizontal' | 'flipVertical'>;

/** Where a pixel of the flipped picture goes in the turned one, which is `width` by `height`. */
const TURNS: Record<
  CameraRotation,
  (x: number, y: number, width: number, height: number) => [number, number]
> = {
  0: (x, y) => [x, y],
  90: (x, y, width) => [width - 1 - y, x],
  180: (x, y, width, height) => [width - 1 - x, height - 1 - y],
  270: (x, y, _, height) => [y, height - 1 - x],
};

/**
 * A JPEG flipped and then turned, as the app shows the camera. The pixels are turned, since a chat may
 * not heed a note about it in the file.
 */
function turned(jpeg: Buffer, { rotation, flipHorizontal, flipVertical }: Turn): Buffer {
  const from = decode(jpeg, { useTArray: true, formatAsRGBA: true });
  const sideways = rotation === 90 || rotation === 270;
  const width = sideways ? from.height : from.width;
  const height = sideways ? from.width : from.height;
  const pixels = new Uint32Array(from.data.buffer, from.data.byteOffset, from.width * from.height);
  const made = new Uint32Array(pixels.length);
  const place = TURNS[rotation];
  for (let y = 0; y < from.height; y += 1) {
    for (let x = 0; x < from.width; x += 1) {
      const [toX, toY] = place(
        flipHorizontal ? from.width - 1 - x : x,
        flipVertical ? from.height - 1 - y : y,
        width,
        height,
      );
      made[toY * width + toX] = pixels[y * from.width + x] as number;
    }
  }
  return encode({ width, height, data: Buffer.from(made.buffer) }, TURNED_QUALITY).data;
}

function shotFrom({ body }: Picture, camera: Turn): CameraShot {
  const type = detectImageType(body);
  if (type === null) throw new CameraUnreachable('The camera did not answer a picture');
  let bytes = body;
  const upright = camera.rotation === 0 && !camera.flipHorizontal && !camera.flipVertical;
  if (type === 'image/jpeg' && !upright) {
    try {
      bytes = turned(body, camera);
    } catch {
      // A picture the wrong way up beats none.
    }
  }
  const size = jpegSize(bytes);
  return {
    image: `data:${type};base64,${bytes.toString('base64')}`,
    width: size?.width ?? null,
    height: size?.height ?? null,
  };
}

/**
 * Pictures of the farm's cameras for the answers to questions. The light of the camera comes on first
 * where the farm has cameras lit, as for every picture the server takes; a light that waits, such as
 * behind the G-code of a print, leaves the picture dark.
 */
export function cameraShots(deps: {
  proxy: Pick<CameraProxy, 'snapshot'>;
  light: AnswerLight;
  lightMs?: number;
}): TakeShot {
  return async (printerId, camera) => {
    const { name, snapshotUrl } = camera;
    if (snapshotUrl === null) throw new CameraUnreachable('The camera gives no pictures');
    const take = () => deps.proxy.snapshot(snapshotUrl);
    const picture = await within(
      AbortSignal.timeout(deps.lightMs ?? LIGHT_MS),
      deps.light.picture(printerId, name, take),
    ).catch((error: unknown) => {
      if (error instanceof CameraUnreachable) throw error;
      return take();
    });
    return shotFrom(picture, camera);
  };
}
