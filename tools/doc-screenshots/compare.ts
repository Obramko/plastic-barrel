import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

/**
 * How far apart two colours may be before pixelmatch counts the pixel as changed, from 0 to 1.
 * Its default: smoothing that shifts a shade slightly stays under it.
 */
export const COLOUR_THRESHOLD = 0.1;

/**
 * How many changed pixels a picture may have and still count as the same. Smoothing moves a few
 * pixels along the edges of text; a changed word on a button changes hundreds.
 */
export const MAX_CHANGED_PIXELS = 30;

/** Whether `newPng` is a different picture from `oldPng`, the file on disk (null when there is none). */
export function differs(oldPng: Uint8Array | null, newPng: Uint8Array): boolean {
  if (oldPng === null) return true;
  if (Buffer.compare(Buffer.from(oldPng), Buffer.from(newPng)) === 0) return false;
  const before = PNG.sync.read(Buffer.from(oldPng));
  const after = PNG.sync.read(Buffer.from(newPng));
  if (before.width !== after.width || before.height !== after.height) return true;
  const changed = pixelmatch(before.data, after.data, null, after.width, after.height, {
    threshold: COLOUR_THRESHOLD,
  });
  return changed > MAX_CHANGED_PIXELS;
}

/** The picture again with the strongest lossless compression pngjs has, to keep the history small. */
export function compressed(png: Uint8Array): Uint8Array {
  return PNG.sync.write(PNG.sync.read(Buffer.from(png)), { deflateLevel: 9 });
}
