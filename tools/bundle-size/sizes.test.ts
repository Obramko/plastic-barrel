import { describe, expect, it } from 'vitest';
import { type Manifest, pageSizes } from './sizes.ts';

const manifest: Manifest = {
  'index.html': {
    file: 'assets/index-whiskers.js',
    imports: ['_react-luna.js', '_aria-socks.js'],
    dynamicImports: ['src/pages/FarmPage.tsx'],
  },
  'src/pages/FarmPage.tsx': {
    file: 'assets/FarmPage-mittens.js',
    imports: ['_aria-socks.js', '_tiles-tiger.js'],
  },
  '_react-luna.js': { file: 'assets/react-luna.js' },
  '_aria-socks.js': { file: 'assets/aria-socks.js' },
  '_tiles-tiger.js': { file: 'assets/tiles-tiger.js', imports: ['_react-luna.js'] },
};

const sizes: Record<string, number> = {
  'assets/index-whiskers.js': 10_000,
  'assets/FarmPage-mittens.js': 20_000,
  'assets/react-luna.js': 100_000,
  'assets/aria-socks.js': 50_000,
  'assets/tiles-tiger.js': 5_040,
};

function sizeOf(file: string): number {
  const size = sizes[file];
  if (size === undefined) throw new Error(`no size for ${file}`);
  return size;
}

describe('pageSizes', () => {
  it('adds up the files a page reaches through static imports', () => {
    const [farm] = pageSizes(
      manifest,
      { farm: { modules: ['src/pages/FarmPage.tsx'], maxKB: 200 } },
      sizeOf,
    );
    expect(farm).toMatchObject({ name: 'farm', kB: 175, files: 4, missing: [] });
  });

  it('counts a file shared by two modules of one page once', () => {
    const [farm] = pageSizes(
      manifest,
      { farm: { modules: ['index.html', 'src/pages/FarmPage.tsx'], maxKB: 200 } },
      sizeOf,
    );
    expect(farm).toMatchObject({ kB: 185, files: 5 });
  });

  it('does not follow dynamic imports', () => {
    const [signIn] = pageSizes(
      manifest,
      { 'sign-in': { modules: ['index.html'], maxKB: 200 } },
      sizeOf,
    );
    expect(signIn).toMatchObject({ kB: 160, files: 3 });
  });

  it('reports a module the build does not have', () => {
    const [whiskers] = pageSizes(
      manifest,
      { whiskers: { modules: ['index.html', 'src/pages/WhiskersPage.tsx'], maxKB: 200 } },
      sizeOf,
    );
    expect(whiskers).toMatchObject({ kB: 160, files: 3, missing: ['src/pages/WhiskersPage.tsx'] });
  });

  it('compares each page with its budget', () => {
    const pages = pageSizes(
      manifest,
      {
        'sign-in': { modules: ['index.html'], maxKB: 150 },
        tiles: { modules: ['_tiles-tiger.js'], maxKB: 120 },
      },
      sizeOf,
    );
    expect(pages).toEqual([
      { name: 'sign-in', kB: 160, files: 3, maxKB: 150, missing: [] },
      { name: 'tiles', kB: 105, files: 2, maxKB: 120, missing: [] },
    ]);
  });

  it('adds the messages of the language for every chunk of the page that loads some', () => {
    const parts = {
      'assets/index-whiskers.js': {
        en: 'assets/messages-en-a.json',
        uk: 'assets/messages-uk-a.json',
      },
      'assets/FarmPage-mittens.js': {
        en: 'assets/messages-en-b.json',
        uk: 'assets/messages-uk-b.json',
      },
    };
    const messageSizes: Record<string, number> = {
      'assets/messages-en-a.json': 1_000,
      'assets/messages-uk-a.json': 2_000,
      'assets/messages-en-b.json': 3_000,
      'assets/messages-uk-b.json': 4_000,
    };
    const sized = (file: string) => messageSizes[file] ?? sizeOf(file);
    const budget = { 'sign-in': { modules: ['index.html'], maxKB: 200 } };
    expect(pageSizes(manifest, budget, sized, { parts, locale: 'uk' })[0]).toMatchObject({
      kB: 162,
      files: 4,
    });
    expect(pageSizes(manifest, budget, sized, { parts, locale: 'en' })[0]).toMatchObject({
      kB: 161,
      files: 4,
    });
    const farm = { farm: { modules: ['index.html', 'src/pages/FarmPage.tsx'], maxKB: 200 } };
    expect(pageSizes(manifest, farm, sized, { parts, locale: 'uk' })[0]).toMatchObject({
      kB: 191,
      files: 7,
    });
  });

  it('rounds each size to one decimal', () => {
    const [tiles] = pageSizes(
      manifest,
      { tiles: { modules: ['_tiles-tiger.js'], maxKB: 120 } },
      (file) => (file === 'assets/tiles-tiger.js' ? 5_049 : sizeOf(file)),
    );
    expect(tiles?.kB).toBe(105);
    const [luna] = pageSizes(
      manifest,
      { luna: { modules: ['_react-luna.js'], maxKB: 120 } },
      () => 1_260,
    );
    expect(luna?.kB).toBe(1.3);
  });
});
