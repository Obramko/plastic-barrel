/**
 * The colours of a bed mesh: Fluidd's scale, low blue through yellow to high red. A drawing with
 * fixed colours, so an exception to the tokens (owner, 2026-11-15); `tools/raw-colours` lists it.
 * Only the mesh pictures import this, so it loads with them.
 */
export const FLUIDD_SCALE = [
  '#313695',
  '#4575b4',
  '#74add1',
  '#abd9e9',
  '#e0f3f8',
  '#ffffbf',
  '#fee090',
  '#fdae61',
  '#f46d43',
  '#d73027',
  '#a50026',
] as const;

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

const STOPS = FLUIDD_SCALE.map(channels);

/** How far from zero the scale reaches: the furthest point, so zero sits in its middle. */
export function meshReach(points: number[][]): number {
  return Math.max(0.01, ...points.flat().map(Math.abs));
}

function mix(z: number, reach: number): [number, number, number] {
  const at = (Math.min(1, Math.max(-1, z / reach)) + 1) / 2;
  const scaled = at * (STOPS.length - 1);
  const index = Math.min(Math.floor(scaled), STOPS.length - 2);
  const from = STOPS[index] as [number, number, number];
  const to = STOPS[index + 1] as [number, number, number];
  const share = scaled - index;
  return from.map((value, k) => Math.round(value + ((to[k] as number) - value) * share)) as [
    number,
    number,
    number,
  ];
}

/** The colour of a height on a scale reaching `reach` millimetres either side of zero. */
export function heightColour(z: number, reach: number): string {
  return `#${mix(z, reach)
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')}`;
}

/** Whether a number written on this height's colour should be dark, for its contrast. */
export function inkIsDark(z: number, reach: number): boolean {
  const [r, g, b] = mix(z, reach);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 140;
}
