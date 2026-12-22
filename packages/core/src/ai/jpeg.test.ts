import { describe, expect, it } from 'vitest';
import { jpegSize, withoutJpegMetadata } from './jpeg.ts';

const START = [0xff, 0xd8];
const END = [0xff, 0xd9];
const text = (value: string) => [...new TextEncoder().encode(value)];
const segment = (marker: number, data: number[]) => [
  0xff,
  marker,
  (data.length + 2) >> 8,
  (data.length + 2) & 0xff,
  ...data,
];

const JFIF = segment(0xe0, [...text('JFIF\0'), 1, 1, 0, 0, 72, 0, 72, 0, 0]);
const EXIF = segment(0xe1, text('Exif\0\0 50.45N 30.52E'));
const ADOBE = segment(0xee, [...text('Adobe'), 0, 100, 0, 0, 0, 0, 1]);
const TABLE = segment(0xdb, [0, 1, 2, 3]);
const FRAME = segment(0xc2, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
// A scan holds stuffed zeros and restart markers, which do not end it.
const SCAN = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];

const clean = (...parts: number[][]) => {
  const result = withoutJpegMetadata(Uint8Array.from(parts.flat()));
  return result === null ? null : [...result];
};

describe('withoutJpegMetadata', () => {
  it('drops the place, the comment and other notes and keeps the picture', () => {
    expect(
      clean(
        START,
        JFIF,
        EXIF,
        segment(0xe2, text('MPF')),
        ADOBE,
        TABLE,
        FRAME,
        segment(0xfe, text('Luna')),
        SCAN,
        END,
      ),
    ).toEqual([START, JFIF, ADOBE, TABLE, FRAME, SCAN, END].flat());
  });

  it('drops notes between the scans of a progressive picture', () => {
    expect(clean(START, FRAME, SCAN, EXIF, SCAN, END)).toEqual(
      [START, FRAME, SCAN, SCAN, END].flat(),
    );
  });

  it('drops what follows the picture, such as a second one or a video', () => {
    expect(clean(START, FRAME, SCAN, END, START, EXIF, END)).toEqual(
      [START, FRAME, SCAN, END].flat(),
    );
  });

  it('drops a thumbnail', () => {
    const thumbnail = segment(0xe0, [...text('JFIF\0'), 1, 1, 0, 0, 72, 0, 72, 1, 1, 9, 9, 9]);
    expect(clean(START, thumbnail, FRAME, SCAN, END)).toEqual([START, FRAME, SCAN, END].flat());
  });

  it('ends a picture that lacks its end', () => {
    expect(clean(START, FRAME, SCAN)).toEqual([START, FRAME, SCAN, END].flat());
  });

  it.each([
    ['nothing', []],
    ['a PNG', [0x89, ...text('PNG'), 1, 2, 3]],
    ['a picture without a scan', [START, EXIF, FRAME, END].flat()],
    ['a segment longer than the file', [...START, 0xff, 0xe1, 0x40, 0, 1]],
    ['bytes that are no segment', [...START, 1, 2, 3, 4]],
  ])('refuses %s', (_, bytes) => {
    expect(clean(bytes)).toBeNull();
  });
});

describe('jpegSize', () => {
  const size = (...parts: number[][]) => jpegSize(Uint8Array.from(parts.flat()));
  const wide = segment(0xc0, [8, 0x02, 0xd0, 0x05, 0x00, 1, 1, 0x11, 0]);

  it('reads the size, past the size of a thumbnail', () => {
    expect(size(START, JFIF, segment(0xe1, [...START, ...FRAME]), TABLE, wide, SCAN, END)).toEqual({
      width: 1280,
      height: 720,
    });
  });

  it('knows none of another picture or of a broken one', () => {
    expect(size([0x89, ...text('PNG'), 1, 2, 3])).toBeNull();
    expect(size(START, SCAN, END)).toBeNull();
    expect(size(START, [0xff, 0xc0, 0, 9, 8])).toBeNull();
  });
});
