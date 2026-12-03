import { describe, expect, it } from 'vitest';
import type { BomLine, Order } from './model.ts';
import { orderAccepts, orderComplete, orderDemand, orderNeeds } from './order-needs.ts';

const BOM: BomLine[] = [
  { partId: 'clip', quantity: 2, margin: { kind: 'percent', value: 10 } },
  { partId: 'handle', quantity: 1, margin: null },
];

function wands(made: Record<string, number>, overrides: Partial<Order> = {}): Order {
  return {
    id: 'wands',
    name: 'Cat wands',
    deadline: null,
    customerId: null,
    target: { kind: 'product', productId: 'wand', kits: 10 },
    state: 'active',
    parts: [{ partId: 'handle', margin: { kind: 'count', value: 1 }, rules: [] }],
    made,
    createdAt: new Date('2026-11-20T10:00:00Z'),
    ...overrides,
  };
}

describe('orderNeeds', () => {
  it('needs the kits times the BOM quantity with the margin over the whole order', () => {
    expect(orderNeeds(wands({ clip: 12 }), BOM)).toEqual([
      { partId: 'clip', required: 20, margin: 2, made: 12, printing: 0, left: 10 },
      { partId: 'handle', required: 10, margin: 1, made: 0, printing: 0, left: 11 },
    ]);
  });

  it('subtracts what prints from what is left, but is not complete before it is made', () => {
    const handles = wands(
      { handle: 22 },
      {
        target: { kind: 'part', partId: 'handle', count: 40 },
        parts: [{ partId: 'handle', margin: null, rules: [] }],
        printing: { handle: 4 },
      },
    );
    expect(orderNeeds(handles, BOM)).toEqual([
      { partId: 'handle', required: 40, margin: 0, made: 22, printing: 4, left: 14 },
    ]);
    const lastPrinting = { ...handles, made: { handle: 36 } };
    expect(orderNeeds(lastPrinting, BOM)[0]?.left).toBe(0);
    expect(orderComplete(lastPrinting, BOM)).toBe(false);
  });

  it('needs the count of a part order with its own margin', () => {
    const mice = wands(
      { mouse: 9 },
      {
        target: { kind: 'part', partId: 'mouse', count: 5 },
        parts: [{ partId: 'mouse', margin: { kind: 'percent', value: 20 }, rules: [] }],
      },
    );
    expect(orderNeeds(mice, [])).toEqual([
      { partId: 'mouse', required: 5, margin: 1, made: 9, printing: 0, left: 0 },
    ]);
  });
});

describe('orderDemand', () => {
  it('is what is left of each part while the order is active', () => {
    expect(orderDemand(wands({ clip: 22, handle: 4 }), BOM)).toEqual({ handle: 7 });
    expect(orderDemand(wands({ clip: 1 }, { state: 'paused' }), BOM)).toEqual({});
  });
});

describe('orderComplete', () => {
  it('is true once every part has its need with the margin', () => {
    expect(orderComplete(wands({ clip: 22, handle: 10 }), BOM)).toBe(false);
    expect(orderComplete(wands({ clip: 22, handle: 11 }), BOM)).toBe(true);
  });
});

describe('orderAccepts', () => {
  const world = { namedFilaments: new Map([['black', ['f-black']]]), filaments: null, deltaE: 5 };
  const namedOf = (id: string) => (id === 'f-black' ? 'black' : null);
  const blackClips = wands(
    {},
    {
      parts: [
        {
          partId: 'clip',
          margin: null,
          rules: [
            {
              roleId: 'clip-colour',
              materials: null,
              mode: 'named',
              values: ['black'],
            },
          ],
        },
      ],
    },
  );
  const loaded = (id: string) => ({
    'clip-colour': { kind: 'filaments' as const, filamentIds: [id] },
  });

  it('takes a filament its rule names and refuses another', () => {
    expect(orderAccepts(blackClips, 'clip', loaded('f-black'), world, namedOf)).toBe(true);
    expect(orderAccepts(blackClips, 'clip', loaded('f-pink'), world, namedOf)).toBe(false);
  });

  it('takes anything for a part without rules', () => {
    expect(orderAccepts(blackClips, 'handle', {}, world, namedOf)).toBe(true);
  });
});
