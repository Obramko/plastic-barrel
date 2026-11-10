import { describe, expect, it } from 'vitest';
import type { ColourRule, LotFilament } from './colour-rules.ts';
import type { Batch, Order, OrderPart } from './model.ts';
import {
  allocateRun,
  applyChanges,
  type BookChange,
  type BookLot,
  BookRuleError,
  cancelOrder,
  changeOrder,
  closeBatch,
  have,
  land,
  type OrderBook,
  releaseRefused,
  remaining,
  settleBook,
} from './order-book.ts';

const NOW = new Date('2026-11-04T10:00:00Z');
const BLACK = 'black';
const PINK = 'pink';
const FILAMENTS = [
  { id: 'f-black', material: 'PLA', colourHex: '#111111' },
  { id: 'f-black2', material: 'PLA', colourHex: '#121212' },
  { id: 'f-pink', material: 'PLA', colourHex: '#ff88aa' },
  { id: 'f-black-petg', material: 'PETG', colourHex: '#111111' },
].map((f) => ({ ...f, name: f.id, vendor: null, multiColourHexes: null, multiColourKind: null }));
const NAMED: Record<string, string> = {
  'f-black': BLACK,
  'f-black2': BLACK,
  'f-pink': PINK,
  'f-black-petg': BLACK,
};

const one = (id: string): LotFilament => ({ kind: 'filaments', filamentIds: [id] });
const blackRule = (overrides: Partial<ColourRule> = {}): ColourRule => ({
  roleId: 'handle-c',
  materials: ['PLA'],
  mode: 'named',
  values: [BLACK],
  mixing: false,
  ...overrides,
});

function order(id: string, overrides: Partial<Order> = {}): Order {
  return {
    id,
    name: id,
    queueId: 'main',
    priority: 1,
    deadline: null,
    customerId: null,
    target: { kind: 'product', productId: 'wand', kits: 250 },
    batchSize: 100,
    state: 'active',
    parts: [],
    createdAt: new Date('2026-11-01T10:00:00Z'),
    ...overrides,
  };
}

function book(orders: Order[], lots: BookLot[] = [], batches: Batch[] = []): OrderBook {
  return {
    orders,
    batches,
    lots,
    queuePriority: { main: 1, rush: 0 },
    bom: {
      wand: [
        { partId: 'handle', quantity: 1, margin: null },
        { partId: 'clipA', quantity: 1, margin: { kind: 'percent', value: 10 } },
        { partId: 'clipB', quantity: 1, margin: null },
      ],
      post: [{ partId: 'base', quantity: 1, margin: null }],
    },
    world: () => ({
      namedFilaments: new Map([
        [BLACK, ['f-black', 'f-black2', 'f-black-petg']],
        [PINK, ['f-pink']],
      ]),
      filaments: FILAMENTS,
      deltaE: 5,
    }),
    namedOf: (id) => NAMED[id] ?? null,
    stock: 'on',
    lastBatchNumber: {},
  };
}

/** Settles and applies, as the store does after every write. */
function settled(start: OrderBook, running = new Map<string, Record<string, number>>()): OrderBook {
  return applyChanges(start, settleBook(start, running, NOW));
}

function lot(partId: string, count: number, overrides: Partial<BookLot> = {}): BookLot {
  return {
    partId,
    batchId: null,
    count,
    filaments: { [`${partId}-c`]: one('f-black') },
    ...overrides,
  };
}

/** Lands `count` parts of `partId` on a batch and settles. */
function deliver(
  b: OrderBook,
  batchId: string | null,
  partId: string,
  count: number,
  filament = 'f-black',
) {
  const landed = applyChanges(
    b,
    land(b, {
      batchId,
      orderId: b.batches.find((x) => x.id === batchId)?.orderId ?? null,
      partId,
      count,
      filaments: { [`${partId}-c`]: one(filament) },
    }),
  );
  return settled(landed);
}

const batchOf = (b: OrderBook, orderId: string, number: number) =>
  b.batches.find((x) => x.orderId === orderId && x.number === number);
const filamentOf = (l: BookLot) => {
  const entry = l.filaments[`${l.partId}-c`];
  return entry?.kind === 'filaments' ? entry.filamentIds.join('+') : (entry?.kind ?? 'unknown');
};
const freeOf = (b: OrderBook, partId: string) =>
  b.lots.filter((l) => l.batchId === null && l.partId === partId).reduce((s, l) => s + l.count, 0);

function fillBatch(b: OrderBook, batch: Batch): OrderBook {
  let current = b;
  for (const part of batch.parts) current = deliver(current, batch.id, part.partId, part.required);
  return current;
}

describe('opening batches', () => {
  it('an order opens its first batch when it is created', () => {
    const b = settled(book([order('wands')]));
    expect(b.batches.map((x) => [x.number, x.quantity, x.state])).toEqual([[1, 100, 'open']]);
    expect(b.batches[0]?.parts).toEqual([
      { partId: 'handle', required: 100, margin: 0 },
      { partId: 'clipA', required: 100, margin: 10 },
      { partId: 'clipB', required: 100, margin: 0 },
    ]);
  });

  it('batch 2 opens while prints still run for batch 1', () => {
    const b = settled(book([order('wands')]));
    const first = batchOf(b, 'wands', 1);
    if (first === undefined) throw new Error('no batch');
    const running = new Map([[first.id, { handle: 100, clipA: 110, clipB: 100 }]]);
    const next = settled(b, running);
    expect(next.batches.map((x) => x.number)).toEqual([1, 2]);
  });

  it('several batches open when long prints cover them', () => {
    let b = settled(book([order('wands')]));
    const covering = new Map<string, Record<string, number>>();
    for (let i = 0; i < 3; i++) {
      for (const batch of b.batches)
        covering.set(batch.id, { handle: 999, clipA: 999, clipB: 999 });
      b = settled(b, covering);
    }
    expect(b.batches.map((x) => x.quantity)).toEqual([100, 100, 50]);
  });

  it('the last batch takes what is left', () => {
    let b = settled(book([order('wands')]));
    for (let i = 0; i < 2; i++) {
      const open = b.batches.filter((x) => x.state === 'open');
      for (const batch of open) b = fillBatch(b, batch);
    }
    expect(b.batches.map((x) => x.quantity)).toEqual([100, 100, 50]);
  });

  it('a paused order takes no free stock and opens no batch', () => {
    const b = settled(book([order('wands', { state: 'paused' })], [lot('handle', 5)]));
    expect(b.batches).toEqual([]);
    expect(freeOf(b, 'handle')).toBe(5);
  });
});

describe('completing and reopening', () => {
  it('a batch completes at its required count, margin or not', () => {
    const b = settled(book([order('wands')]));
    const first = batchOf(b, 'wands', 1);
    if (first === undefined) throw new Error('no batch');
    const done = fillBatch(b, first);
    expect(batchOf(done, 'wands', 1)?.state).toBe('complete');
    expect(remaining(done, new Map(), first.id, 'clipA')).toBe(0);
  });

  it('a reject reopens a complete batch, and a closed batch never reopens', () => {
    let b = settled(book([order('wands')]));
    const first = batchOf(b, 'wands', 1);
    if (first === undefined) throw new Error('no batch');
    b = fillBatch(b, first);
    const handles = b.lots.find((l) => l.batchId === first.id && l.partId === 'handle');
    const rejected = applyChanges(b, [
      {
        kind: 'move',
        from: handles ?? null,
        to: null,
        count: 1,
        reason: 'corrected',
        batchId: first.id,
      },
    ]);
    expect(batchOf(settled(rejected), 'wands', 1)?.state).toBe('open');
    const closed = settled(applyChanges(b, closeBatch(b, first.id, {}, NOW)));
    const stillClosed = applyChanges(closed, [
      {
        kind: 'move',
        from: null,
        to: null,
        count: 0,
        reason: 'corrected',
        batchId: first.id,
      },
    ]);
    expect(batchOf(settled(stillClosed), 'wands', 1)?.state).toBe('closed');
  });
});

describe('free stock', () => {
  it('free stock goes to the higher queue priority, then order priority, then the older order', () => {
    const orders = [
      order('older', { createdAt: new Date('2026-10-01T00:00:00Z') }),
      order('urgent', {
        priority: 1,
        createdAt: new Date('2026-10-05T00:00:00Z'),
        queueId: 'rush',
      }),
      order('low', { priority: 2, createdAt: new Date('2026-09-01T00:00:00Z') }),
    ].map((o) => ({
      ...o,
      target: { kind: 'part' as const, partId: 'handle', count: 5 },
      batchSize: 5,
    }));
    const b = settled(book(orders, [lot('handle', 12)]));
    const held = (orderId: string) => have(b, batchOf(b, orderId, 1)?.id ?? '', 'handle');
    expect([held('urgent'), held('older'), held('low')]).toEqual([5, 5, 2]);
  });

  it('the smallest matching lot is taken first and a batch takes no more than need minus have', () => {
    const o = {
      ...order('wands'),
      target: { kind: 'part' as const, partId: 'handle', count: 3 },
      batchSize: 3,
    };
    const b = settled(
      book(
        [o],
        [lot('handle', 10), lot('handle', 2, { filaments: { 'handle-c': one('f-black2') } })],
      ),
    );
    const held = b.lots.filter((l) => l.batchId !== null);
    expect(held.map((l) => [filamentOf(l), l.count])).toEqual([
      ['f-black2', 2],
      ['f-black', 1],
    ]);
    expect(freeOf(b, 'handle')).toBe(9);
  });

  it('parts going back to free stock join the free lot of the same filaments', () => {
    const o = {
      ...order('wands'),
      target: { kind: 'part' as const, partId: 'handle', count: 3 },
      batchSize: 3,
    };
    const b = settled(book([o], [lot('handle', 5)]));
    const back = applyChanges(b, cancelOrder(b, 'wands'));
    expect(back.lots.filter((l) => l.partId === 'handle').map((l) => [l.batchId, l.count])).toEqual(
      [[null, 5]],
    );
  });
});

describe('landing', () => {
  it('parts landing on a closed batch go to the next open batch that accepts them', () => {
    let b = settled(book([order('wands')]));
    const first = batchOf(b, 'wands', 1);
    if (first === undefined) throw new Error('no batch');
    b = settled(applyChanges(b, closeBatch(b, first.id, {}, NOW)));
    b = deliver(b, first.id, 'handle', 4);
    expect(have(b, batchOf(b, 'wands', 2)?.id ?? '', 'handle')).toBe(4);
  });

  it('parts landing with no batch that wants them go to free stock', () => {
    const b = deliver(settled(book([])), null, 'handle', 4);
    expect(freeOf(b, 'handle')).toBe(4);
  });

  it('prints of the same part, filaments and holder add up in one lot', () => {
    let b = deliver(settled(book([])), null, 'handle', 2);
    b = deliver(b, null, 'handle', 3);
    b = deliver(b, null, 'handle', 1, 'f-black2');
    expect(b.lots.map((l) => [filamentOf(l), l.count])).toEqual([
      ['f-black', 5],
      ['f-black2', 1],
    ]);
  });

  it('one lot holds parts whatever the order of mixed filaments, and unknown is no filament', () => {
    const landing = (b: OrderBook, filaments: Record<string, LotFilament>) =>
      applyChanges(
        b,
        land(b, { batchId: null, orderId: null, partId: 'handle', count: 1, filaments }),
      );
    let b = settled(book([]));
    b = landing(b, { 'handle-c': { kind: 'filaments', filamentIds: ['f-black2', 'f-black'] } });
    b = landing(b, { 'handle-c': { kind: 'filaments', filamentIds: ['f-black', 'f-black2'] } });
    b = landing(b, { 'handle-c': { kind: 'unknown' } });
    b = landing(b, {});
    expect(b.lots.map((l) => [filamentOf(l), l.count])).toEqual([
      ['f-black+f-black2', 2],
      ['unknown', 2],
    ]);
  });

  it('mixed parts land only where mixing is on and every filament is accepted', () => {
    const rules = (mixing: boolean): OrderPart[] => [
      { partId: 'handle', margin: null, rules: [blackRule({ mixing })] },
    ];
    const strict = settled(book([order('strict', { parts: rules(false) })]));
    const mixedLanding = (b: OrderBook) =>
      applyChanges(
        b,
        land(b, {
          batchId: b.batches[0]?.id ?? null,
          orderId: b.batches[0]?.orderId ?? null,
          partId: 'handle',
          count: 2,
          filaments: { 'handle-c': { kind: 'filaments', filamentIds: ['f-black', 'f-black2'] } },
        }),
      );
    expect(freeOf(mixedLanding(strict), 'handle')).toBe(2);
    const loose = settled(book([order('loose', { parts: rules(true) })]));
    expect(have(mixedLanding(loose), loose.batches[0]?.id ?? '', 'handle')).toBe(2);
  });

  it('a part printed from a PETG slot does not go to a batch whose rule says PLA', () => {
    const b = settled(
      book([order('wands', { parts: [{ partId: 'handle', margin: null, rules: [blackRule()] }] })]),
    );
    const landed = deliver(b, b.batches[0]?.id ?? null, 'handle', 3, 'f-black-petg');
    expect(freeOf(landed, 'handle')).toBe(3);
  });
});

describe('closing and cancelling', () => {
  it('closing boxes the required parts from the smallest lots and returns extras from the largest', () => {
    const o = {
      ...order('wands'),
      target: { kind: 'part' as const, partId: 'handle', count: 3 },
      batchSize: 3,
    };
    let b = settled(book([o]));
    const first = b.batches[0];
    if (first === undefined) throw new Error('no batch');
    b = deliver(b, first.id, 'handle', 2, 'f-black2');
    b = deliver(b, first.id, 'handle', 3);
    const changes = closeBatch(b, first.id, {}, NOW);
    const moves = changes.filter(
      (c): c is Extract<BookChange, { kind: 'move' }> => c.kind === 'move',
    );
    expect(moves.map((m) => [m.reason, m.count])).toEqual([
      ['boxed', 2],
      ['boxed', 1],
      ['released', 2],
    ]);
    const closed = applyChanges(b, changes);
    expect(
      closed.lots.filter((l) => l.batchId === null).map((l) => [filamentOf(l), l.count]),
    ).toEqual([['f-black', 2]]);
  });

  it('closing an open batch boxes what it has and prints nothing more for it', () => {
    let b = settled(book([order('wands')]));
    const first = b.batches[0];
    if (first === undefined) throw new Error('no batch');
    b = deliver(b, first.id, 'handle', 4);
    b = settled(applyChanges(b, closeBatch(b, first.id, {}, NOW)));
    expect(batchOf(b, 'wands', 1)?.state).toBe('closed');
    expect(remaining(b, new Map(), first.id, 'handle')).toBe(0);
  });

  it('cancelling returns the lots of open and complete batches and leaves closed ones', () => {
    const o = {
      ...order('wands'),
      target: { kind: 'part' as const, partId: 'handle', count: 6 },
      batchSize: 2,
    };
    let b = settled(book([o]));
    b = fillBatch(b, b.batches[0] as Batch);
    b = settled(applyChanges(b, closeBatch(b, (b.batches[0] as Batch).id, {}, NOW)));
    b = deliver(b, (batchOf(b, 'wands', 2) as Batch).id, 'handle', 1);
    b = applyChanges(b, cancelOrder(b, 'wands'));
    expect(freeOf(b, 'handle')).toBe(1);
    expect(b.orders[0]?.state).toBe('cancelled');
  });
});

describe('changing an order', () => {
  it('a narrowed rule releases only the lots that stop matching', () => {
    const rules = (values: string[], mixing: boolean): OrderPart[] => [
      { partId: 'handle', margin: null, rules: [blackRule({ values, mixing })] },
    ];
    const o = {
      ...order('wands', { parts: rules([BLACK, PINK], true) }),
      target: { kind: 'part' as const, partId: 'handle', count: 10 },
      batchSize: 10,
    };
    const b = settled(
      book(
        [o],
        [
          lot('handle', 2),
          lot('handle', 2, { filaments: { 'handle-c': one('f-pink') } }),
          lot('handle', 2, {
            filaments: { 'handle-c': { kind: 'filaments', filamentIds: ['f-black', 'f-black2'] } },
          }),
        ],
      ),
    );
    expect(freeOf(b, 'handle')).toBe(0);
    const narrowed = applyChanges(b, changeOrder(b, 'wands', { parts: rules([BLACK], false) }));
    const free = narrowed.lots.filter((l) => l.batchId === null && l.count > 0).map(filamentOf);
    expect(free.sort()).toEqual(['f-black+f-black2', 'f-pink']);
    expect(have(narrowed, b.batches[0]?.id ?? '', 'handle')).toBe(2);
  });

  it('lowering the quantity shrinks the newest open batch first', () => {
    let b = settled(book([order('wands')]));
    const covering = new Map<string, Record<string, number>>();
    for (let i = 0; i < 3; i++) {
      for (const batch of b.batches)
        covering.set(batch.id, { handle: 999, clipA: 999, clipB: 999 });
      b = settled(b, covering);
    }
    const lowered = applyChanges(b, changeOrder(b, 'wands', { quantity: 180 }));
    expect(lowered.batches.map((x) => [x.number, x.quantity])).toEqual([
      [1, 100],
      [2, 80],
    ]);
    const again = settled(lowered, covering);
    expect(again.batches.map((x) => x.number)).toEqual([1, 2]);
  });

  it('a save with the same rules releases nothing, also while the Spoolman list is unknown', () => {
    const parts: OrderPart[] = [
      { partId: 'handle', margin: null, rules: [blackRule({ mode: 'hex', values: ['#111111'] })] },
    ];
    const o = {
      ...order('wands', { parts }),
      target: { kind: 'part' as const, partId: 'handle', count: 10 },
      batchSize: 10,
    };
    const b = settled(book([o], [lot('handle', 5)]));
    const batchId = (b.batches[0] as Batch).id;
    expect(have(b, batchId, 'handle')).toBe(5);
    const blind: OrderBook = { ...b, world: (id) => ({ ...b.world(id), filaments: null }) };
    const saved = applyChanges(blind, changeOrder(blind, 'wands', { parts }));
    expect(have(saved, batchId, 'handle')).toBe(5);
  });

  it('a lower quantity and a narrower rule in one save release each lot once', () => {
    const rules = (values: string[]): OrderPart[] => [
      { partId: 'handle', margin: null, rules: [blackRule({ values, mixing: true })] },
    ];
    const o = {
      ...order('wands', { parts: rules([BLACK, PINK]) }),
      target: { kind: 'part' as const, partId: 'handle', count: 20 },
      batchSize: 10,
    };
    const b = settled(
      book(
        [o],
        [
          lot('handle', 10),
          lot('handle', 12, {
            filaments: { 'handle-c': one('f-pink') },
          }),
        ],
      ),
    );
    expect(have(b, batchOf(b, 'wands', 2)?.id ?? '', 'handle')).toBe(10);
    const saved = applyChanges(b, changeOrder(b, 'wands', { quantity: 10, parts: rules([BLACK]) }));
    expect(saved.lots.every((l) => l.count >= 0)).toBe(true);
    expect(freeOf(saved, 'handle')).toBe(12);
  });

  it('batch numbers never repeat after a batch is deleted', () => {
    let b = settled(book([order('wands')]));
    const covering = new Map<string, Record<string, number>>();
    const cover = (current: OrderBook) => {
      for (const batch of current.batches)
        covering.set(batch.id, { handle: 999, clipA: 999, clipB: 999 });
    };
    for (let i = 0; i < 3; i++) {
      cover(b);
      b = settled(b, covering);
    }
    b = applyChanges(b, changeOrder(b, 'wands', { quantity: 180 }));
    b = applyChanges(b, changeOrder(b, 'wands', { quantity: 300 }));
    for (let i = 0; i < 3; i++) {
      cover(b);
      b = settled(b, covering);
    }
    expect(b.batches.map((x) => [x.number, x.quantity])).toEqual([
      [1, 100],
      [2, 100],
      [4, 100],
    ]);
  });

  it('a tighter colour distance releases the lots it now refuses', () => {
    const parts: OrderPart[] = [
      { partId: 'handle', margin: null, rules: [blackRule({ mode: 'hex', values: ['#111111'] })] },
    ];
    const o = {
      ...order('wands', { parts }),
      target: { kind: 'part' as const, partId: 'handle', count: 10 },
      batchSize: 10,
    };
    const before = settled(
      book(
        [o],
        [lot('handle', 2), lot('handle', 2, { filaments: { 'handle-c': one('f-black2') } })],
      ),
    );
    const batchId = (before.batches[0] as Batch).id;
    expect(have(before, batchId, 'handle')).toBe(4);
    const after: OrderBook = { ...before, world: (id) => ({ ...before.world(id), deltaE: 0.1 }) };
    const released = applyChanges(after, releaseRefused(before, after, 'wands'));
    expect(have(released, batchId, 'handle')).toBe(2);
    expect(freeOf(released, 'handle')).toBe(2);
  });

  it('the quantity cannot go below the closed batches', () => {
    let b = settled(book([order('wands')]));
    b = settled(applyChanges(b, closeBatch(b, (b.batches[0] as Batch).id, {}, NOW)));
    expect(() => changeOrder(b, 'wands', { quantity: 99 })).toThrow(BookRuleError);
  });

  it('a new batch size applies to batches not opened yet', () => {
    let b = settled(book([order('wands')]));
    b = applyChanges(b, changeOrder(b, 'wands', { batchSize: 50 }));
    b = fillBatch(b, b.batches[0] as Batch);
    expect(b.batches.map((x) => x.quantity)).toEqual([100, 50]);
  });

  it('raising the quantity grows the newest open batch up to the batch size', () => {
    const o = order('wands', {
      target: { kind: 'product', productId: 'wand', kits: 10 },
      batchSize: 75,
    });
    let b = settled(book([o]));
    b = settled(applyChanges(b, changeOrder(b, 'wands', { quantity: 750 })));
    expect(b.batches.map((x) => [x.number, x.quantity, x.state])).toEqual([[1, 75, 'open']]);
    expect(b.batches[0]?.parts.map((part) => [part.partId, part.required])).toEqual([
      ['handle', 75],
      ['clipA', 75],
      ['clipB', 75],
    ]);
    b = fillBatch(b, b.batches[0] as Batch);
    expect(b.batches.map((x) => [x.number, x.quantity])).toEqual([
      [1, 75],
      [2, 75],
    ]);
  });

  it('a complete batch that grows opens again', () => {
    const o = order('wands', {
      target: { kind: 'product', productId: 'wand', kits: 10 },
      batchSize: 75,
    });
    let b = settled(book([o]));
    b = fillBatch(b, b.batches[0] as Batch);
    expect(b.batches[0]?.state).toBe('complete');
    b = settled(applyChanges(b, changeOrder(b, 'wands', { quantity: 750 })));
    expect(b.batches.map((x) => [x.number, x.quantity, x.state])).toEqual([[1, 75, 'open']]);
    expect(have(b, (b.batches[0] as Batch).id, 'handle')).toBe(10);
  });
});

describe('allocating a run', () => {
  const post = (id: string) => ({
    ...order(id),
    target: { kind: 'product' as const, productId: 'post', kits: 10 },
    batchSize: 10,
  });
  const plate = (yields: Record<string, number>, filament = 'f-black') => ({
    yields,
    filaments: Object.fromEntries(
      Object.keys(yields).map((part) => [part, { [`${part}-c`]: one(filament) }]),
    ),
  });

  it('a handle and post base plate gives one line to a cat wand batch and one to a scratching post batch', () => {
    const b = settled(book([order('wands'), post('posts')]));
    const lines = allocateRun(b, new Map(), plate({ handle: 1, base: 1 }), null);
    expect(lines.map((l) => [l.orderId, l.partId, l.count])).toEqual([
      ['wands', 'handle', 1],
      ['posts', 'base', 1],
    ]);
  });

  it('six A clips split two and four between two orders', () => {
    const small = {
      ...order('small'),
      target: { kind: 'part' as const, partId: 'clipA', count: 2 },
      batchSize: 2,
    };
    const big = {
      ...order('big', { createdAt: new Date('2026-11-02T00:00:00Z') }),
      target: { kind: 'part' as const, partId: 'clipA', count: 10 },
      batchSize: 10,
    };
    const b = settled(book([small, big]));
    const lines = allocateRun(b, new Map(), plate({ clipA: 6 }), null);
    expect(lines.map((l) => [l.orderId, l.count])).toEqual([
      ['small', 2],
      ['big', 4],
    ]);
  });

  it('a part goes to the next order when one order’s rule refuses its filament', () => {
    const pinkOnly = order('pink', {
      parts: [{ partId: 'handle', margin: null, rules: [blackRule({ values: [PINK] })] }],
    });
    const any = order('any', { createdAt: new Date('2026-11-03T00:00:00Z') });
    const b = settled(book([pinkOnly, any]));
    const lines = allocateRun(b, new Map(), plate({ handle: 4 }), null);
    expect(lines.map((l) => l.orderId)).toEqual(['any']);
  });

  it('an order’s cap from the engine is never exceeded, and the named orders go first', () => {
    const b = settled(
      book([order('first'), order('second', { createdAt: new Date('2026-11-03T00:00:00Z') })]),
    );
    const lines = allocateRun(b, new Map(), plate({ handle: 8 }), [
      { orderId: 'second', parts: { handle: 3 } },
      { orderId: 'first', parts: null },
    ]);
    expect(lines.map((l) => [l.orderId, l.count])).toEqual([
      ['second', 3],
      ['first', 5],
    ]);
  });

  it('parts no batch takes come back as a line without a batch, and batches take parts oldest first', () => {
    const o = {
      ...order('wands'),
      target: { kind: 'part' as const, partId: 'handle', count: 4 },
      batchSize: 2,
    };
    let b = settled(book([o]));
    const covering = new Map([[b.batches[0]?.id ?? '', { handle: 0 }]]);
    b = settled(b, new Map([[b.batches[0]?.id ?? '', { handle: 2 }]]));
    expect(b.batches).toHaveLength(2);
    const lines = allocateRun(b, covering, plate({ handle: 5 }), null);
    expect(
      lines.map((l) => [
        l.batchId === null ? null : batchOf(b, 'wands', 1)?.id === l.batchId ? 1 : 2,
        l.count,
      ]),
    ).toEqual([
      [1, 2],
      [2, 2],
      [null, 1],
    ]);
  });

  it('a split run lands each line on its own batch', () => {
    let b = settled(book([order('wands'), post('posts')]));
    const lines = allocateRun(b, new Map(), plate({ handle: 1, base: 1 }), null);
    for (const line of lines) {
      b = applyChanges(
        b,
        land(b, { ...line, filaments: { [`${line.partId}-c`]: one('f-black') } }),
      );
    }
    expect(have(b, batchOf(b, 'wands', 1)?.id ?? '', 'handle')).toBe(1);
    expect(have(b, batchOf(b, 'posts', 1)?.id ?? '', 'base')).toBe(1);
  });
});

describe('the stock switch', () => {
  it('with stock off a new batch takes no free stock and parts no batch wants still land in free stock', () => {
    const off = { ...book([order('wands')], [lot('handle', 5)]), stock: 'off' as const };
    const b = settled(off);
    expect(freeOf(b, 'handle')).toBe(5);
    expect(freeOf(deliver(b, null, 'base', 2), 'base')).toBe(2);
  });

  it('with stock off closing writes the extras as untracked', () => {
    const o = {
      ...order('wands'),
      target: { kind: 'part' as const, partId: 'handle', count: 2 },
      batchSize: 2,
    };
    let b: OrderBook = { ...settled(book([o])), stock: 'off' };
    b = deliver(b, b.batches[0]?.id ?? null, 'handle', 3);
    const moves = closeBatch(b, b.batches[0]?.id ?? '', { handle: 'stock' }, NOW).filter(
      (c): c is Extract<BookChange, { kind: 'move' }> => c.kind === 'move',
    );
    expect(moves.map((m) => [m.reason, m.count])).toEqual([
      ['boxed', 2],
      ['untracked', 1],
    ]);
  });

  it('stock off and on again', () => {
    const off = { ...book([order('wands')], [lot('handle', 5)]), stock: 'off' as const };
    const b = settled(off);
    expect(freeOf(b, 'handle')).toBe(5);
    const on = settled({ ...b, stock: 'on' });
    expect(freeOf(on, 'handle')).toBe(0);
    expect(have(on, on.batches[0]?.id ?? '', 'handle')).toBe(5);
  });
});
