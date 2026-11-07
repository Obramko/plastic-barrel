import { describe, expect, it } from 'vitest';
import {
  allInOne,
  cardRows,
  confirmProducts,
  eachOwn,
  type FilePart,
  initialProducts,
  loose,
  movePart,
  nameProducts,
  type Product,
  renameCard,
  setQuantity,
} from './linkProducts.ts';

const handle: FilePart = { key: 'p:handle', name: 'Wand handle', count: 10, partId: 'handle' };
const shell: FilePart = { key: 'g:mouse', name: 'Mouse shell', count: 8, partId: null };
const ear: FilePart = { key: 'g:ear', name: 'Mouse ear', count: 16, partId: null };
const bell: FilePart = { key: 'g:bell', name: 'Cat bell', count: 4, partId: null };
const wand: Product = {
  id: 'wand',
  name: 'Cat wand',
  lines: [{ partId: 'handle', quantity: 1 }],
};
const gift: Product = {
  id: 'gift',
  name: 'Gift set',
  lines: [
    { partId: 'handle', quantity: 1 },
    { partId: 'clip', quantity: 2 },
  ],
};
const names = new Map([
  ['handle', 'Wand handle'],
  ['clip', 'Feather clip'],
]);

describe('initialProducts', () => {
  it('finds the product of a known part', () => {
    const draft = initialProducts([handle], [gift, wand]);
    expect(draft.cards.map((card) => card.name)).toEqual(['Gift set']);
  });

  it('starts with one empty card when no part has a product', () => {
    const draft = initialProducts([shell, ear], [wand]);
    expect(draft.cards).toEqual([{ key: 'card-1', name: '' }]);
    expect(loose(draft, [shell, ear], [wand]).map((part) => part.key)).toEqual([
      'g:mouse',
      'g:ear',
    ]);
  });

  it('leaves a new part out of a found product', () => {
    const parts = [handle, bell];
    const draft = initialProducts(parts, [wand]);
    expect(loose(draft, parts, [wand]).map((part) => part.key)).toEqual(['g:bell']);
  });
});

describe('a card', () => {
  const parts = [shell, ear, bell];

  it('takes the loose parts when it gets its first name', () => {
    const draft = renameCard(initialProducts(parts, []), 'card-1', 'Laser mouse', parts, []);
    expect(cardRows(draft, draft.cards[0], parts, []).map((row) => row.quantity)).toEqual([
      2, 4, 1,
    ]);
    expect(loose(draft, parts, [])).toEqual([]);
  });

  it('leaves the parts loose for a person who only names a product', () => {
    const draft = renameCard(initialProducts(parts, []), 'card-1', 'Cat wand', parts, [], false);
    expect(loose(draft, parts, [])).toHaveLength(3);
    expect(confirmProducts(draft, parts, [])).toEqual([]);
  });

  it('lets them go when its name is cleared', () => {
    const named = renameCard(initialProducts(parts, []), 'card-1', 'Laser mouse', parts, []);
    const cleared = renameCard(named, 'card-1', '', parts, []);
    expect(loose(cleared, parts, [])).toHaveLength(3);
  });

  it('counts its quantities from the file, unless a person set them', () => {
    const two = [shell, ear];
    const named = renameCard(initialProducts(two, []), 'card-1', 'Laser mouse', two, []);
    const rows = (draft: typeof named) =>
      cardRows(draft, draft.cards[0], two, []).map((row) => row.quantity);
    expect(rows(named)).toEqual([1, 2]);
    expect(rows(setQuantity(named, 'g:ear', 3))).toEqual([1, 3]);
  });

  it('shows a part already on the product as fixed', () => {
    const draft = initialProducts([handle], [wand]);
    expect(cardRows(draft, draft.cards[0], [handle], [wand])).toEqual([
      expect.objectContaining({ key: 'p:handle', onProduct: true }),
    ]);
  });
});

describe('moving parts', () => {
  const parts = [shell, ear, bell];
  const named = renameCard(initialProducts(parts, []), 'card-1', 'Laser mouse', parts, []);

  it('makes a new card for a part and drops an empty one', () => {
    const moved = movePart(named, 'g:bell', 'new', parts);
    expect(moved.cards).toHaveLength(2);
    expect(moved.cards[1]?.name).toBe('Cat bell');
    const back = movePart(moved, 'g:bell', 'card-1', parts);
    expect(back.cards).toHaveLength(1);
  });

  it('takes a part out of every product', () => {
    expect(loose(movePart(named, 'g:bell', null, parts), parts, [])).toEqual([bell]);
  });

  it('gives each part a product of its own and joins them again', () => {
    const own = eachOwn(named, parts, []);
    expect(own.cards.map((card) => card.name)).toEqual(['Mouse shell', 'Mouse ear', 'Cat bell']);
    const one = allInOne(own, parts, []);
    expect(one.cards).toHaveLength(1);
    expect(loose(one, parts, [])).toEqual([]);
  });
});

describe('confirmProducts', () => {
  it('makes a new product with its lines', () => {
    const parts = [shell, ear];
    const draft = renameCard(initialProducts(parts, []), 'card-1', ' Laser mouse ', parts, []);
    expect(confirmProducts(draft, parts, [])).toEqual([
      {
        product: { name: 'Laser mouse' },
        lines: [
          { part: { newPart: 'Mouse shell' }, quantity: 1 },
          { part: { newPart: 'Mouse ear' }, quantity: 2 },
        ],
      },
    ]);
  });

  it('adds only the lines an existing product lacks', () => {
    const parts = [handle, bell];
    const found = initialProducts(parts, [wand]);
    expect(confirmProducts(found, parts, [wand])).toEqual([]);
    expect(confirmProducts(movePart(found, 'g:bell', 'card-1', parts), parts, [wand])).toEqual([
      { product: { id: 'wand' }, lines: [{ part: { newPart: 'Cat bell' }, quantity: 1 }] },
    ]);
  });

  it('makes no product of a found one renamed away from its parts', () => {
    const found = initialProducts([handle], [wand]);
    const renamed = renameCard(found, 'card-1', 'Cat toy', [handle], [wand]);
    expect(confirmProducts(renamed, [handle], [wand])).toEqual([]);
  });

  it('skips a card without a name', () => {
    expect(confirmProducts(initialProducts([shell], []), [shell], [])).toEqual([]);
  });
});

describe('nameProducts', () => {
  it('gives the proposals the products with their whole BOM', () => {
    const draft = initialProducts([handle], [gift]);
    expect(nameProducts(draft, [handle], [gift], names)).toEqual([
      {
        name: 'Gift set',
        lines: [
          { name: 'Wand handle', quantity: 1 },
          { name: 'Feather clip', quantity: 2 },
        ],
      },
    ]);
  });

  it('counts the parts placed in a new product', () => {
    const parts = [shell, ear];
    const draft = renameCard(initialProducts(parts, []), 'card-1', 'Laser mouse', parts, []);
    expect(nameProducts(draft, parts, [], names)).toEqual([
      {
        name: 'Laser mouse',
        lines: [
          { name: 'Mouse shell', quantity: 1 },
          { name: 'Mouse ear', quantity: 2 },
        ],
      },
    ]);
  });
});
