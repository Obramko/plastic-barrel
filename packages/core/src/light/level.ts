import type { LightLevel } from './light.ts';

/** A colour as red, green and blue, each from 0 to 255. */
export type Rgb = [red: number, green: number, blue: number];

const WHITE: Rgb = [255, 255, 255];

/** The colour of a level as red, green and blue; white when it has none. */
export function levelRgb(level: LightLevel): Rgb {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(level.colour ?? '');
  if (match === null) return [...WHITE];
  return [
    Number.parseInt(match[1] ?? 'ff', 16),
    Number.parseInt(match[2] ?? 'ff', 16),
    Number.parseInt(match[3] ?? 'ff', 16),
  ];
}

/** `#rrggbb` for a colour, or null for white, as a level keeps it. */
export function rgbColour(rgb: Rgb): string | null {
  if (rgb.every((value) => value === 255)) return null;
  return `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
}

/** A brightness of 1-100 % on a scale of 1 to 255, as WLED and Moonraker's WLED strips take it. */
export function brightness255(brightnessPct: number): number {
  return Math.min(255, Math.max(1, Math.round((brightnessPct * 255) / 100)));
}

/** A brightness of 1 to 255 as 1-100 %. */
export function brightnessPct(value255: number): number {
  return Math.min(100, Math.max(1, Math.round((value255 * 100) / 255)));
}
