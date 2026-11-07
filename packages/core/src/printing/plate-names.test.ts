import { describe, expect, it } from 'vitest';
import { bomQuantities, plateNameDetails, plateNameProposals } from './plate-names.ts';

const handle = { name: 'Wand handle', count: 10 };
const shell = { name: 'Mouse shell', count: 8 };
const ear = { name: 'Mouse ear', count: 16 };
const bell = { name: 'Cat bell', count: 4 };
const wand = {
  name: 'Cat wand',
  lines: [
    { name: 'Wand handle', quantity: 1 },
    { name: 'Feather clip', quantity: 2 },
  ],
};
const mouse = {
  name: 'Laser mouse',
  lines: [
    { name: 'Mouse shell', quantity: 1 },
    { name: 'Mouse ear', quantity: 2 },
  ],
};
const catBell = { name: 'Cat bell', lines: [{ name: 'Cat bell', quantity: 1 }] };
const names = (parts: (typeof handle)[], products: (typeof wand)[]) =>
  plateNameProposals(parts, products, 'kit').map(({ kind, name }) => [kind, name]);

describe('bomQuantities', () => {
  it('reduces the counts of a file to one product', () => {
    expect(bomQuantities([8, 16])).toEqual([1, 2]);
    expect(bomQuantities([6, 4])).toEqual([3, 2]);
    expect(bomQuantities([7])).toEqual([1]);
  });
});

describe('plateNameProposals', () => {
  it('names a part of a larger product by the product and the part', () => {
    expect(names([handle], [wand])).toEqual([
      ['product_parts', 'Cat wand – Wand handle x10'],
      ['parts', 'Wand handle x10'],
    ]);
  });

  it('offers a kit when the counts give whole products', () => {
    expect(names([shell, ear], [mouse])).toEqual([
      ['kit', 'Laser mouse – kit x8'],
      ['product_parts', 'Laser mouse – Mouse shell x8, Mouse ear x16'],
      ['parts', 'Mouse shell x8, Mouse ear x16'],
    ]);
  });

  it('offers no kit when the counts give no whole products', () => {
    expect(names([shell, { ...ear, count: 15 }], [mouse]).map(([kind]) => kind)).toEqual([
      'product_parts',
      'parts',
    ]);
  });

  it('does not repeat a product called like its only part', () => {
    expect(names([bell], [catBell])).toEqual([['parts', 'Cat bell x4']]);
  });

  it('counts products when the file makes several', () => {
    expect(names([shell, ear, bell], [mouse, catBell])).toEqual([
      ['products', 'Laser mouse x8, Cat bell x4'],
      ['parts', 'Mouse shell x8, Mouse ear x16, Cat bell x4'],
    ]);
  });

  it('keeps a part outside the whole products under its own name', () => {
    expect(names([handle, shell, ear], [wand, mouse])[0]).toEqual([
      'products',
      'Wand handle x10, Laser mouse x8',
    ]);
  });

  it('names the parts alone without a product', () => {
    expect(names([handle], [])).toEqual([['parts', 'Wand handle x10']]);
    expect(names([], [])).toEqual([]);
  });
});

describe('plateNameDetails', () => {
  it('adds the details after the name', () => {
    expect(plateNameDetails('Wand handle x10', ['Cat Tower 0.4', 'PLA'])).toBe(
      'Wand handle x10 – Cat Tower 0.4, PLA',
    );
  });

  it('does not repeat what the name or an earlier detail holds', () => {
    expect(plateNameDetails('Wand handle x10', ['Cat Tower', 'Cat Tower 0.4', '0.4'])).toBe(
      'Wand handle x10 – Cat Tower, Cat Tower 0.4',
    );
    expect(plateNameDetails('PLA handles', ['pla'])).toBe('PLA handles');
  });

  it('leaves the name alone without details', () => {
    expect(plateNameDetails('Wand handle x10', [])).toBe('Wand handle x10');
  });
});
