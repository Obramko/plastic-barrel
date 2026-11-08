/** A picture of 8-bit RGBA pixels, row by row. */
export interface RgbaPicture {
  width: number;
  height: number;
  data: Uint8Array;
}

const OP_INDEX = 0x00;
const OP_DIFF = 0x40;
const OP_LUMA = 0x80;
const OP_RUN = 0xc0;
const OP_RGB = 0xfe;
const OP_RGBA = 0xff;
const END = [0, 0, 0, 0, 0, 0, 0, 1];
/** The longest run one byte can hold (the values 62 and 63 stand for RGB and RGBA). */
const MAX_RUN = 62;

/**
 * Encodes pixels as QOI, "the Quite OK Image format" (https://qoiformat.org/qoi-specification.pdf):
 * a 14-byte header, one byte or more per pixel run and an 8-byte end marker. Four channels in the
 * sRGB colour space are written, so a picture with transparency keeps it.
 */
export function encodeQoi(picture: RgbaPicture): Uint8Array {
  const { width, height, data } = picture;
  if (data.length !== width * height * 4) throw new RangeError('the pixels do not fit the size');
  // The worst case is five bytes for every pixel.
  const out = new Uint8Array(14 + width * height * 5 + END.length);
  const view = new DataView(out.buffer);
  out.set([0x71, 0x6f, 0x69, 0x66]); // "qoif"
  view.setUint32(4, width);
  view.setUint32(8, height);
  out[12] = 4; // channels
  out[13] = 0; // sRGB with linear alpha
  let at = 14;

  const seen = new Uint8Array(64 * 4);
  let [pr, pg, pb, pa] = [0, 0, 0, 255];
  let run = 0;
  const total = width * height;
  for (let pixel = 0; pixel < total; pixel++) {
    const r = data[pixel * 4] ?? 0;
    const g = data[pixel * 4 + 1] ?? 0;
    const b = data[pixel * 4 + 2] ?? 0;
    const a = data[pixel * 4 + 3] ?? 0;

    if (r === pr && g === pg && b === pb && a === pa) {
      run++;
      if (run === MAX_RUN || pixel === total - 1) {
        out[at++] = OP_RUN | (run - 1);
        run = 0;
      }
      continue;
    }
    if (run > 0) {
      out[at++] = OP_RUN | (run - 1);
      run = 0;
    }

    const slot = (r * 3 + g * 5 + b * 7 + a * 11) % 64;
    if (
      seen[slot * 4] === r &&
      seen[slot * 4 + 1] === g &&
      seen[slot * 4 + 2] === b &&
      seen[slot * 4 + 3] === a
    ) {
      out[at++] = OP_INDEX | slot;
    } else {
      seen[slot * 4] = r;
      seen[slot * 4 + 1] = g;
      seen[slot * 4 + 2] = b;
      seen[slot * 4 + 3] = a;
      if (a === pa) {
        // The differences wrap around, as the format wants: 255 after 0 is -1.
        const dr = ((r - pr + 128) & 255) - 128;
        const dg = ((g - pg + 128) & 255) - 128;
        const db = ((b - pb + 128) & 255) - 128;
        const drDg = dr - dg;
        const dbDg = db - dg;
        if (dr >= -2 && dr <= 1 && dg >= -2 && dg <= 1 && db >= -2 && db <= 1) {
          out[at++] = OP_DIFF | ((dr + 2) << 4) | ((dg + 2) << 2) | (db + 2);
        } else if (dg >= -32 && dg <= 31 && drDg >= -8 && drDg <= 7 && dbDg >= -8 && dbDg <= 7) {
          out[at++] = OP_LUMA | (dg + 32);
          out[at++] = ((drDg + 8) << 4) | (dbDg + 8);
        } else {
          out[at++] = OP_RGB;
          out[at++] = r;
          out[at++] = g;
          out[at++] = b;
        }
      } else {
        out[at++] = OP_RGBA;
        out[at++] = r;
        out[at++] = g;
        out[at++] = b;
        out[at++] = a;
      }
    }
    [pr, pg, pb, pa] = [r, g, b, a];
  }
  out.set(END, at);
  return out.slice(0, at + END.length);
}
