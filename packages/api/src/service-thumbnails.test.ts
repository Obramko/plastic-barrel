import { inflateSync } from 'node:zlib';
import { createGcodeReader, SERVICE_ACTIONS, type ServiceAction } from '@plastic-barrel/core';
import { decode as decodeJpeg } from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { encodeQoi } from './qoi.ts';
import {
  drawThumbnail,
  encodeThumbnail,
  parseThumbnailList,
  thumbnailBlock,
  thumbnailSvg,
} from './service-thumbnails.ts';

interface Pixels {
  width: number;
  height: number;
  /** RGBA, row by row. */
  data: Uint8Array;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A small PNG decoder for the 8-bit RGBA pictures the renderer writes, independent of the code under test. */
function decodePng(bytes: Uint8Array): Pixels {
  expect([...bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  const parts: Uint8Array[] = [];
  let at = 8;
  while (at < bytes.length) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      expect([body[8], body[9], body[12]]).toEqual([8, 6, 0]);
    } else if (type === 'IDAT') parts.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * 4;
  const data = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x] ?? 0;
      const left = x >= 4 ? (data[y * stride + x - 4] ?? 0) : 0;
      const up = y > 0 ? (data[(y - 1) * stride + x] ?? 0) : 0;
      const upLeft = y > 0 && x >= 4 ? (data[(y - 1) * stride + x - 4] ?? 0) : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const pa = Math.abs(estimate - left);
        const pb = Math.abs(estimate - up);
        const pc = Math.abs(estimate - upLeft);
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      data[y * stride + x] = (value + predictor) & 255;
    }
  }
  return { width, height, data };
}

/** A QOI decoder written from the format's specification. */
function decodeQoi(bytes: Uint8Array): Pixels {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('qoif');
  const width = view.getUint32(4);
  const height = view.getUint32(8);
  const data = new Uint8Array(width * height * 4);
  const index = new Uint8Array(64 * 4);
  let [r, g, b, a] = [0, 0, 0, 255];
  let at = 14;
  let run = 0;
  for (let pixel = 0; pixel < width * height; pixel++) {
    if (run > 0) run--;
    else {
      const op = bytes[at++] ?? 0;
      if (op === 0xfe) {
        r = bytes[at++] ?? 0;
        g = bytes[at++] ?? 0;
        b = bytes[at++] ?? 0;
      } else if (op === 0xff) {
        r = bytes[at++] ?? 0;
        g = bytes[at++] ?? 0;
        b = bytes[at++] ?? 0;
        a = bytes[at++] ?? 0;
      } else if (op >> 6 === 0) {
        r = index[op * 4] ?? 0;
        g = index[op * 4 + 1] ?? 0;
        b = index[op * 4 + 2] ?? 0;
        a = index[op * 4 + 3] ?? 0;
      } else if (op >> 6 === 1) {
        r = (r + ((op >> 4) & 3) - 2) & 255;
        g = (g + ((op >> 2) & 3) - 2) & 255;
        b = (b + (op & 3) - 2) & 255;
      } else if (op >> 6 === 2) {
        const next = bytes[at++] ?? 0;
        const dg = (op & 63) - 32;
        r = (r + dg - 8 + ((next >> 4) & 15)) & 255;
        g = (g + dg) & 255;
        b = (b + dg - 8 + (next & 15)) & 255;
      } else run = op & 63;
      const slot = ((r * 3 + g * 5 + b * 7 + a * 11) % 64) * 4;
      index.set([r, g, b, a], slot);
    }
    data.set([r, g, b, a], pixel * 4);
  }
  expect([...bytes.subarray(bytes.length - 8)]).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
  return { width, height, data };
}

function at(pixels: Pixels, x: number, y: number): number[] {
  const start = (y * pixels.width + x) * 4;
  return [...pixels.data.subarray(start, start + 4)];
}

/** How many pixels in the box differ from the colour. */
function differing(
  pixels: Pixels,
  box: { x0: number; y0: number; x1: number; y1: number },
  colour: number[],
): number {
  let count = 0;
  for (let y = box.y0; y < box.y1; y++)
    for (let x = box.x0; x < box.x1; x++) {
      const pixel = at(pixels, x, y);
      if (pixel.some((value, i) => Math.abs(value - (colour[i] ?? 0)) > 12)) count++;
    }
  return count;
}

const DONE = [0x5e, 0xc7, 0x96, 255];
const GROUND = [0x12, 0x11, 0x10, 255];
const BADGE = [0x18, 0x1a, 0x1f, 255];
const OFF = [0x95, 0x8e, 0x83, 255];
const INK = [0x18, 0x14, 0x0e, 255];

/** How many pixels are this colour, give or take a little for the soft edge of a shape. */
function counting(pixels: Pixels, colour: number[], within = 12): number {
  let count = 0;
  for (let i = 0; i < pixels.data.length; i += 4)
    if ([0, 1, 2].every((c) => Math.abs((pixels.data[i + c] ?? 0) - (colour[c] ?? 0)) <= within))
      count++;
  return count;
}

const LABELS: Record<ServiceAction, string> = {
  cleared: 'Знято',
  cleared_all_rejected: 'Усе в брак',
  cleared_some_rejected: 'Частковий брак',
  cleared_repeat: 'Знято, повтор',
  spool_replaced: 'Котушку замінено',
  repair: 'Ремонт',
  repair_all_rejected: 'Ремонт, усе в брак',
};

describe('parseThumbnailList', () => {
  it('the list parses 380x380/COLPIC and falls back to PNG', async () => {
    expect(parseThumbnailList('380x380/COLPIC,32x32/PNG')).toEqual([
      { width: 380, height: 380, format: 'COLPIC' },
      { width: 32, height: 32, format: 'PNG' },
    ]);
    // A format is read in upper case, a missing one is PNG, and an item that is no size is left out.
    expect(parseThumbnailList('300x300/jpg, 16x16 ,wide/PNG,0x10/PNG')).toEqual([
      { width: 300, height: 300, format: 'JPG' },
      { width: 16, height: 16, format: 'PNG' },
    ]);
    expect(parseThumbnailList('')).toEqual([]);

    // A format the manager cannot write comes back as a PNG of the same size.
    const png = await drawThumbnail({
      action: 'cleared',
      width: 40,
      height: 40,
      style: 'coloured',
      label: LABELS.cleared,
    });
    const encoded = encodeThumbnail(png, 'COLPIC');
    expect(encoded.format).toBe('PNG');
    expect(encoded.bytes).toEqual(png);
  });
});

describe('drawThumbnail', () => {
  it('a 32x32 PNG has no label', async () => {
    const input = {
      action: 'spool_replaced',
      width: 32,
      height: 32,
      style: 'coloured',
      label: LABELS.spool_replaced,
    } as const;
    const svg = thumbnailSvg(input);
    expect(svg).not.toContain('<text');
    // Below 96 pixels there is no mark of the project either.
    expect(svg).not.toContain('#D9B064');

    const picture = decodePng(await drawThumbnail(input));
    expect([picture.width, picture.height]).toEqual([32, 32]);
    // The coloured ground is the colour of the action, the glyph is dark on it.
    expect(at(picture, 0, 0)).toEqual([0x64, 0xb4, 0xe6, 255]);
    expect(
      differing(picture, { x0: 0, y0: 0, x1: 32, y1: 32 }, [0x64, 0xb4, 0xe6, 255]),
    ).toBeGreaterThan(40);
  });

  it('a 96x96 thumbnail has the label and no mark', async () => {
    const svg = thumbnailSvg({
      action: 'cleared',
      width: 96,
      height: 96,
      style: 'coloured',
      label: 'Знято',
    });
    expect(svg).toContain('Знято');
    expect(svg).not.toContain('#D9B064');
  });

  it('a 300x300 thumbnail has the label and the mark', async () => {
    const input = {
      action: 'cleared',
      width: 300,
      height: 300,
      style: 'coloured',
      label: LABELS.cleared,
    } as const;
    const svg = thumbnailSvg(input);
    expect(svg).toContain('Знято');
    expect(svg).toContain('#D9B064');

    const picture = decodePng(await drawThumbnail(input));
    expect([picture.width, picture.height]).toEqual([300, 300]);
    expect(at(picture, 2, 150)).toEqual(DONE);
    // The mark sits in the top right corner, on its own dark badge when the ground is coloured.
    expect(at(picture, 300 - 11 - 44 + 22, 11 + 2)).toEqual(BADGE);
    expect(differing(picture, { x0: 245, y0: 11, x1: 289, y1: 55 }, DONE)).toBeGreaterThan(1000);
    // The label is dark text on the ground along the bottom.
    expect(differing(picture, { x0: 60, y0: 252, x1: 240, y1: 292 }, DONE)).toBeGreaterThan(100);
    // Another label gives another picture, so the text is drawn from the font and not a stand-in.
    const other = decodePng(await drawThumbnail({ ...input, label: LABELS.spool_replaced }));
    const same = decodePng(await drawThumbnail(input));
    expect(Buffer.from(same.data).equals(Buffer.from(picture.data))).toBe(true);
    expect(Buffer.from(other.data).equals(Buffer.from(picture.data))).toBe(false);
  });

  it('the dark style has a dark ground, a coloured glyph and a mark without a badge', async () => {
    const picture = decodePng(
      await drawThumbnail({
        action: 'cleared',
        width: 300,
        height: 300,
        style: 'dark',
        label: LABELS.cleared,
      }),
    );
    expect(at(picture, 2, 150)).toEqual(GROUND);
    // The top bar of the mark is the lid colour; the badge corner stays the ground.
    expect(at(picture, 300 - 11 - 44, 11)).toEqual(GROUND);
    expect(differing(picture, { x0: 70, y0: 50, x1: 230, y1: 200 }, GROUND)).toBeGreaterThan(1000);
    // The glyph is the green of Cleared.
    expect(picture.data.length).toBe(300 * 300 * 4);
    let green = 0;
    for (let i = 0; i < picture.data.length; i += 4)
      if (picture.data[i] === 0x5e && picture.data[i + 1] === 0xc7 && picture.data[i + 2] === 0x96)
        green++;
    expect(green).toBeGreaterThan(2000);
  });

  it('a wide thumbnail puts the glyph on the left and the label on the right', async () => {
    const input = {
      action: 'cleared_repeat',
      width: 220,
      height: 124,
      style: 'dark',
      label: LABELS.cleared_repeat,
    } as const;
    const svg = thumbnailSvg(input);
    expect(svg).toContain('Знято,');
    expect(svg).toContain('повтор');
    const picture = decodePng(await drawThumbnail(input));
    expect([picture.width, picture.height]).toEqual([220, 124]);
    expect(differing(picture, { x0: 10, y0: 20, x1: 100, y1: 104 }, GROUND)).toBeGreaterThan(500);
    expect(differing(picture, { x0: 112, y0: 40, x1: 200, y1: 90 }, GROUND)).toBeGreaterThan(100);
  });

  it('the repair glyph is a wrench on grey at 300, with its label and the mark', async () => {
    const input = {
      action: 'repair',
      width: 300,
      height: 300,
      style: 'coloured',
      label: LABELS.repair,
    } as const;
    const svg = thumbnailSvg(input);
    expect(svg).toContain('Ремонт');
    expect(svg).toContain('#958e83');
    expect(svg).toContain('#D9B064');
    const picture = decodePng(await drawThumbnail(input));
    // The ground is the grey of "off", the wrench and the words are the dark of the other files.
    expect(at(picture, 2, 150)).toEqual(OFF);
    expect(counting(picture, INK)).toBeGreaterThan(2500);
    // The wrench lies from the lower left to the upper right: both corners of its box hold ink,
    // and the other diagonal is mostly ground.
    expect(differing(picture, { x0: 50, y0: 40, x1: 130, y1: 120 }, OFF)).toBeLessThan(
      differing(picture, { x0: 150, y0: 40, x1: 230, y1: 120 }, OFF),
    );
    expect(differing(picture, { x0: 150, y0: 40, x1: 230, y1: 120 }, OFF)).toBeGreaterThan(300);
    expect(differing(picture, { x0: 70, y0: 130, x1: 150, y1: 210 }, OFF)).toBeGreaterThan(300);
  });

  it('the repair glyph in the dark style is a grey wrench on the dark ground', async () => {
    const picture = decodePng(
      await drawThumbnail({
        action: 'repair',
        width: 300,
        height: 300,
        style: 'dark',
        label: LABELS.repair,
      }),
    );
    expect(at(picture, 2, 150)).toEqual(GROUND);
    expect(counting(picture, OFF)).toBeGreaterThan(2500);
  });

  it('the repair glyph is still there at 32 and 16, without a label', async () => {
    for (const side of [32, 16]) {
      const input = {
        action: 'repair',
        width: side,
        height: side,
        style: 'coloured',
        label: LABELS.repair,
      } as const;
      expect(thumbnailSvg(input)).not.toContain('<text');
      const picture = decodePng(await drawThumbnail(input));
      expect(at(picture, 0, 0)).toEqual(OFF);
      // A wrench of a few pixels across, dark on the grey, from corner to corner of the middle.
      expect(counting(picture, INK, 40)).toBeGreaterThan(side === 32 ? 70 : 15);
      expect(differing(picture, { x0: 0, y0: 0, x1: side, y1: side }, OFF)).toBeGreaterThan(
        side === 32 ? 70 : 15,
      );
    }
    const dark = decodePng(
      await drawThumbnail({
        action: 'repair',
        width: 32,
        height: 32,
        style: 'dark',
        label: LABELS.repair,
      }),
    );
    expect(at(dark, 0, 0)).toEqual(GROUND);
    expect(counting(dark, OFF, 40)).toBeGreaterThan(70);
  });

  it('draws every action in both styles at the sizes of the sheet', async () => {
    for (const action of SERVICE_ACTIONS)
      for (const style of ['coloured', 'dark'] as const)
        for (const [width, height] of [
          [300, 300],
          [220, 124],
          [96, 96],
          [32, 32],
          [16, 16],
        ] as const) {
          const picture = decodePng(
            await drawThumbnail({ action, width, height, style, label: LABELS[action] }),
          );
          expect([picture.width, picture.height]).toEqual([width, height]);
        }
  });
});

describe('encodeThumbnail', () => {
  it('a QOI thumbnail decodes to the same pixels', async () => {
    const png = await drawThumbnail({
      action: 'cleared_some_rejected',
      width: 300,
      height: 300,
      style: 'coloured',
      label: LABELS.cleared_some_rejected,
    });
    const encoded = encodeThumbnail(png, 'QOI');
    expect(encoded.format).toBe('QOI');
    const decoded = decodeQoi(encoded.bytes);
    const expected = decodePng(png);
    expect([decoded.width, decoded.height]).toEqual([300, 300]);
    expect(Buffer.from(decoded.data).equals(Buffer.from(expected.data))).toBe(true);
    // Flat colour compresses well.
    expect(encoded.bytes.length).toBeLessThan(300 * 300 * 4);
  });

  it('the QOI encoder keeps runs, indexes, small differences and alpha', () => {
    const width = 8;
    const height = 8;
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const colour =
        i < 20
          ? [10, 20, 30, 255] // a run
          : i < 30
            ? [10 + (i % 3), 20 - (i % 2), 30 + (i % 4), 255] // small differences
            : i < 40
              ? [200, 100, 50, 255] // a new colour, then a run
              : i < 50
                ? [10, 20, 30, 255] // back to an indexed colour
                : [i * 4, 255 - i, i, i % 2 === 0 ? 255 : 128]; // alpha
      data.set(colour, i * 4);
    }
    const decoded = decodeQoi(encodeQoi({ width, height, data }));
    expect(Buffer.from(decoded.data).equals(Buffer.from(data))).toBe(true);
  });

  it('a JPG thumbnail is a JPEG of the same size and close colours', async () => {
    const png = await drawThumbnail({
      action: 'cleared',
      width: 96,
      height: 96,
      style: 'coloured',
      label: LABELS.cleared,
    });
    const encoded = encodeThumbnail(png, 'JPG');
    expect(encoded.format).toBe('JPG');
    expect([...encoded.bytes.subarray(0, 2)]).toEqual([0xff, 0xd8]);
    const jpeg = decodeJpeg(encoded.bytes, { useTArray: true });
    expect([jpeg.width, jpeg.height]).toEqual([96, 96]);
    const corner = [...jpeg.data.subarray(0, 3)];
    expect(Math.abs((corner[0] ?? 0) - 0x5e)).toBeLessThan(8);
    expect(Math.abs((corner[1] ?? 0) - 0xc7)).toBeLessThan(8);
    expect(Math.abs((corner[2] ?? 0) - 0x96)).toBeLessThan(8);
  });
});

describe('thumbnailBlock', () => {
  it('writes the comment lines of a slicer, base64 in lines of 78', async () => {
    const png = await drawThumbnail({
      action: 'cleared',
      width: 96,
      height: 96,
      style: 'coloured',
      label: LABELS.cleared,
    });
    const jpg = encodeThumbnail(png, 'JPG');
    const qoi = encodeThumbnail(png, 'QOI');
    const block = thumbnailBlock([
      { width: 96, height: 96, format: 'PNG', bytes: png },
      { width: 96, height: 96, ...jpg },
      { width: 96, height: 96, ...qoi },
    ]);
    const lines = block.split('\n');
    const begins = lines.filter((line) => line.includes(' begin '));
    expect(begins).toEqual([
      `; thumbnail begin 96x96 ${Buffer.from(png).toString('base64').length}`,
      `; thumbnail_JPG begin 96x96 ${Buffer.from(jpg.bytes).toString('base64').length}`,
      `; thumbnail_QOI begin 96x96 ${Buffer.from(qoi.bytes).toString('base64').length}`,
    ]);
    expect(lines.filter((line) => line.endsWith(' end'))).toEqual([
      '; thumbnail end',
      '; thumbnail_JPG end',
      '; thumbnail_QOI end',
    ]);
    for (const line of lines) {
      if (line.startsWith('; ') && !line.includes('thumbnail'))
        expect(line.length - 2).toBeLessThanOrEqual(78);
    }
    expect(lines.some((line) => line.length === 80)).toBe(true);
    expect(block.endsWith('\n')).toBe(true);
  });

  it('the block reads back through the gcode reader as the largest thumbnail', async () => {
    const draw = (size: number) =>
      drawThumbnail({
        action: 'cleared_all_rejected',
        width: size,
        height: size,
        style: 'dark',
        label: LABELS.cleared_all_rejected,
      });
    const small = await draw(32);
    const large = await draw(300);
    const block = thumbnailBlock([
      { width: 32, height: 32, format: 'PNG', bytes: small },
      { width: 300, height: 300, format: 'PNG', bytes: large },
      { width: 300, height: 300, ...encodeThumbnail(large, 'QOI') },
    ]);
    const reader = createGcodeReader();
    reader.line('; generated by OrcaSlicer 2.3.0');
    for (const line of block.split('\n')) reader.line(line);
    reader.line('G4 P1');
    const { thumbnail } = reader.finish();
    expect(thumbnail).toMatchObject({ width: 300, height: 300, mediaType: 'image/png' });
    expect(Buffer.from(thumbnail?.bytes ?? []).equals(Buffer.from(large))).toBe(true);
  });

  it('a JPG thumbnail reads back as a JPEG', async () => {
    const png = await drawThumbnail({
      action: 'spool_replaced',
      width: 220,
      height: 124,
      style: 'coloured',
      label: LABELS.spool_replaced,
    });
    const jpg = encodeThumbnail(png, 'JPG');
    const reader = createGcodeReader();
    for (const line of thumbnailBlock([{ width: 220, height: 124, ...jpg }]).split('\n'))
      reader.line(line);
    const { thumbnail } = reader.finish();
    expect(thumbnail).toMatchObject({ width: 220, height: 124, mediaType: 'image/jpeg' });
    expect(Buffer.from(thumbnail?.bytes ?? []).equals(Buffer.from(jpg.bytes))).toBe(true);
  });
});
