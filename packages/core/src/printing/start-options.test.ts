import { describe, expect, it } from 'vitest';
import { rectangleBed } from '../bed.ts';
import type { PrinterView } from '../hooks.ts';
import type { ColourRule } from '../production/colour-rules.ts';
import type { Batch, FilamentProfile, Order } from '../production/model.ts';
import type { OrderBook } from '../production/order-book.ts';
import type { RoleSlot, VersionSlot } from '../production/plates.ts';
import {
  bedFits,
  bedOverrun,
  fileProfileNote,
  fileStartRefusals,
  heldBefore,
  printerBed,
  proposeAllocation,
  reservationLines,
  spoolFits,
  spoolWarnings,
  startHurdles,
  startRefusals,
  uploadStartRefusals,
  type WarnedSpool,
} from './start-options.ts';

const BED = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
const CAT_TOWER = { id: 'cat-tower', extruders: 1, bed: BED };
const TWINS = { id: 'cat-tower', extruders: 2, bed: BED };
const REACH_230 = { minX: 0, minY: 0, maxX: 230, maxY: 230 };

function view(change: Partial<PrinterView> = {}): PrinterView {
  return {
    mode: 'manual',
    needsCheck: null,
    state: 'idle',
    snapshot: { axisLimits: null, job: { state: 'standby' } },
    ...change,
  } as PrinterView;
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

describe('printerBed', () => {
  it('a rectangular catalog bed gives way to the reported limits, its exclusion kept', () => {
    const purge: [number, number][] = [
      [0, 0],
      [20, 0],
      [20, 20],
      [0, 20],
    ];
    expect(printerBed({ ...BED, exclude: purge }, { ...REACH_230, minX: -4 })).toEqual({
      polygon: [
        [-4, 0],
        [230, 0],
        [230, 230],
        [-4, 230],
      ],
      exclude: purge,
      maxHeight: 250,
    });
  });

  it('without limits the catalog bed stays', () => {
    expect(printerBed(BED, null)).toBe(BED);
  });

  it('a round bed stays, as a delta reports the square around it', () => {
    const round = {
      polygon: Array.from({ length: 16 }, (_, index): [number, number] => {
        const angle = (index / 16) * 2 * Math.PI;
        return [100 * Math.cos(angle), 100 * Math.sin(angle)];
      }),
      exclude: [],
      maxHeight: 250,
    };
    const square = { minX: -100, minY: -100, maxX: 100, maxY: 100 };
    expect(printerBed(round, square)).toBe(round);
  });
});

describe('bedOverrun', () => {
  it('names the far edge the objects pass, with both numbers', () => {
    expect(
      bedOverrun(
        [
          [
            [10, 10],
            [229, 50],
          ],
        ],
        BED,
      ),
    ).toEqual({
      axis: 'x',
      side: 'max',
      objectsMm: 229,
      printerMm: 220,
    });
  });

  it('names the near edge for objects below the origin', () => {
    expect(
      bedOverrun(
        [
          [
            [10, -6],
            [50, 50],
          ],
        ],
        BED,
      ),
    ).toEqual({
      axis: 'y',
      side: 'min',
      objectsMm: -6,
      printerMm: 0,
    });
  });

  it('takes the axis passed by the most', () => {
    expect(bedOverrun([[[225, 240]]], BED)).toMatchObject({ axis: 'y', objectsMm: 240 });
  });

  it('has nothing to say about objects inside the outline', () => {
    expect(bedOverrun([[[10, 10]]], BED)).toBeNull();
    expect(bedOverrun([], BED)).toBeNull();
  });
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

  it('a printer that reaches past the catalog bed takes objects up to its own limit', () => {
    const wide = view({ snapshot: { axisLimits: REACH_230 } } as Partial<PrinterView>);
    const answer = refusals({ objects: [{ outline: [[229, 10]] }] }, { view: wide });
    expect(answer).not.toContain('bed_too_small');
  });

  it('a printer that reaches less than the catalog bed refuses what the bed would hold', () => {
    const narrow = view({
      snapshot: { axisLimits: { minX: 0, minY: 0, maxX: 200, maxY: 200 } },
    } as Partial<PrinterView>);
    const answer = refusals({ objects: [{ outline: [[210, 10]] }] }, { view: narrow });
    expect(answer).toContain('bed_too_small');
  });

  it('a printer that reports nothing is checked against the catalog bed', () => {
    expect(refusals({ objects: [{ outline: [[229, 10]] }] })).toContain('bed_too_small');
  });

  it('a two-tool file is refused on a one-tool profile', () => {
    expect(refusals({ slots: [{ feed: 'tool' }, { feed: 'tool' }] })).toContain('too_many_tools');
  });

  it('a two-tool file starts on Twins', () => {
    const answer = refusals({ slots: [{ feed: 'tool' }, { feed: 'tool' }] }, { profile: TWINS });
    expect(answer).toEqual([]);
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

describe('stray heat', () => {
  const heater = { id: 'heater_bed', kind: 'bed', temperature: 70, target: 70 };
  const hot = (job: string) =>
    view({
      state: 'heating',
      snapshot: {
        connection: 'online',
        klippy: 'ready',
        heaters: [heater],
        job: { state: job },
        axisLimits: null,
      },
    } as unknown as Partial<PrinterView>);
  const refused = (printer: PrinterView, openRun = false, ignoreStrayHeat = true) =>
    fileStartRefusals({ view: printer, openRun, writesAllowed: true, ignoreStrayHeat });

  it('is refused until a person ignores it', () => {
    expect(refused(hot('error'), false, false)).toEqual(['heating']);
    expect(refused(hot('error'))).toEqual([]);
    expect(refusals({}, { view: hot('error'), ignoreStrayHeat: true, openRun: false })).toEqual([]);
  });

  it('a print heating for its start is refused as printing, not as heat for something else', () => {
    expect(refused(hot('printing'))).toEqual(['printing']);
    expect(refused(hot('printing'), false, false)).toEqual(['printing']);
  });

  it('a heating that belongs to a run is refused as the start in progress alone', () => {
    expect(refused(hot('standby'), true)).toEqual(['start_in_progress']);
    expect(refused(hot('standby'), true, false)).toEqual(['start_in_progress']);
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
  const slots: VersionSlot[] = [
    { slot: 0, filamentProfileId: 'pla', grams: 45, feed: 'tool', nozzleC: null },
  ];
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
  const spoolOn = (spool: WarnedSpool | null) => new Map(spool === null ? [] : [[0, spool]]);
  const warnings = (
    spool: { filamentId: string | null; remainingG: number | null } | null,
    lines = [],
  ) => spoolWarnings({ slots, spools: spoolOn(spool), profiles, lines, book, roles });

  it('a colour rule on a slot loaded at a pause does not stop a reservation', () => {
    const plate = {
      yields: { ears: 1 },
      roles: [{ partId: 'ears', roleId: 'ears-colour', slot: 1 }],
      slots: [
        { slot: 0, feed: 'pause' as const },
        { slot: 1, feed: 'pause' as const },
      ],
    };
    const lines = reservationLines(
      book,
      new Map(),
      plate,
      { allocation: [{ orderId: 'cafe', parts: { ears: 1 } }], leadOrderId: 'cafe' },
      [{ slot: 0, filamentId: 'f-grey' }],
    );
    expect(lines).toEqual([{ orderId: 'cafe', batchId: 'b2', partId: 'ears', count: 1 }]);
  });

  it('a warning names the tool it is about', () => {
    const twoTools = [
      { slot: 0, filamentProfileId: 'pla', grams: 10, feed: 'tool' as const, nozzleC: null },
      { slot: 1, filamentProfileId: 'pla', grams: 80, feed: 'tool' as const, nozzleC: null },
    ];
    const spools = new Map([
      [0, { filamentId: 'f-black', remainingG: 500 }],
      [1, { filamentId: 'f-black', remainingG: 30 }],
    ]);
    const answer = spoolWarnings({ slots: twoTools, spools, profiles, lines: [], book, roles: [] });
    expect(answer).toContainEqual({ kind: 'may_run_short', slot: 1, remainingG: 30, neededG: 80 });
    expect(answer.filter((warning) => warning.slot === 0)).toEqual([]);
  });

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
      spools: spoolOn({ filamentId: 'f-pink', remainingG: 500 }),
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

describe('a one-off upload', () => {
  const upload = (change = {}) => ({
    profileId: 'cat-tower',
    slots: [{ feed: 'tool' as const }],
    objects: [{ outline: [[10, 10] as [number, number], [50, 50] as [number, number]] }],
    idexMode: null,
    pauseChanges: [],
    ...change,
  });
  const refused = (uploadChange = {}, change = {}) =>
    uploadStartRefusals({
      view: view(),
      profile: CAT_TOWER,
      upload: upload(uploadChange),
      openRun: false,
      writesAllowed: true,
      ...change,
    });

  it('a file that fits the printer starts, with no plate or file to ask for', () => {
    expect(refused()).toEqual([]);
  });

  it('is refused for the profile, the bed, the tools and the copy mode as a version is', () => {
    expect(refused({ profileId: 'kitten-mini' })).toEqual(['other_profile']);
    expect(refused({ profileId: null })).toEqual(['other_profile']);
    expect(
      refused({
        objects: [
          {
            outline: [
              [10, 10],
              [229, 50],
            ],
          },
        ],
      }),
    ).toEqual(['bed_too_small']);
    expect(refused({ slots: [{ feed: 'tool' }, { feed: 'tool' }] })).toEqual(['too_many_tools']);
    expect(refused({ idexMode: 'copy' })).toEqual(['copy_mode']);
  });

  it('is refused when the printer is, with the same words as any start', () => {
    expect(refused({}, { view: view({ state: 'printing' }) })).toEqual(['printing']);
    expect(refused({}, { openRun: true })).toEqual(['start_in_progress']);
    expect(refused({}, { writesAllowed: false })).toEqual(['print_writes_off']);
    expect(refused({}, { profile: null })).toEqual(['other_profile']);
  });

  it('a filament change at a pause needs a plate', () => {
    const change = { toSlot: 1, share: 0.4, position: 0.4 };
    expect(refused({ pauseChanges: [change] })).toEqual(['one_off_pause_change']);
    expect(refused({ pauseChanges: [change], idexMode: 'mirror' })).toEqual([
      'copy_mode',
      'one_off_pause_change',
    ]);
  });
});

describe('spoolFits', () => {
  const profile = { filamentIds: ['pla-black'], material: 'PLA' };

  it('knows nothing without a spool or a profile', () => {
    expect(spoolFits(null, profile)).toBeNull();
    expect(spoolFits({ filamentId: 'pla-black', material: 'PLA' }, undefined)).toBeNull();
  });

  it('takes a spool of a linked filament and no other', () => {
    expect(spoolFits({ filamentId: 'pla-black', material: 'PLA' }, profile)).toBe(true);
    expect(spoolFits({ filamentId: 'petg-red', material: 'PETG' }, profile)).toBe(false);
  });

  it('compares a spool entered by hand by its material', () => {
    expect(spoolFits({ filamentId: null, material: 'pla' }, profile)).toBe(true);
    expect(spoolFits({ filamentId: null, material: 'PETG' }, profile)).toBe(false);
  });
});

describe('heldBefore', () => {
  const versions = [
    { id: 'one', number: 1 },
    { id: 'two', number: 2 },
    { id: 'three', number: 3 },
  ];

  it('finds the newest older version on the printer', () => {
    const held = [{ versionId: 'one' }, { versionId: 'two' }, { versionId: null }];
    expect(heldBefore(versions, 3, held)).toBe(2);
  });

  it('ignores the version itself', () => {
    expect(heldBefore(versions, 3, [{ versionId: 'three' }])).toBeNull();
  });
});
