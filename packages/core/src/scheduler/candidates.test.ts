import { describe, expect, it } from 'vitest';
import {
  candidatesFor,
  consume,
  demandOf,
  fits,
  needs,
  surplus,
  waitReasonFor,
} from './candidates.ts';
import { HANDLES, MICE, POST, workedExample } from './fixtures/worked-example.ts';
import type { SchedulerPrinter } from './model.ts';

const printerNamed = (name: string, input = workedExample()): SchedulerPrinter => {
  const found = input.printers.find((p) => p.name === name);
  if (found === undefined) throw new Error(`no printer ${name}`);
  return found;
};

const plateIds = (candidates: { plate: { id: string } }[]) => candidates.map((c) => c.plate.id);

describe('candidates', () => {
  it('a small printer sees two candidates and a large one three', () => {
    const input = workedExample();
    const demand = demandOf(input.orders);
    expect(plateIds(candidatesFor(printerNamed('Ginger'), input, demand))).toEqual([
      'handles',
      'mice',
    ]);
    expect(plateIds(candidatesFor(printerNamed('Luna'), input, demand))).toEqual([
      'handles',
      'mice',
      'post',
    ]);
  });

  it('a candidate carries its order and queue', () => {
    const input = workedExample();
    const [first] = candidatesFor(printerNamed('Luna'), input, demandOf(input.orders));
    expect(first?.order.id).toBe('wands');
    expect(first?.queue.id).toBe('wands');
  });

  it('no spool means no candidates and the reason no_filament', () => {
    const input = workedExample();
    const printer = { ...printerNamed('Luna'), spool: null };
    const demand = demandOf(input.orders);
    expect(candidatesFor(printer, input, demand)).toEqual([]);
    expect(waitReasonFor(printer, input, demand)).toBe('no_filament');
  });

  it('a spool fits whatever the case or the spaces around its material and colour', () => {
    const printer = printerNamed('Luna');
    const spool = printer.spool;
    if (spool === null) throw new Error('no spool');
    const typed = {
      ...spool,
      material: ` ${spool.material.toLowerCase()} `,
      colour: spool.colour.toUpperCase(),
    };
    expect(fits({ ...printer, spool: typed }, HANDLES)).toBe(true);
  });

  it('a spool of another colour does not fit', () => {
    const printer = printerNamed('Luna');
    const spool = printer.spool;
    if (spool === null) throw new Error('no spool');
    expect(fits({ ...printer, spool: { ...spool, colour: 'teal' } }, HANDLES)).toBe(false);
    expect(fits({ ...printer, spool: { ...spool, material: 'PETG' } }, HANDLES)).toBe(false);
    expect(fits(printer, HANDLES)).toBe(true);
  });

  it('a plate for another profile does not fit', () => {
    const input = workedExample();
    const printer = printerNamed('Luna');
    const other = { ...HANDLES, profileId: 'cat-0.6' };
    expect(fits(printer, other)).toBe(false);
    const plates = [other, MICE, POST];
    const candidates = candidatesFor(printer, { ...input, plates }, demandOf(input.orders));
    expect(plateIds(candidates)).toEqual(['mice', 'post']);
  });

  it('a printer without a profile has no candidates (I21)', () => {
    const input = workedExample();
    const printer = { ...printerNamed('Luna'), profileId: null };
    expect(fits(printer, HANDLES)).toBe(false);
    expect(candidatesFor(printer, input, demandOf(input.orders))).toEqual([]);
    expect(waitReasonFor(printer, input, demandOf(input.orders))).toBe('no_matching_plate');
  });

  it('the mask of allowed pairs removes a plate', () => {
    const input = workedExample();
    const candidates = candidatesFor(printerNamed('Luna'), input, demandOf(input.orders), {
      allowed: (printerId, plateId) => !(printerId === 'luna' && plateId === 'mice'),
    });
    expect(plateIds(candidates)).toEqual(['handles', 'post']);
    const other = candidatesFor(printerNamed('Mittens'), input, demandOf(input.orders), {
      allowed: (printerId, plateId) => !(printerId === 'luna' && plateId === 'mice'),
    });
    expect(plateIds(other)).toEqual(['handles', 'mice', 'post']);
  });

  it('deadlineAtRisk comes from the at-risk set', () => {
    const input = workedExample();
    const candidates = candidatesFor(printerNamed('Ginger'), input, demandOf(input.orders), {
      atRisk: new Set(['mice']),
    });
    expect(candidates.map((c) => [c.order.id, c.deadlineAtRisk])).toEqual([
      ['wands', false],
      ['mice', true],
    ]);
  });

  it('consume never goes below zero', () => {
    const wands = workedExample().orders.find((o) => o.id === 'wands');
    if (wands === undefined) throw new Error('no wands order');
    const demand = demandOf([{ ...wands, remaining: { handle: 3 } }]);
    const next = consume(demand, 'wands', HANDLES);
    expect(next.get('wands')).toEqual({ handle: 0 });
  });

  it('consume returns a new map and leaves its argument alone', () => {
    const input = workedExample();
    const demand = demandOf(input.orders);
    const next = consume(demand, 'wands', HANDLES);
    expect(next).not.toBe(demand);
    expect(demand.get('wands')).toEqual({ handle: 32 });
    expect(next.get('wands')).toEqual({ handle: 28 });
    expect(next.get('mice')).toEqual({ 'mouse-shell': 48 });
  });

  it('demandOf copies each order remaining', () => {
    const input = workedExample();
    const demand = demandOf(input.orders);
    const first = demand.get('wands');
    if (first === undefined) throw new Error('no demand');
    first.handle = 0;
    expect(input.orders[0]?.remaining).toEqual({ handle: 32 });
  });

  it('a plate is needed only while one of its parts has demand', () => {
    expect(needs({ handle: 1 }, HANDLES)).toBe(true);
    expect(needs({ handle: 0 }, HANDLES)).toBe(false);
    expect(needs({}, HANDLES)).toBe(false);
  });

  it('surplus counts the parts beyond the demand', () => {
    expect(surplus({ handle: 32 }, HANDLES)).toBe(0);
    expect(surplus({ handle: 1 }, HANDLES)).toBe(3);
    expect(surplus({}, HANDLES)).toBe(4);
  });
});

describe('wait reasons', () => {
  it('a printer that serves no queue waits for no_queue', () => {
    const input = workedExample();
    const printer = { ...printerNamed('Luna'), queueIds: [] };
    expect(waitReasonFor(printer, input, demandOf(input.orders))).toBe('no_queue');
  });

  it('a printer whose queues do not exist waits for no_queue', () => {
    const input = workedExample();
    const printer = { ...printerNamed('Luna'), queueIds: ['gone'] };
    expect(waitReasonFor(printer, input, demandOf(input.orders))).toBe('no_queue');
  });

  it('queues without parts left mean no_demand', () => {
    const input = workedExample();
    const orders = input.orders.map((o) => ({
      ...o,
      remaining: Object.fromEntries(Object.keys(o.remaining).map((part) => [part, 0])),
    }));
    const demand = demandOf(orders);
    const printer = printerNamed('Luna');
    expect(candidatesFor(printer, { ...input, orders }, demand)).toEqual([]);
    expect(waitReasonFor(printer, { ...input, orders }, demand)).toBe('no_demand');
  });

  it('demand that no plate fits means no_matching_plate', () => {
    const input = workedExample();
    const printer = { ...printerNamed('Ginger'), queueIds: ['toys'] };
    const orders = input.orders.filter((o) => o.id === 'posts');
    const demand = demandOf(orders);
    expect(candidatesFor(printer, { ...input, orders }, demand)).toEqual([]);
    expect(waitReasonFor(printer, { ...input, orders }, demand)).toBe('no_matching_plate');
  });

  it('no_queue comes before no_filament', () => {
    const input = workedExample();
    const printer = { ...printerNamed('Luna'), queueIds: [], spool: null };
    expect(waitReasonFor(printer, input, demandOf(input.orders))).toBe('no_queue');
  });
});
