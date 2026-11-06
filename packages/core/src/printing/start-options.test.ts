import { describe, expect, it } from 'vitest';
import { rectangleBed } from '../bed.ts';
import type { PrinterView } from '../hooks.ts';
import type { ColourRule } from '../production/colour-rules.ts';
import type { Batch, FilamentProfile, Order } from '../production/model.ts';
import type { OrderBook } from '../production/order-book.ts';
import type { RoleSlot, VersionSlot } from '../production/plates.ts';
import {
  bedFits,
  fileProfileNote,
  fileStartRefusals,
  proposeAllocation,
  spoolWarnings,
  startHurdles,
  startRefusals,
} from './start-options.ts';

const BED = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
const CAT_TOWER = { id: 'cat-tower', extruders: 1, bed: BED };
const TWINS = { id: 'cat-tower', extruders: 2, bed: BED };

function view(change: Partial<PrinterView> = {}): PrinterView {
  return { mode: 'manual', needsCheck: null, state: 'idle', ...change } as PrinterView;
}

function version(change = {}) {
  return {
    plateProfileId: 'cat-tower',
    hasFile: true,
    slots: [{ feed: 'tool' as const }],
    objects: [{ outline: [[10, 10] as [number, number], [50, 50] as [number, number]] }],
    idexMode: null,
    ...change,
  };
}

const refusals = (versionChange = {}, change = {}) =>
  startRefusals({
    view: view(),
    profile: CAT_TOWER,
    version: version(versionChange),
    openRun: false,
    writesAllowed: true,
    ...change,
  });

describe('startRefusals', () => {
  it('a printable plate on a free printer has no refusals', () => {
    expect(refusals()).toEqual([]);
  });

  it('a file sliced for Kitten Mini 0.6 is refused on Luna', () => {
    expect(refusals({ plateProfileId: 'kitten-mini' })).toContain('other_profile');
  });

  it('a printer without a profile is refused', () => {
    expect(refusals({}, { profile: null })).toContain('other_profile');
  });

  it('objects past the bed edge are refused', () => {
    expect(refusals({ objects: [{ outline: [[300, 10]] }] })).toContain('bed_too_small');
  });

  it('a two-tool file is refused on a one-tool profile', () => {
    expect(refusals({ slots: [{ feed: 'tool' }, { feed: 'tool' }] })).toContain('too_many_tools');
  });

  it('a two-tool file is refused on Twins in Part 1 with several_tools', () => {
    const answer = refusals({ slots: [{ feed: 'tool' }, { feed: 'tool' }] }, { profile: TWINS });
    expect(answer).toEqual(['several_tools']);
  });

  it('a pause change is one tool', () => {
    expect(refusals({ slots: [{ feed: 'tool' }, { feed: 'pause' }] })).toEqual([]);
  });

  it('a version without a file is refused', () => {
    expect(refusals({ hasFile: false })).toContain('no_file');
  });

  it('a waiting upload is refused', () => {
    expect(refusals({ waitingUpload: true })).toContain('waiting_upload');
  });

  it('copy mode is refused', () => {
    expect(refusals({ idexMode: 'copy' })).toContain('copy_mode');
    expect(refusals({ idexMode: 'mirror' })).toContain('copy_mode');
  });

  it('a printing printer is refused', () => {
    expect(refusals({}, { view: view({ state: 'printing' }) })).toEqual(['printing']);
  });

  it.each([
    ['offline', 'offline'],
    ['error', 'offline'],
    ['paused', 'paused'],
    ['heating', 'heating'],
  ] as const)('a printer %s is refused as %s', (state, refusal) => {
    expect(refusals({}, { view: view({ state }) })).toEqual([refusal]);
  });

  it('a printer out of service is refused', () => {
    expect(refusals({}, { view: view({ mode: 'out_of_service' }) })).toEqual(['out_of_service']);
  });

  it('an open run is refused as a start in progress', () => {
    expect(refusals({}, { openRun: true })).toEqual(['start_in_progress']);
  });

  it('a printer this server may not write to is refused', () => {
    expect(refusals({}, { writesAllowed: false })).toEqual(['print_writes_off']);
  });
});

describe('startHurdles', () => {
  it('a printer that needs a check shows the check window, not a refusal', () => {
    const waiting = view({ needsCheck: { reason: 'restart' } });
    expect(startHurdles(waiting)).toEqual(['needs_check']);
    expect(refusals({}, { view: waiting })).toEqual([]);
  });

  it('a plate that waits to be cleared is a hurdle too', () => {
    const waiting = view({ state: 'awaiting_clear' });
    expect(startHurdles(waiting)).toEqual(['not_cleared']);
    expect(refusals({}, { view: waiting })).toEqual([]);
  });
});

describe('bedFits', () => {
  it('objects without an outline do not count', () => {
    expect(bedFits([], BED)).toBe(true);
  });

  it('an object inside fits, and one outside does not', () => {
    expect(
      bedFits(
        [
          [
            [10, 10],
            [200, 200],
          ],
        ],
        BED,
      ),
    ).toBe(true);
    expect(
      bedFits(
        [
          [
            [10, 10],
            [221, 200],
          ],
        ],
        BED,
      ),
    ).toBe(false);
  });

  it('an object over the excluded corner does not fit', () => {
    const bed = {
      ...BED,
      exclude: [
        [0, 0],
        [20, 0],
        [20, 20],
        [0, 20],
      ] as Array<[number, number]>,
    };
    expect(
      bedFits(
        [
          [
            [10, 10],
            [30, 30],
          ],
        ],
        bed,
      ),
    ).toBe(false);
    expect(
      bedFits(
        [
          [
            [25, 25],
            [30, 30],
          ],
        ],
        bed,
      ),
    ).toBe(true);
  });
});

const order = (id: string, parts: Order['parts'] = [], change: Partial<Order> = {}): Order => ({
  id,
  name: id,
  queueId: 'main',
  priority: 1,
  deadline: null,
  customerId: null,
  target: { kind: 'part', partId: 'handle', count: 10 },
  batchSize: 10,
  state: 'active',
  parts,
  createdAt: new Date('2026-11-01T10:00:00Z'),
  ...change,
});

const batch = (id: string, orderId: string, partId: string): Batch =>
  ({
    id,
    orderId,
    number: 1,
    quantity: 10,
    state: 'open',
    parts: [{ partId, required: 10, margin: 0 }],
    openedAt: new Date('2026-11-01T10:00:00Z'),
    completedAt: null,
    closedAt: null,
    closedBy: null,
  }) as unknown as Batch;

function bookOf(orders: Order[], batches: Batch[]): OrderBook {
  return {
    orders,
    batches,
    lots: [],
    queuePriority: { main: 1 },
    bom: {},
    world: () => ({
      filaments: [],
      namedOf: (id: string) => (id === 'f-pink' ? 'pink' : 'black'),
      deltaE: 2,
    }),
    namedOf: (id: string) => (id === 'f-pink' ? 'pink' : 'black'),
    stock: 'on',
    lastBatchNumber: {},
  } as unknown as OrderBook;
}

describe('proposeAllocation', () => {
  const book = bookOf(
    [order('cat-wands'), order('posts', [], { createdAt: new Date('2026-11-02T10:00:00Z') })],
    [batch('b-wand', 'cat-wands', 'handle'), batch('b-post', 'posts', 'base')],
  );
  const plate = {
    yields: { handle: 1, base: 1 },
    filaments: { handle: {}, base: {} },
  };

  it('the allocation of a handle and a scratching post base gives two lines in two orders', () => {
    expect(proposeAllocation(book, new Map(), plate, null)).toEqual([
      { orderId: 'cat-wands', batchId: 'b-wand', partId: 'handle', count: 1 },
      { orderId: 'posts', batchId: 'b-post', partId: 'base', count: 1 },
    ]);
  });

  it('started from an order, that order comes first', () => {
    const both = bookOf(
      [order('cat-wands'), order('posts', [], { createdAt: new Date('2026-11-02T10:00:00Z') })],
      [batch('b-wand', 'cat-wands', 'handle'), batch('b-post', 'posts', 'handle')],
    );
    const lines = proposeAllocation(
      both,
      new Map(),
      { yields: { handle: 1 }, filaments: {} },
      'posts',
    );
    expect(lines).toEqual([{ orderId: 'posts', batchId: 'b-post', partId: 'handle', count: 1 }]);
  });
});

describe('spoolWarnings', () => {
  const slots: VersionSlot[] = [{ slot: 0, filamentProfileId: 'pla', grams: 45, feed: 'tool' }];
  const profiles: FilamentProfile[] = [
    {
      id: 'pla',
      name: 'Cat PLA Black',
      printerProfileId: 'cat-tower',
      material: 'PLA',
      filamentIds: ['f-black'],
    },
  ];
  const roles: RoleSlot[] = [{ partId: 'ears', roleId: 'ears-colour', slot: 0 }];
  const blackOnly: ColourRule = {
    roleId: 'ears-colour',
    materials: null,
    mode: 'named',
    values: ['black'],
    mixing: false,
  };
  const book = bookOf(
    [order('cafe', [{ partId: 'ears', rules: [blackOnly] }] as Order['parts'])],
    [batch('b2', 'cafe', 'ears')],
  );
  const warnings = (
    spool: { filamentId: string | null; remainingG: number | null } | null,
    lines = [],
  ) => spoolWarnings({ slots, spool, profiles, lines, book, roles });

  it('a linked spool with enough left gives no warning', () => {
    expect(warnings({ filamentId: 'f-black', remainingG: 500 })).toEqual([]);
  });

  it('no spool gives no warning', () => {
    expect(warnings(null)).toEqual([]);
  });

  it('a spool whose filament is not linked warns', () => {
    expect(warnings({ filamentId: 'f-other', remainingG: 500 })).toEqual([
      { kind: 'not_linked', slot: 0, filamentId: 'f-other', profileId: 'pla' },
    ]);
  });

  it('pink ears refused by batch 2 of Cat Café warn', () => {
    const lines = [{ orderId: 'cafe', batchId: 'b2', partId: 'ears', count: 1 }];
    const answer = spoolWarnings({
      slots,
      spool: { filamentId: 'f-pink', remainingG: 500 },
      profiles: [{ ...(profiles[0] as FilamentProfile), filamentIds: ['f-pink'] }],
      lines,
      book,
      roles,
    });
    expect(answer).toEqual([
      {
        kind: 'colour_refused',
        slot: 0,
        orderId: 'cafe',
        batchId: 'b2',
        partId: 'ears',
        roleId: 'ears-colour',
      },
    ]);
  });

  it('30 g left for 45 g warns', () => {
    expect(warnings({ filamentId: 'f-black', remainingG: 30 })).toEqual([
      { kind: 'may_run_short', slot: 0, remainingG: 30, neededG: 45 },
    ]);
  });
});

describe('a one-off print', () => {
  it('a one-off file on a printing printer is refused', () => {
    const answer = fileStartRefusals({
      view: view({ state: 'printing' }),
      openRun: false,
      writesAllowed: true,
    });
    expect(answer).toEqual(['printing']);
  });

  it('a 0.4 mm file on a 0.4 mm profile matches and an unknown nozzle gives matches null', () => {
    expect(fileProfileNote(0.4, 0.4).matches).toBe(true);
    expect(fileProfileNote(0.6, 0.4).matches).toBe(false);
    expect(fileProfileNote(null, 0.4).matches).toBeNull();
    expect(fileProfileNote(0.4, null).matches).toBeNull();
  });
});
