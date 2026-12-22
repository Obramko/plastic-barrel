import type { PrinterView } from '../../app/api.ts';
import { cameraSources } from '../printer/Cameras.tsx';

type Camera = PrinterView['cameras'][number];
type Turn = Pick<Camera, 'rotation' | 'flipHorizontal' | 'flipVertical'>;

/** The longest side of a photo that goes to an AI; providers shrink a larger one themselves. */
const LONG_SIDE = 1568;
const QUALITY = 0.85;

const UPRIGHT: Turn = { rotation: 0, flipHorizontal: false, flipVertical: false };

/**
 * The picture drawn anew as a small JPEG, as a `data:` address, turned as asked; null when the
 * browser cannot read it. Drawing it anew leaves out the file's metadata, such as where it was taken.
 */
export async function redrawn(picture: Blob, turn: Turn = UPRIGHT): Promise<string | null> {
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(picture);
  } catch {
    return null;
  }
  const scale = Math.min(1, LONG_SIDE / Math.max(image.width, image.height));
  const width = Math.round(image.width * scale);
  const height = Math.round(image.height * scale);
  const sideways = turn.rotation === 90 || turn.rotation === 270;
  const canvas = document.createElement('canvas');
  canvas.width = sideways ? height : width;
  canvas.height = sideways ? width : height;
  const context = canvas.getContext('2d');
  if (context === null) return null;
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((turn.rotation * Math.PI) / 180);
  context.scale(turn.flipHorizontal ? -1 : 1, turn.flipVertical ? -1 : 1);
  context.drawImage(image, -width / 2, -height / 2, width, height);
  image.close();
  return canvas.toDataURL('image/jpeg', QUALITY);
}

/** One picture of the camera now, the way the app shows it; null when the camera gives none. */
export async function cameraPicture(printerId: string, camera: Camera): Promise<string | null> {
  // Through the server also for a camera the app shows straight from the printer: a page may not
  // read a picture of another address.
  const { snapshot } = cameraSources(printerId, camera, 'server');
  if (snapshot === null) return null;
  try {
    const response = await fetch(snapshot, { cache: 'no-store' });
    return response.ok ? await redrawn(await response.blob(), camera) : null;
  } catch {
    return null;
  }
}
