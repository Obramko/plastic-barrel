/** The size a picture is shrunk to before two of them are compared. */
const WIDTH = 64;
const HEIGHT = 48;
/** Two pictures this close in brightness, on average, show a camera that has settled. */
const SAME_BELOW = 4;
/** A picture darker than this on average shows nothing: a black one has about 2, a dim one 26. */
const DARK_BELOW = 8;

/** A picture as `jpeg-js` and canvases give it: four bytes per pixel, red first. */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array;
}

/** The brightness of a picture, 0 to 255, on a coarse grid; each cell averages its pixels. */
export function greyThumb({ width, height, data }: Pixels): number[] {
  const sums = new Array<number>(WIDTH * HEIGHT).fill(0);
  const counts = new Array<number>(WIDTH * HEIGHT).fill(0);
  for (let y = 0; y < height; y += 1) {
    const row = Math.floor((y * HEIGHT) / height) * WIDTH;
    for (let x = 0; x < width; x += 1) {
      const cell = row + Math.floor((x * WIDTH) / width);
      const at = (y * width + x) * 4;
      const [red = 0, green = 0, blue = 0] = [data[at], data[at + 1], data[at + 2]];
      sums[cell] = (sums[cell] ?? 0) + 0.299 * red + 0.587 * green + 0.114 * blue;
      counts[cell] = (counts[cell] ?? 0) + 1;
    }
  }
  return sums.map((sum, cell) => sum / Math.max(1, counts[cell] ?? 0));
}

const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);

/** Whether the camera has settled between two pictures, given by their `greyThumb`. */
export function sameLight(one: readonly number[], other: readonly number[]): boolean {
  return mean(one.map((value, cell) => Math.abs(value - (other[cell] ?? 0)))) < SAME_BELOW;
}

/** Whether a picture, given by its `greyThumb`, is too dark to show a bed. */
export function tooDark(thumb: readonly number[]): boolean {
  return mean(thumb) < DARK_BELOW;
}
