import { describe, expect, it } from 'vitest';
import { greyThumb, sameLight, tooDark } from './picture-settle.ts';

/** A picture of one grey, with the left half `left` when given. */
function picture(grey: number, left = grey, width = 128, height = 96) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data.fill(i % width < width / 2 ? left : grey, i * 4, i * 4 + 3);
  }
  return { width, height, data };
}

describe('the settling of a camera', () => {
  it('two pictures of the same light agree, whatever their size', () => {
    expect(sameLight(greyThumb(picture(90)), greyThumb(picture(92, 92, 640, 480)))).toBe(true);
  });

  it('a picture that is still blinded does not agree with the next', () => {
    expect(sameLight(greyThumb(picture(238)), greyThumb(picture(50)))).toBe(false);
  });

  it('a change in half of the picture counts', () => {
    expect(sameLight(greyThumb(picture(50)), greyThumb(picture(50, 70)))).toBe(false);
  });

  it('a black picture is too dark, a dim one is not', () => {
    expect(tooDark(greyThumb(picture(2)))).toBe(true);
    expect(tooDark(greyThumb(picture(26)))).toBe(false);
  });

  it('a picture smaller than the grid is read too', () => {
    expect(greyThumb(picture(40, 40, 8, 8)).filter((value) => value > 0)).toHaveLength(64);
  });
});
