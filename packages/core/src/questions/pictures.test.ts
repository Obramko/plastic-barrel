import { describe, expect, it } from 'vitest';
import { type FarmPicture, picturesFor } from './pictures.ts';

const plate = (name: string, more: Partial<FarmPicture> = {}): FarmPicture => ({
  path: `/api/${name}`,
  about: `the plate "${name}"`,
  alt: name,
  names: [name],
  ...more,
});
const alts = (made: FarmPicture[]) => made.map(({ alt }) => alt);

const facts = [
  '- Luna (Attic): printing; prints "Wand handles"; ends today 18:40\n- Tiger (Attic): printing; prints "Feather clips"',
  '- plate "Laser mouse shell": prints 2 × Mouse shell',
];

describe('picturesFor', () => {
  it('offers only what the facts name, by whole words', () => {
    const things = [plate('Wand handles'), plate('Scratching post'), plate('Mouse she')];
    expect(alts(picturesFor(things, facts, ''))).toEqual(['Wand handles']);
  });

  it('puts what stands on the lines the question asks about first, and cuts the rest', () => {
    const things = [plate('Wand handles'), plate('Feather clips'), plate('Laser mouse shell')];
    expect(alts(picturesFor(things, facts, 'What does Tiger print?'))[0]).toBe('Feather clips');
    expect(alts(picturesFor(things, facts, 'What does Tiger print?', 1))).toEqual([
      'Feather clips',
    ]);
  });

  it('wants all names of a thing on one line, so that a print stays with its printer', () => {
    const old = (printer: string) =>
      plate('Wand handles', {
        alt: `v1 on ${printer}`,
        path: printer,
        names: [printer, 'Wand handles'],
      });
    expect(alts(picturesFor([old('Luna'), old('Tiger')], facts, ''))).toEqual(['v1 on Luna']);
  });

  it('offers one picture once', () => {
    expect(picturesFor([plate('Wand handles'), plate('Wand handles')], facts, '')).toHaveLength(1);
  });

  it('takes a name as it is, whatever signs it holds', () => {
    const things = [plate('Clip (x4) +1')];
    expect(picturesFor(things, ['- plate "Clip (x4) +1": prints 4'], '')).toHaveLength(1);
  });
});
