import { describe, expect, it } from 'vitest';
import type { AccessPart } from '../parts.ts';
import type { FactContext } from './common.ts';
import { type HistoryInput, historyText } from './history.ts';
import { type OrdersInput, ordersText } from './orders.ts';
import { type PrintersInput, printersText } from './printers.ts';
import { type QueuesInput, queuesText } from './queues.ts';

const without = (...hidden: AccessPart[]): FactContext => ({
  now: new Date('2026-12-22T14:00:00Z'),
  timeZone: 'Europe/Helsinki',
  search: '',
  hides: new Set(hidden),
});

const snapshot = (pauseCause: string | null = null) => ({
  stateMessage: null,
  job: { progress: 0.5, pauseCause, message: null },
});
const cat = {
  location: { id: 'home', name: 'Cat house' },
  place: null,
  mode: 'auto',
  needsCheck: null,
  remainingS: null,
  endsAt: null,
  waitingSince: null,
  coolingUntil: null,
  warnings: [],
  spool: { material: 'PETG', colour: 'black', remainingG: 640, filamentName: null, vendor: null },
};

const printers: PrintersInput = {
  printers: [
    { ...cat, id: 'luna', name: 'Luna', state: 'printing', snapshot: snapshot() },
    { ...cat, id: 'felix', name: 'Felix', state: 'paused', snapshot: snapshot('runout') },
    { ...cat, id: 'mia', name: 'Mia', state: 'idle', snapshot: snapshot() },
    {
      ...cat,
      id: 'leo',
      name: 'Leo',
      state: 'idle',
      snapshot: snapshot(),
      mode: 'manual',
      manualBy: { name: 'whiskers', since: '2026-12-22T08:00:00Z' },
    },
    {
      ...cat,
      id: 'oscar',
      name: 'Oscar',
      state: 'idle',
      snapshot: snapshot(),
      mode: 'out_of_service',
      repair: { since: '2026-12-21T08:00:00Z', name: 'whiskers', reasons: [], note: 'new nozzle' },
    },
  ],
  runs: [
    {
      printerId: 'luna',
      plate: { name: 'Handles 8' },
      path: null,
      state: 'printing',
      startedByName: 'whiskers',
      source: 'outside',
    },
  ],
  mode: { mode: 'on', changedAt: '2026-12-22T07:00:00Z', changedBy: 'whiskers' },
  next: [
    {
      printerId: 'luna',
      sentence: 'Luna takes Wand handles x10 from Day, only whiskers.',
      clearedAt: '2026-12-22T15:00:00Z',
      start: { plateName: 'Wand handles x10' },
    },
    {
      printerId: 'mia',
      sentence: 'Nothing fits, only whiskers.',
      clearedAt: null,
      start: null,
    },
  ],
  hold: {
    note: 'Vet day',
    setBy: 'whiskers',
    startedAt: '2026-12-22T06:00:00Z',
    endsAt: null,
  },
  blocked: [
    {
      name: 'Mia',
      stretches: [{ from: '2026-12-22T20:00:00Z', to: null, notes: ['Quiet night'] }],
    },
  ],
};

const queues: QueuesInput = {
  owners: [
    {
      name: 'Cat house',
      kind: 'location',
      queues: [
        {
          id: 'q1',
          preset: 'day',
          name: null,
          conditions: {
            type: 'group',
            op: 'and',
            not: false,
            children: [
              { type: 'only', not: false, userIds: ['u1'] },
              { type: 'someOf', not: false, userIds: [], teamIds: ['t1'] },
            ],
          },
          teams: [{ id: 't1', name: 'Night cats', userIds: ['u1'] }],
          rows: [{ id: 'r1', orderId: 'o1', plateIds: ['a'], progress: {}, done: false }],
        },
      ],
    },
  ],
  plateNames: new Map([['a', 'Handles 8']]),
  partNames: new Map(),
  orderNames: new Map([['o1', 'Christmas wands']]),
  people: new Map([['u1', 'whiskers']]),
  productNames: new Map([['w', 'Cat wand toy']]),
  pauses: [],
};

const history: HistoryInput = {
  runs: [
    {
      id: 'r1',
      printerName: 'Luna',
      plate: { name: 'Handles 8' },
      path: null,
      source: 'outside',
      startedByName: 'whiskers',
      state: 'ended',
      outcome: 'complete',
      reason: null,
      yields: {},
      rejects: {},
      reachedAt: { printing: '2026-12-21T08:00:00Z', ended: '2026-12-21T10:00:00Z' },
      createdAt: '2026-12-21T07:50:00Z',
    },
  ],
  cut: false,
  cleared: [{ runId: 'r1', by: 'whiskers', at: new Date('2026-12-21T11:00:00Z') }],
  partNames: new Map(),
};

const orders: OrdersInput = {
  orders: [
    {
      id: 'o1',
      name: 'Christmas wands',
      customerId: 'c1',
      state: 'active',
      deadline: null,
      dates: [{ deadline: null, quantity: 20, made: 0, covered: false }],
      target: { kind: 'part', partId: 'h', count: 20 },
      needs: [],
    },
  ],
  forecast: [],
  partNames: new Map([['h', 'Handle']]),
  productNames: new Map(),
  customerNames: new Map([['c1', 'Mittens and Sons']]),
};

describe('what is paused', () => {
  it('stands with the queue and the row, and the parts and products after them', () => {
    const text = queuesText(
      {
        ...queues,
        partNames: new Map([['h', 'Handle']]),
        pauses: [
          { kind: 'queue', targetId: 'q1', until: '2026-12-23T16:00:00Z' },
          { kind: 'row', targetId: 'r1', until: null },
          { kind: 'part', targetId: 'h', until: null },
          { kind: 'product', targetId: 'w', until: '2026-12-23T16:00:00Z' },
          { kind: 'part', targetId: 'gone', until: null },
        ],
      },
      without(),
    );
    expect(text).toMatch(/^Queue "Day" of location Cat house: PAUSED until .*; takes/m);
    expect(text).toMatch(
      /^- row 1 in Day of location Cat house: PAUSED until someone resumes it; /m,
    );
    expect(text).toMatch(/^- part "Handle": PAUSED until someone resumes it, in every queue$/m);
    expect(text).toMatch(/^- product "Cat wand toy": PAUSED until .*, in every queue$/m);
    expect(text).not.toContain('gone');
    expect(queuesText(queues, without())).not.toContain('PAUSED');
  });

  it('lists the paused orders after the active ones', () => {
    const [order] = orders.orders;
    if (order === undefined) throw new Error('no order');
    const paused = { ...order, id: 'o2', name: 'Easter wands', state: 'paused' as const };
    const text = ordersText({ ...orders, orders: [order, paused] }, without());
    expect(text).toMatch(/^1 active orders, 1 paused:/);
    expect(text).toMatch(/^- PAUSED order "Easter wands" for /m);
    expect(ordersText({ ...orders, orders: [paused] }, without())).toMatch(
      /^There is no active order; 1 paused:/,
    );
    expect(ordersText(orders, without())).toMatch(/^1 active orders:/);
  });
});

describe('facts without people', () => {
  it('names nobody around the printers, and the plate of a next start alone', () => {
    expect(printersText(printers, without())).toContain('whiskers');
    const text = printersText(printers, without('people'));
    expect(text).not.toContain('whiskers');
    expect(text).toContain('started by a person');
    expect(text).toContain('Automatic starts are on since today 09:00.');
    expect(text).toContain('(clearing hold since today 08:00, until someone ends it): Vet day');
    expect(text).toContain('manual mode since today 10:00: the scheduler');
    expect(text).toMatch(/; next: "Wand handles x10"$/m);
    expect(text).not.toContain('Nothing fits');
  });

  it('names nobody in the conditions of a queue', () => {
    expect(queuesText(queues, without())).toContain('only whiskers');
    expect(queuesText(queues, without())).toContain('someone of team Night cats');
    const text = queuesText(queues, without('people'));
    expect(text).toContain('only someone');
    expect(text).toContain('someone of a team');
    expect(text).not.toContain('Night cats');
    expect(text).not.toContain('whiskers');
  });

  it('names nobody who started or cleared a print', () => {
    const text = historyText(history, without('people'));
    expect(text).not.toContain('whiskers');
    expect(text).toContain('started yesterday 10:00 by a person');
    expect(text).toMatch(/; cleared yesterday 13:00$/m);
    expect(text).toContain('; plates cleared: 1');
  });
});

describe('facts without other parts', () => {
  it('leaves out what starts next without queues and prints', () => {
    expect(printersText(printers, without('production'))).not.toContain('next:');
  });

  it('leaves out the order of a row without orders', () => {
    expect(queuesText(queues, without())).toContain('for order "Christmas wands"');
    const text = queuesText(queues, without('orders'));
    expect(text).toContain('"Handles 8"');
    expect(text).not.toMatch(/order "/);
    expect(text).not.toContain('Christmas');
  });

  it('leaves out the filament in a printer without the stock, but not why it paused', () => {
    const text = printersText(printers, without('stock'));
    expect(text).not.toMatch(/loaded|PETG| left/);
    expect(text).toContain('the filament ran out');
  });

  it('leaves out the scheduler’s sentence without the stock, since it may name the spool', () => {
    const spool = "Nothing in Mia's queues fits its black PETG.";
    const next = printers.next.map((one) =>
      one.printerId === 'mia' ? { ...one, sentence: spool } : one,
    );
    expect(printersText({ ...printers, next }, without())).toContain(spool);
    const text = printersText({ ...printers, next }, without('stock'));
    expect(text).not.toContain('PETG');
    expect(text).toMatch(
      /; next: after it is cleared today 17:00 \(in 1 h\): "Wand handles x10"$/m,
    );
  });

  it('names a customer only when it is given and shown', () => {
    expect(ordersText(orders, without())).toContain(
      'order "Christmas wands" for customer "Mittens and Sons", 20 × Handle',
    );
    expect(ordersText(orders, without('customers'))).toContain('"Christmas wands" for 20 × Handle');
    const { customerNames: _, ...unnamed } = orders;
    expect(ordersText(unnamed, without())).toContain('"Christmas wands" for 20 × Handle');
  });
});

describe('free notes', () => {
  it('go through the cleaning they are given, and nothing else does', () => {
    const text = printersText(printers, { ...without(), note: () => 'cleaned' });
    expect(text).not.toMatch(/Vet day|Quiet night|new nozzle|only whiskers/);
    // Two of them are sentences about the next start: a scheduler outside the farm writes its own.
    expect(text.match(/cleaned/g)).toHaveLength(5);
    expect(text).toContain('"Handles 8"');
  });
});
