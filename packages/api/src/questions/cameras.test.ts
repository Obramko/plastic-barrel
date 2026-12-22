import type { Camera } from '@plastic-barrel/core';
import { decode, encode } from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { CameraUnreachable } from '../mjpeg.ts';
import { cameraShots } from './cameras.ts';

const camera: Camera = {
  name: 'Whisker cam',
  enabled: true,
  service: 'mjpegstreamer',
  streamFormat: 'mjpeg',
  streamUrl: null,
  snapshotUrl: 'http://camera/snapshot',
  rotation: 0,
  flipHorizontal: false,
  flipVertical: false,
  aspectRatio: null,
};

/** 32 × 16 pixels, dark but for its light upper left quarter. */
const WIDE = (() => {
  const data = Buffer.alloc(32 * 16 * 4, 255);
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 32; x += 1) {
      if (x >= 16 || y >= 8) data.fill(0, (y * 32 + x) * 4, (y * 32 + x) * 4 + 3);
    }
  }
  return encode({ width: 32, height: 16, data }, 95).data;
})();

const unlit = <T>(_printer: string, _camera: string, action: () => Promise<T>) => action();
const shotOf = (over: Partial<Camera> = {}, body: Buffer = WIDE) =>
  cameraShots({
    proxy: { snapshot: async () => ({ type: 'image/jpeg', body }) },
    light: { picture: unlit },
  })('luna', { ...camera, ...over });
const bytesOf = (image: string) => Buffer.from(image.split(',')[1] ?? '', 'base64');

/** The corner the light quarter is in now. */
function lightCorner(image: string): string {
  const { width, height, data } = decode(bytesOf(image));
  const isLight = (x: number, y: number) => (data[(y * width + x) * 4] ?? 0) > 128;
  const [right, bottom] = [width - 3, height - 3];
  if (isLight(2, 2)) return 'upper left';
  if (isLight(right, 2)) return 'upper right';
  return isLight(2, bottom) ? 'lower left' : isLight(right, bottom) ? 'lower right' : 'none';
}

describe('cameraShots', () => {
  it('gives the picture byte for byte when the camera hangs upright', async () => {
    const shot = await shotOf();
    expect(shot).toMatchObject({ width: 32, height: 16 });
    expect(shot.image.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(bytesOf(shot.image).equals(WIDE)).toBe(true);
  });

  it.each([
    [{ rotation: 90 }, 'upper right', 16, 32],
    [{ rotation: 180 }, 'lower right', 32, 16],
    [{ rotation: 270 }, 'lower left', 16, 32],
    [{ flipHorizontal: true }, 'upper right', 32, 16],
    [{ flipVertical: true }, 'lower left', 32, 16],
    // The flip comes first, as the app shows it.
    [{ rotation: 90, flipHorizontal: true }, 'lower right', 16, 32],
  ] as [Partial<Camera>, string, number, number][])(
    'turns it as the app does: %o',
    async (turn, corner, width, height) => {
      const shot = await shotOf(turn);
      expect(shot).toMatchObject({ width, height });
      expect(lightCorner(shot.image)).toBe(corner);
    },
  );

  it('gives a picture it cannot turn as it is', async () => {
    const png = Buffer.from('89504e470d0a1a0a00', 'hex');
    const shot = await shotOf({ rotation: 180 }, png);
    expect(shot).toEqual({
      image: `data:image/png;base64,${png.toString('base64')}`,
      width: null,
      height: null,
    });
  });

  it('fails for what is no picture and for a camera that gives none', async () => {
    await expect(shotOf({}, Buffer.from('<svg/>'))).rejects.toBeInstanceOf(CameraUnreachable);
    await expect(shotOf({ snapshotUrl: null })).rejects.toBeInstanceOf(CameraUnreachable);
  });

  it('is taken with the light of the camera, and dark when the light keeps it waiting', async () => {
    let taken = 0;
    const lit: string[] = [];
    const take = (picture: <T>(p: string, c: string, a: () => Promise<T>) => Promise<T>) =>
      cameraShots({
        proxy: {
          snapshot: async () => {
            taken += 1;
            return { type: 'image/jpeg', body: WIDE };
          },
        },
        light: { picture },
        lightMs: 20,
      })('luna', camera);
    await take(async (printer, name, action) => {
      lit.push(`${printer}/${name}`);
      return action();
    });
    expect(lit).toEqual(['luna/Whisker cam']);
    expect(taken).toBe(1);
    await take(() => new Promise(() => {}));
    expect(taken).toBe(2);
  });

  it('does not ask twice a camera that does not answer', async () => {
    let asked = 0;
    const shot = cameraShots({
      proxy: {
        snapshot: async () => {
          asked += 1;
          throw new CameraUnreachable('no answer');
        },
      },
      light: { picture: unlit },
    })('luna', camera);
    await expect(shot).rejects.toBeInstanceOf(CameraUnreachable);
    expect(asked).toBe(1);
  });
});
