import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(import.meta.dirname, '..');

/** Every component of the app with its source, by its path under `src`. */
async function components(): Promise<[string, string][]> {
  const files = (await readdir(src, { recursive: true })).filter(
    (file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'),
  );
  return Promise.all(
    files.map(
      async (file): Promise<[string, string]> => [file, await readFile(join(src, file), 'utf8')],
    ),
  );
}

/** Lists drawn in the page itself, with a look of their own: a print's objects, colour dots. */
const NOT_IN_A_POPUP = [
  'features/control/ExcludeObjectDialog.tsx',
  'features/queues/QueueColourField.tsx',
];

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const part = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(one: string, other: string): number {
  const [high = 0, low = 0] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

describe('what opens over the page', () => {
  it('has the shared look, so a kiosk enlarges every list', async () => {
    const without: string[] = [];
    for (const [file, source] of await components()) {
      for (const [, classes = ''] of source.matchAll(/<Popover\b[\s\S]*?className="([^"]*)"/g)) {
        if (!classes.split(' ').includes('popup')) without.push(`${file}: ${classes}`);
      }
      const hasItems = /<(MenuItem|ListBoxItem)\b/.test(source) && !NOT_IN_A_POPUP.includes(file);
      // The account menus share the class RoleMenu exports.
      if (hasItems && !/\bpopup-item\b|import \{ MENU_ITEM \}/.test(source)) without.push(file);
    }
    expect(without).toEqual([]);
  });

  it('scrolls when the screen is too low for it, instead of drawing past its edge', async () => {
    const app = await readFile(join(src, 'styles', 'app.css'), 'utf8');
    expect(app).toMatch(/@utility popup \{[^}]*overflow-y: auto;/);
  });

  it('has an edge that shows on the page and on a dialog', async () => {
    const [tokens, app] = await Promise.all(
      ['tokens.css', 'app.css'].map((file) => readFile(join(src, 'styles', file), 'utf8')),
    );
    const edge = /@utility popup \{[^}]*border: 1px solid var\(--color-([\w-]+)\)/.exec(
      app ?? '',
    )?.[1];
    const colour = (name: string | undefined) =>
      new RegExp(`--color-${name}: (#[0-9a-f]{6});`).exec(tokens ?? '')?.[1] ?? '#000000';
    for (const behind of ['ground', 'chrome', 'surface']) {
      expect(contrast(colour(edge), colour(behind)), behind).toBeGreaterThanOrEqual(3);
    }
  });
});
