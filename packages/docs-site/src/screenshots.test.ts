import { describe, expect, it } from 'vitest';
import { pngSize, screenshotList } from './screenshots.ts';

const png = new Uint8Array(24);
png.set([0x89, 0x50, 0x4e, 0x47]);
new DataView(png.buffer).setUint32(16, 390);
new DataView(png.buffer).setUint32(20, 844);

describe('the list of screenshots', () => {
  it('says where the build put each one and how large it is', () => {
    const written: { fileName: string; source: string }[] = [];
    const asset = (fileName: string, from: string, source: Uint8Array | string) => ({
      type: 'asset' as const,
      fileName,
      originalFileNames: [from],
      source,
    });
    screenshotList('/docs/user').generateBundle.call(
      { emitFile: (file) => written.push(file) },
      {},
      {
        a: asset('assets/wand.x1.png', 'screenshots/en/wand.png', png),
        b: asset('assets/wand.x2.png', '/docs/user/screenshots/uk/wand.png', png),
        c: asset('assets/style.css', 'style.css', 'a {}'),
      },
    );
    expect(written.map(({ fileName }) => fileName)).toEqual(['screenshots.json']);
    expect(JSON.parse(written[0]?.source ?? '')).toEqual({
      'en/wand.png': { file: 'assets/wand.x1.png', width: 390, height: 844 },
      'uk/wand.png': { file: 'assets/wand.x2.png', width: 390, height: 844 },
    });
  });

  it('takes no size from another kind of file', () => {
    expect(pngSize(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});
