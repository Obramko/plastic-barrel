import { describe, expect, it } from 'vitest';
import { checkFiles, findRawColours, tokenColours } from './check.ts';

const colours = (text: string) => findRawColours(text).map((found) => found.colour);

describe('findRawColours', () => {
  it('finds hex colours of every length, with their lines', () => {
    expect(findRawColours("a\nconst x = '#FFF';\nfill=\"#d9b064\" stroke='#00000000'")).toEqual([
      { line: 2, colour: '#fff' },
      { line: 3, colour: '#d9b064' },
      { line: 3, colour: '#00000000' },
    ]);
  });

  it('leaves fragments, ids and lengths no colour has alone', () => {
    expect(colours('href="#main" href="#top" `#12` #12345 #1234567 &#123;')).toEqual([]);
  });

  it('finds colour functions, inside Tailwind brackets too', () => {
    expect(colours('rgb(0 0 0 / 0.4) oklch(0.7 0.1 80) parseColor("hsb(0, 0%, 50%)")')).toEqual([
      'rgb(0 0 0 / 0.4)',
      'oklch(0.7 0.1 80)',
      'hsb(0, 0%, 50%)',
    ]);
    expect(colours('shadow-[0_0_0_1px_rgb(0_0_0/0.6)]')).toEqual(['rgb(0_0_0/0.6)']);
  });

  it("finds Tailwind's default palette, which the tokens remove", () => {
    expect(colours('"size-5 border-white hover:bg-red-500 text-slate-400/50"')).toEqual([
      'border-white',
      'bg-red-500',
      'text-slate-400',
    ]);
  });

  it('leaves the classes the tokens make', () => {
    expect(colours('"text-err border-rule bg-surface-hover fill-brass text-body"')).toEqual([]);
  });

  it('finds named colours in attributes, styles and CSS', () => {
    expect(colours('<rect fill="white" />')).toEqual(['white']);
    expect(colours("style={{ color: 'red' }}")).toEqual(['red']);
    expect(colours('  background-color: black;')).toEqual(['black']);
  });

  it('skips comment lines', () => {
    expect(colours('/** `#ffffff` is white. */\n// #000\n * rgb(0 0 0)\n{/* #fff */}')).toEqual([]);
  });
});

describe('tokenColours', () => {
  it('reads the hex colours of the tokens, in lower case', () => {
    expect(tokenColours('--color-ground: #121110;\n--color-a: rgb(0 0 0);\n--b: #FFF;')).toEqual(
      new Set(['#121110']),
    );
  });
});

describe('checkFiles', () => {
  const tokens = new Set(['#121110']);

  it('passes clean files', () => {
    expect(
      checkFiles({ sources: [{ path: 'a.tsx', text: 'text-err' }], copies: [], tokens }, []),
    ).toEqual([]);
  });

  it('reports a raw colour with its place', () => {
    expect(
      checkFiles({ sources: [{ path: 'a.tsx', text: '\n"#fff"' }], copies: [], tokens }, []),
    ).toEqual(['a.tsx:2: raw colour #fff; use a token']);
  });

  it('lets a listed exception through, only in its file and only that colour', () => {
    const exception = { file: 'a.tsx', colours: ['#fff'], why: 'a test' };
    const sources = [
      { path: 'a.tsx', text: '"#fff" "#000"' },
      { path: 'b.tsx', text: '"#fff"' },
    ];
    expect(checkFiles({ sources, copies: [], tokens }, [exception])).toEqual([
      'a.tsx:1: raw colour #000; use a token',
      'b.tsx:1: raw colour #fff; use a token',
    ]);
  });

  it('reports an exception nothing needs any more', () => {
    const exception = { file: 'a.tsx', colours: ['#fff'], why: 'a test' };
    expect(
      checkFiles({ sources: [{ path: 'a.tsx', text: '' }], copies: [], tokens }, [exception]),
    ).toEqual(['a.tsx: the exception for #fff is not used; remove it']);
  });

  it('holds copies to the value of a token', () => {
    const copies = [{ path: 'index.html', text: 'content="#121110"\ncontent="#0d0c0b"' }];
    expect(checkFiles({ sources: [], copies, tokens }, [])).toEqual([
      'index.html:2: #0d0c0b is the value of no token',
    ]);
  });
});
