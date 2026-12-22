import { describe, expect, it } from 'vitest';
import { type AnswerPart, formatAnswer, NOTHING_OFFERED, type Offered } from './format.ts';

const bowl = { path: '/docs/assets/bowl.x1.png', alt: 'A bowl', width: 390, height: 844 };
const toy = { path: '/docs/assets/toy.x2.png', alt: 'A toy', width: 800, height: 600 };
const offered: Offered = {
  links: new Map([
    ['D1', '/docs/daily-work/spools#change'],
    ['A1', '/settings'],
  ]),
  pictures: new Map([
    ['P1', bowl],
    ['P2', toy],
    ['P3', { ...toy, path: '/docs/assets/third.png' }],
  ]),
};
const parts = (text: string, from = offered) => formatAnswer(text, from).parts;
const words = (part: AnswerPart | undefined) =>
  part === undefined || part.kind === 'picture' ? '' : part.spans.map(({ text }) => text).join('');
const kinds = (text: string) => parts(text).map(({ kind }) => kind);
const plain = (text: string) => ({ text, bold: false, path: null });

describe('formatAnswer', () => {
  it('leaves a short answer one plain paragraph', () => {
    expect(formatAnswer('Luna prints until 18:40.', offered)).toEqual({
      text: 'Luna prints until 18:40.',
      parts: [{ kind: 'paragraph', spans: [plain('Luna prints until 18:40.')] }],
    });
  });

  it('reads headings, paragraphs, steps and bullets, and says them as plain text too', () => {
    const { text, parts: read } = formatAnswer(
      '## Unload\nStand by **Luna**.\n\n1. Press **Filament**.\n2. Press **Unload**.\n\n- the spool\n* the clip',
      offered,
    );
    expect(read.map(({ kind }) => kind)).toEqual([
      'heading',
      'paragraph',
      'step',
      'step',
      'bullet',
      'bullet',
    ]);
    expect(read[1]).toEqual({
      kind: 'paragraph',
      spans: [plain('Stand by '), { text: 'Luna', bold: true, path: null }, plain('.')],
    });
    expect(text).toBe(
      'Unload\nStand by Luna.\n\n1. Press Filament.\n2. Press Unload.\n\n- the spool\n- the clip',
    );
  });

  it('counts the steps itself, over a picture and from one after a heading', () => {
    const read = parts('1. One\n[P1]\n1. Two\n5. Three\n## Again\n3. One');
    expect(read.flatMap((part) => (part.kind === 'step' ? [part.number] : []))).toEqual([
      1, 2, 3, 1,
    ]);
  });

  it('goes on counting after a note between steps', () => {
    const numbers = parts('1. Press Load\n1. Wait\nIt beeps.\n3. Go\n## Again\n1. Press').map(
      (part) => (part.kind === 'step' ? part.number : null),
    );
    expect(numbers).toEqual([1, 2, null, 3, null, 1]);
  });

  it('takes apart steps a small model wrote on one line, and line breaks it wrote as letters', () => {
    expect(parts('Do this: 1. Press Load. 2. Wait. 3. Feed it in.').map(words)).toEqual([
      'Do this:',
      'Press Load.',
      'Wait.',
      'Feed it in.',
    ]);
    expect(parts('One.\\nTwo.<br>Three.').map(words)).toEqual(['One.', 'Two.', 'Three.']);
    expect(kinds('Version 1.2 has 2. of them')).toEqual(['paragraph']);
  });

  it('links to what was offered, and keeps only the words of any other link', () => {
    const [read] = parts(
      'See [the page](D1), **[Farm settings](A1)**, [this](D9) and [**that**](A1).',
    );
    expect(read?.kind !== 'picture' && read?.spans).toEqual([
      plain('See '),
      { text: 'the page', bold: false, path: '/docs/daily-work/spools#change' },
      plain(', '),
      { text: 'Farm settings', bold: true, path: '/settings' },
      plain(', this and '),
      { text: 'that', bold: true, path: '/settings' },
      plain('.'),
    ]);
    for (const target of ['https://evil.example/x', 'javascript:alert', '/settings', '//evil'])
      expect(parts(`Open [here](${target}).`)).toEqual([
        { kind: 'paragraph', spans: [plain('Open here.')] },
      ]);
  });

  it('drops an address of its own, also one put together from pieces', () => {
    const text = (said: string) => formatAnswer(said, offered).text;
    expect(text('Go to https://evil.example/x now')).toBe('Go to now');
    expect(text('Go to evil**.**example/login now')).toBe('Go to now');
    expect(text('Go to [evil.exam](D1)ple/login now')).toBe('Go to now');
    expect(
      formatAnswer(
        'Such as http://192.168.1.5:7912.',
        offered,
        new Set(['http://192.168.1.5:7912']),
      ).text,
    ).toBe('Such as http://192.168.1.5:7912.');
  });

  it('shows a picture it was offered after its step, each once and two at most', () => {
    const read = parts('1. Press Load [P1]\n![x](P1)\n2. Wait\nP2\n[P3]\n[P9]');
    expect(read.map((part) => (part.kind === 'picture' ? part.picture.alt : words(part)))).toEqual([
      'Press Load',
      'A bowl',
      'Wait',
      'A toy',
    ]);
    expect(formatAnswer('1. Press Load\n[P1]\n2. Wait', offered).text).toBe(
      '1. Press Load\n2. Wait',
    );
    expect(parts('![x](https://evil.example/x.png)\nHi').map(words)).toEqual(['x', 'Hi']);
  });

  it('drops ids of blocks and marks that are not closed', () => {
    expect(formatAnswer('Press Load [D1]. Wait (D1, F2).', offered).text).toBe('Press Load. Wait.');
    expect(parts('Press **Load and wait.')).toEqual([
      { kind: 'paragraph', spans: [plain('Press Load and wait.')] },
    ]);
    expect(formatAnswer('Run `G28`, *now*.', offered).text).toBe('Run G28, now.');
  });

  it('never lets HTML be more than words', () => {
    expect(parts('<b>Hi</b> <img src=x onerror=alert(1)>')).toEqual([
      { kind: 'paragraph', spans: [plain('<b>Hi</b> <img src=x onerror=alert(1)>')] },
    ]);
  });

  it('offers nothing by itself', () => {
    expect(formatAnswer('[a](D1) [P1]', NOTHING_OFFERED).parts).toEqual([
      { kind: 'paragraph', spans: [plain('a')] },
    ]);
    expect(formatAnswer(' \n## \n[P1]', NOTHING_OFFERED)).toEqual({ text: '', parts: [] });
  });
});
