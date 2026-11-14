import { describe, expect, it } from 'vitest';
import {
  allocate,
  candidatesFor,
  consume,
  countsOf as countsOfOrder,
  demandOf,
  fits,
  partFit,
  queuedVersions,
  standingCount,
  surplus,
  waitReasonFor,
} from './candidates.ts';
import { anyColour } from './fixtures/filament.ts';
import {
  CAT_WANDS,
  CLIPS_A,
  HANDLE_AND_BASE,
  kitPlates,
  POST_BASES,
  WAND_HANDLES,
} from './fixtures/kit-plates.ts';
import { HANDLES, MICE, POST, workedExample } from './fixtures/worked-example.ts';
import type { SchedulerInput, SchedulerOrder, SchedulerPrinter } from './model.ts';

const printerNamed = (name: string, input = workedExample()): SchedulerPrinter => {
  const found = input.printers.find((p) => p.name === name);
  if (found === undefined) throw new Error(`no printer ${name}`);
  return found;
};

const plateIds = (candidates: { plate: { id: string } }[]) => candidates.map((c) => c.plate.id);

describe('queuedVersions', () => {
  it('gives the versions of every plate the printers asked could print now', () => {
    const input = workedExample();
    const ginger = printerNamed('Ginger', input);
    const expected = new Set(
      candidatesFor(ginger, input, demandOf(input.orders)).map((c) => c.plate.versionId),
    );
    expect(expected.size).toBeGreaterThan(0);
    expect(queuedVersions(input, [ginger.id])).toEqual(expected);
    expect(queuedVersions(input, [])).toEqual(new Set());
  });
});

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

  it('a spool of a filament the slot is not linked to gives the plate nothing', () => {
    const printer = printerNamed('Luna');
    const spool = printer.spool;
    if (spool === null) throw new Error('no spool');
    const order = workedExample().orders[0] as SchedulerOrder;
    const part = Object.keys(HANDLES.yields)[0] as string;
    expect(partFit(printer, HANDLES, order, part, [])).toBe('fits');
    expect(
      partFit(
        { ...printer, spool: { ...spool, filamentId: 'teal-pla' } },
        HANDLES,
        order,
        part,
        [],
      ),
    ).toBe('no');
    // Fitting a printer is about the profile and tags; the filament is checked per order.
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
    const demand = demandOf([{ ...wands, demand: anyColour({ handle: 3 }) }]);
    const next = consume(demand, [{ orderId: 'wands', parts: { handle: 4 } }]);
    expect(next.get('wands')).toEqual({ handle: 0 });
  });

  it('consume returns a new map and leaves its argument alone', () => {
    const input = workedExample();
    const demand = demandOf(input.orders);
    const next = consume(demand, [{ orderId: 'wands', parts: { handle: 4 } }]);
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
    expect(countsOfOrder(input.orders[0] as SchedulerOrder)).toEqual({ handle: 32 });
  });

  it('a plate is a candidate only while one of its parts has demand', () => {
    const input = workedExample();
    const orders = input.orders.map((o) =>
      o.id === 'wands' ? { ...o, demand: anyColour({ handle: 0 }) } : o,
    );
    const candidates = candidatesFor(printerNamed('Luna'), { ...input, orders }, demandOf(orders));
    expect(plateIds(candidates)).toEqual(['mice', 'post']);
  });

  it('surplus counts the parts beyond the demand', () => {
    const allocation = (handle: number) => [{ orderId: 'wands', parts: { handle } }];
    expect(surplus(HANDLES, allocation(4))).toBe(0);
    expect(surplus(HANDLES, allocation(1))).toBe(3);
    expect(surplus(HANDLES, [])).toBe(4);
  });
});

describe('plates for several orders', () => {
  const kitPrinter = (name: string, input = kitPlates()) => printerNamed(name, input);
  /** A second "Wands" order, younger than the cat wands. */
  const kit = (remaining: Record<string, number>, priority = 1): SchedulerOrder => ({
    id: 'cat-wand-kit',
    name: 'Cat wand kit',
    queueId: 'wands',
    priority,
    deadline: null,
    standing: false,
    runoutIdleMaxS: null,
    demand: anyColour(remaining),
  });
  const allocateOn = (
    name: string,
    input: SchedulerInput,
    plate = HANDLE_AND_BASE,
    atRisk = new Set<string>(),
  ) => allocate(kitPrinter(name, input), plate, input, demandOf(input.orders), atRisk);

  it('a handle and post base plate gives the handle to the cat wands and the base to the scratching posts', () => {
    expect(allocateOn('Luna', kitPlates())).toEqual([
      { orderId: 'cat-wands', parts: { handle: 1 } },
      { orderId: 'scratching-posts', parts: { base: 1 } },
    ]);
  });

  it('six A clips split between two orders', () => {
    const input = kitPlates();
    const orders = [...input.orders, kit({ clipA: 4 })];
    expect(allocateOn('Luna', { ...input, orders }, CLIPS_A)).toEqual([
      { orderId: 'cat-wands', parts: { clipA: 2 } },
      { orderId: 'cat-wand-kit', parts: { clipA: 4 } },
    ]);
  });

  it('printer-queue orders take parts before a higher-priority order elsewhere', () => {
    // Luna serves "Wands" (priority 2); "Kits" (priority 1) is printed elsewhere.
    const input = kitPlates();
    const queues = [
      ...input.queues.map((q) => (q.id === 'wands' ? { ...q, priority: 2 } : q)),
      { ...(input.queues[0] as SchedulerInput['queues'][number]), id: 'kits', name: 'Kits' },
    ];
    const kits: SchedulerOrder = { ...kit({ handle: 3 }), id: 'kit-order', queueId: 'kits' };
    const orders = [kits, ...input.orders];
    expect(allocateOn('Luna', { ...input, queues, orders }, WAND_HANDLES)).toEqual([
      { orderId: 'cat-wands', parts: { handle: 2 } },
      { orderId: 'kit-order', parts: { handle: 2 } },
    ]);
  });

  it('orders at risk take parts first within a group', () => {
    const input = kitPlates();
    const orders = [...input.orders, kit({ clipA: 5 }, 2)];
    expect(allocateOn('Luna', { ...input, orders }, CLIPS_A, new Set(['cat-wand-kit']))).toEqual([
      { orderId: 'cat-wand-kit', parts: { clipA: 5 } },
      { orderId: 'cat-wands', parts: { clipA: 1 } },
    ]);
  });

  it("a plate that serves only orders outside the printer's queues is no candidate", () => {
    const input = kitPlates();
    const luna = kitPrinter('Luna');
    expect(plateIds(candidatesFor(luna, input, demandOf(input.orders)))).toEqual([
      'wand-handles',
      'handle-and-base',
      'clips-a',
    ]);
    // With nothing else to print, the wait reason is what it was.
    const plates = [POST_BASES];
    expect(candidatesFor(luna, { ...input, plates }, demandOf(input.orders))).toEqual([]);
    expect(waitReasonFor(luna, { ...input, plates }, demandOf(input.orders))).toBe(
      'no_matching_plate',
    );
    const done = [
      { ...CAT_WANDS, demand: anyColour({ handle: 0, clipA: 0 }) },
      ...input.orders.slice(1),
    ];
    expect(waitReasonFor(luna, { ...input, plates, orders: done }, demandOf(done))).toBe(
      'no_demand',
    );
  });

  it('a plate appears once even when two orders need it', () => {
    const input = kitPlates();
    const orders = [...input.orders, kit({ handle: 3, clipA: 4 })];
    const candidates = candidatesFor(kitPrinter('Luna'), { ...input, orders }, demandOf(orders));
    expect(plateIds(candidates)).toEqual(['wand-handles', 'handle-and-base', 'clips-a']);
    expect(candidates.find((c) => c.plate.id === 'clips-a')?.allocation).toEqual([
      { orderId: 'cat-wands', parts: { clipA: 2 } },
      { orderId: 'cat-wand-kit', parts: { clipA: 4 } },
    ]);
  });

  it('the lead order is the first in the allocation', () => {
    const input = kitPlates();
    const [combined] = candidatesFor(kitPrinter('Tiger'), input, demandOf(input.orders)).filter(
      (c) => c.plate.id === 'handle-and-base',
    );
    expect(combined?.allocation).toEqual([
      { orderId: 'scratching-posts', parts: { base: 1 } },
      { orderId: 'cat-wands', parts: { handle: 1 } },
    ]);
    expect(combined?.order.id).toBe('scratching-posts');
    expect(combined?.queue.id).toBe('posts');
  });

  it('onlyAtRisk holds when every part goes to orders at risk', () => {
    const input = kitPlates();
    const candidates = candidatesFor(kitPrinter('Luna'), input, demandOf(input.orders), {
      atRisk: new Set(['cat-wands']),
    });
    const flags = (id: string) => {
      const found = candidates.find((c) => c.plate.id === id);
      return [found?.deadlineAtRisk, found?.onlyAtRisk];
    };
    // Four handles with two left: the surplus does not spoil it.
    expect(flags('wand-handles')).toEqual([true, true]);
    expect(flags('handle-and-base')).toEqual([true, false]);
  });

  it('onlyAtRisk holds for a plate that serves two orders at risk', () => {
    const input = kitPlates();
    const [combined] = candidatesFor(kitPrinter('Luna'), input, demandOf(input.orders), {
      atRisk: new Set(['cat-wands', 'scratching-posts']),
    }).filter((c) => c.plate.id === 'handle-and-base');
    expect(combined?.onlyAtRisk).toBe(true);
  });

  it('a part that goes to no order spoils onlyAtRisk', () => {
    const input = kitPlates();
    const orders = [
      CAT_WANDS,
      { ...(input.orders[1] as SchedulerOrder), demand: anyColour({ base: 0 }) },
    ];
    const [combined] = candidatesFor(kitPrinter('Luna'), { ...input, orders }, demandOf(orders), {
      atRisk: new Set(['cat-wands']),
    }).filter((c) => c.plate.id === 'handle-and-base');
    expect(combined?.allocation).toEqual([{ orderId: 'cat-wands', parts: { handle: 1 } }]);
    expect(combined?.onlyAtRisk).toBe(false);
  });

  it('consume subtracts every share and never goes below zero', () => {
    const input = kitPlates();
    const next = consume(demandOf(input.orders), [
      { orderId: 'cat-wands', parts: { handle: 3 } },
      { orderId: 'scratching-posts', parts: { base: 1 } },
    ]);
    expect(next.get('cat-wands')).toEqual({ handle: 0, clipA: 2 });
    expect(next.get('scratching-posts')).toEqual({ base: 0 });
  });

  it('surplus is what the allocation leaves to no order', () => {
    const input = kitPlates();
    const allocation = allocateOn('Luna', input, WAND_HANDLES);
    expect(allocation).toEqual([{ orderId: 'cat-wands', parts: { handle: 2 } }]);
    expect(surplus(WAND_HANDLES, allocation)).toBe(2);
    expect(surplus(HANDLE_AND_BASE, allocateOn('Luna', input))).toBe(0);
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
      demand: o.demand.map((part) => ({ ...part, count: 0 })),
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

describe('standing needs (scheduler spec 17.2)', () => {
  it('190 feather clips, two to a wand, with a target of 100 wands ask for 10 more', () => {
    expect(standingCount({ targetKits: 100, perKit: 2, stock: 190, running: 0 })).toBe(10);
  });

  it('stock above the target asks for nothing', () => {
    expect(standingCount({ targetKits: 100, perKit: 1, stock: 120, running: 0 })).toBe(0);
  });

  it('running parts count toward the target', () => {
    expect(standingCount({ targetKits: 100, perKit: 1, stock: 70, running: 20 })).toBe(10);
  });
});
