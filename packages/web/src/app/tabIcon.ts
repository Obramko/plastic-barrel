import type { BadgeLevel } from './badgeLevel.ts';

/**
 * The dot's colours (favicon badge spec 3). A tab icon cannot read CSS variables, so they are copied
 * from `--color-done`, `--color-check` and `--color-err`; a test compares them with `tokens.css`.
 */
export const BADGE_COLORS = {
  canGo: '#5ec796',
  timeToGo: '#f29452',
  trouble: '#f27474',
} as const;

/** The icon's own background (`favicon.svg`), used for the ring that sets the dot off. */
export const RING_COLOR = '#181A1F';

/** The dot's centre and radius on the 64 × 64 icon, and the width of its ring. */
const CENTRE = 47;
const RADIUS = 14;
const RING = 4;

export type BadgeContext = Pick<
  CanvasRenderingContext2D,
  'arc' | 'beginPath' | 'fill' | 'fillStyle'
>;

/**
 * Draws the ring and the dot on a 64 × 64 icon, both fully opaque; nothing when it is quiet. The dot
 * never fades or pulses: a tab icon is redrawn only a few times a second, and a half-transparent
 * frame is hard to see.
 */
export function drawBadge(ctx: BadgeContext, level: BadgeLevel): void {
  if (level === 'quiet') return;
  const circle = (radius: number, colour: string) => {
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(CENTRE, CENTRE, radius, 0, 2 * Math.PI);
    ctx.fill();
  };
  circle(RADIUS + RING, RING_COLOR);
  circle(RADIUS, BADGE_COLORS[level]);
}
