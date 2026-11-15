import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { differs } from './compare.ts';

/** A white 200×100 picture with a grey 1 px diagonal line, as text edges look. */
function picture(change: (png: PNG) => void = () => {}): Uint8Array {
  const png = new PNG({ width: 200, height: 100 });
  png.data.fill(255);
  for (let x = 20; x < 180; x++) paint(png, x, Math.floor(x / 2), 90);
  change(png);
  return PNG.sync.write(png);
}

function paint(png: PNG, x: number, y: number, grey: number): void {
  const at = (png.width * y + x) * 4;
  png.data[at] = grey;
  png.data[at + 1] = grey;
  png.data[at + 2] = grey;
  png.data[at + 3] = 255;
}

describe('differs', () => {
  it('is true when there is no file yet', () => {
    expect(differs(null, picture())).toBe(true);
  });

  it('is false for the same bytes', () => {
    expect(differs(picture(), picture())).toBe(false);
  });

  it('is false when a few anti-aliased edge pixels moved', () => {
    const smoothed = picture((png) => {
      for (const x of [40, 80, 120, 160]) paint(png, x, Math.floor(x / 2) + 1, 200);
    });
    expect(differs(picture(), smoothed)).toBe(false);
  });

  it('is true when a word changed', () => {
    const word = picture((png) => {
      for (let x = 100; x < 160; x++) {
        for (let y = 70; y < 84; y++) paint(png, x, y, (x + y) % 3 === 0 ? 0 : 255);
      }
    });
    expect(differs(picture(), word)).toBe(true);
  });

  it('is true when the size changed', () => {
    const wider = new PNG({ width: 201, height: 100 });
    wider.data.fill(255);
    expect(differs(picture(), PNG.sync.write(wider))).toBe(true);
  });
});
