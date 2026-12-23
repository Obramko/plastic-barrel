import type { Camera, CameraRotation } from '@plastic-barrel/core';
import { decode, encode } from 'jpeg-js';

const TURNED_QUALITY = 85;

/** How a camera hangs. */
export type Turn = Pick<Camera, 'rotation' | 'flipHorizontal' | 'flipVertical'>;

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
export function turned(jpeg: Buffer, { rotation, flipHorizontal, flipVertical }: Turn): Buffer {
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

/** Whether a camera's picture is shown as it comes. */
export function isUpright({ rotation, flipHorizontal, flipVertical }: Turn): boolean {
  return rotation === 0 && !flipHorizontal && !flipVertical;
}
