import { describe, expect, it } from 'vitest';
import type { BomLine, Order } from './model.ts';
import {
  madeQuantity,
  orderAccepts,
  orderComplete,
  orderDemand,
  orderNeeds,
  slotColourCheck,
} from './order-needs.ts';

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
  const world = {
    namedFilaments: new Map([['black', ['f-black']]]),
    filaments: null,
    deltaE: 5,
    effects: new Map(),
  };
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
              effects: null,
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

describe('slotColourCheck', () => {
  const world = () => ({
    namedFilaments: new Map([
      ['black', ['f-black', 'f-black-matte']],
      ['pink', ['f-pink']],
    ]),
    filaments: null,
    deltaE: 5,
    effects: new Map([['f-black-matte', 'matte']]),
  });
  const names: Record<string, string> = {
    'f-black': 'black',
    'f-black-matte': 'black',
    'f-pink': 'pink',
  };
  const namedOf = (id: string) => names[id] ?? null;
  const rule = (roleId: string, colour: string, effects: string[] | null = null) => ({
    roleId,
    materials: null,
    mode: 'named' as const,
    values: [colour],
    effects,
  });
  // A clip prints its body on slot 0 and its tip on slot 1.
  const roles = [
    { partId: 'clip', roleId: 'body', slot: 0 },
    { partId: 'clip', roleId: 'tip', slot: 1 },
    { partId: 'handle', roleId: 'grip', slot: 0 },
  ];
  const clips = (id: string, body: string, tip: string): Order =>
    wands(
      {},
      {
        id,
        parts: [{ partId: 'clip', margin: null, rules: [rule('body', body), rule('tip', tip)] }],
      },
    );

  it('takes the filaments the rules name for the roles of the slot, and judges no other slot', () => {
    const check = slotColourCheck({
      slot: 0,
      roles,
      allocation: [{ orderId: 'a', partId: 'clip' }],
      orders: [clips('a', 'black', 'pink')],
      world,
      namedOf,
    });
    expect(check?.('f-black')).toBe(true);
    expect(check?.('f-black-matte')).toBe(true);
    expect(check?.('f-pink')).toBe(false);
  });

  it('takes only filaments of the effects a rule asks for', () => {
    const matte = wands(
      {},
      {
        id: 'a',
        parts: [{ partId: 'clip', margin: null, rules: [rule('body', 'black', ['matte'])] }],
      },
    );
    const check = slotColourCheck({
      slot: 0,
      roles,
      allocation: [{ orderId: 'a', partId: 'clip' }],
      orders: [matte],
      world,
      namedOf,
    });
    expect(check?.('f-black-matte')).toBe(true);
    expect(check?.('f-black')).toBe(false);
  });

  it('needs every order of the print to take the filament', () => {
    const check = slotColourCheck({
      slot: 1,
      roles,
      allocation: [
        { orderId: 'a', partId: 'clip' },
        { orderId: 'b', partId: 'clip' },
      ],
      orders: [clips('a', 'black', 'pink'), clips('b', 'black', 'black')],
      world,
      namedOf,
    });
    expect(check?.('f-pink')).toBe(false);
    expect(check?.('f-black')).toBe(false);
  });

  it('is null when no rule names a role of the slot', () => {
    const input = {
      roles,
      orders: [clips('a', 'black', 'pink')],
      world,
      namedOf,
    };
    // The handle has no rule, and a line for no order has none either.
    expect(
      slotColourCheck({
        ...input,
        slot: 0,
        allocation: [
          { orderId: 'a', partId: 'handle' },
          { orderId: null, partId: 'clip' },
        ],
      }),
    ).toBeNull();
    expect(
      slotColourCheck({
        ...input,
        slot: 2,
        allocation: [{ orderId: 'a', partId: 'clip' }],
      }),
    ).toBeNull();
  });
});

describe('madeQuantity', () => {
  const made = (order: Order) => madeQuantity({ ...order, needs: orderNeeds(order, BOM) });

  it('counts the whole kits the least made part covers', () => {
    expect(made(wands({ clip: 12, handle: 3 }))).toBe(3);
    expect(made(wands({ clip: 5, handle: 10 }))).toBe(2);
    expect(made(wands({}))).toBe(0);
  });

  it('does not count the spare parts on top', () => {
    expect(made(wands({ clip: 22, handle: 11 }))).toBe(10);
  });
});
