import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BADGE_COLORS, type BadgeContext, drawBadge, RING_COLOR } from './tabIcon.ts';

// Paths as strings: under jsdom, URL objects are not the ones node:fs accepts.
const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const read = (path: string) => readFile(join(root, path), 'utf8');

async function token(name: string): Promise<string | undefined> {
  return new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(
    await read('src/styles/tokens.css'),
  )?.[1];
}

/** A canvas context that records the fills as [fillStyle, globalAlpha, arc arguments]. */
function recorder() {
  const fills: [string, number, number[]][] = [];
  let arc: number[] = [];
  const ctx: BadgeContext & { globalAlpha: number } = {
    fillStyle: '',
    globalAlpha: 1,
    beginPath() {},
    arc(x, y, radius, start, end) {
      arc = [x, y, radius, start, end];
    },
    fill() {
      fills.push([String(ctx.fillStyle), ctx.globalAlpha, arc]);
    },
  };
  return { ctx, fills };
}

describe('the badge colours', () => {
  it('are the colours of the design tokens', async () => {
    expect(BADGE_COLORS.canGo.toLowerCase()).toBe(await token('done'));
    expect(BADGE_COLORS.timeToGo.toLowerCase()).toBe(await token('check'));
    expect(BADGE_COLORS.trouble.toLowerCase()).toBe(await token('err'));
  });

  it("ring the dot in the icon's own background", async () => {
    const icon = await read('public/favicon.svg');
    expect(/<rect[^>]*rx="14"[^>]*fill="(#[0-9A-Fa-f]{6})"/.exec(icon)?.[1]).toBe(RING_COLOR);
  });
});

describe('drawBadge', () => {
  it('draws nothing when it is quiet', () => {
    const { ctx, fills } = recorder();
    drawBadge(ctx, 'quiet');
    expect(fills).toEqual([]);
  });

  it('draws the ring and then the dot in the lower right corner, both fully opaque', () => {
    const { ctx, fills } = recorder();
    drawBadge(ctx, 'canGo');
    expect(fills).toEqual([
      ['#181A1F', 1, [47, 47, 18, 0, 2 * Math.PI]],
      ['#5ec796', 1, [47, 47, 14, 0, 2 * Math.PI]],
    ]);
  });

  it('colours time to go orange and trouble red', () => {
    const orange = recorder();
    drawBadge(orange.ctx, 'timeToGo');
    expect(orange.fills[1]?.[0]).toBe('#f29452');
    const red = recorder();
    drawBadge(red.ctx, 'trouble');
    expect(red.fills[1]?.[0]).toBe('#f27474');
  });
});
