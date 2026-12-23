import { describe, expect, it } from 'vitest';
import { rectangleBed } from '../bed.ts';
import type { PrinterView } from '../hooks.ts';
import type { FilamentProfile } from '../production/model.ts';
import type { VersionSlot } from '../production/plates.ts';
import {
  bedFits,
  bedOverrun,
  fileProfileNote,
  fileStartRefusals,
  heldBefore,
  printerBed,
  spoolFits,
  spoolWarnings,
  startHurdles,
  startRefusals,
  uploadStartRefusals,
  type WarnedSpool,
} from './start-options.ts';

const BED = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
const CAT_TOWER = { id: 'cat-tower', prints: ['cat-tower'], extruders: 1, bed: BED };
const TWINS = { id: 'cat-tower', prints: ['cat-tower'], extruders: 2, bed: BED };
const REACH_230 = { minX: 0, minY: 0, maxX: 230, maxY: 230 };

function view(change: Partial<PrinterView> = {}): PrinterView {
  return {
    mode: 'manual',
    needsCheck: null,
    state: 'idle',
    snapshot: { axisLimits: null, job: { state: 'standby' }, filamentSensors: [] },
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

  it('a plate of a copy profile the printer prints is not of another profile', () => {
    const tiger = { ...CAT_TOWER, prints: ['cat-tower', 'cat-tower-copy'] };
    const answer = refusals({ plateProfileId: 'cat-tower-copy' }, { profile: tiger });
    expect(answer).not.toContain('other_profile');
    expect(refusals({ plateProfileId: 'cat-tower-copy-0.6' }, { profile: tiger })).toContain(
      'other_profile',
    );
  });

  it('a file of another mode than its profile’s is a mismatch; a matching copy file waits', () => {
    const tiger = {
      ...CAT_TOWER,
      prints: ['cat-tower', 'cat-tower-copy'],
      modes: { 'cat-tower-copy': 'copy' as const },
    };
    const copyPlate = { plateProfileId: 'cat-tower-copy' };
    expect(refusals({ ...copyPlate, idexMode: 'copy' }, { profile: tiger })).toEqual(['copy_mode']);
    expect(refusals({ ...copyPlate, idexMode: null }, { profile: tiger })).toEqual([
      'mode_mismatch',
    ]);
    expect(refusals({ idexMode: 'mirror' }, { profile: tiger })).toEqual(['mode_mismatch']);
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

  it('a copy or mirror file on a single profile is a mode mismatch', () => {
    expect(refusals({ idexMode: 'copy' })).toEqual(['mode_mismatch']);
    expect(refusals({ idexMode: 'mirror' })).toEqual(['mode_mismatch']);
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
    fileStartRefusals({ view: printer, openRun, ignoreStrayHeat });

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

  it('a printer without filament holds every start (F213)', () => {
    const sensor = {
      name: 'runout',
      kind: 'switch' as const,
      enabled: true,
      filamentDetected: false,
    };
    const empty = view({
      snapshot: { ...view().snapshot, filamentSensors: [sensor] },
    });
    expect(startHurdles(empty)).toEqual(['no_filament']);
    const off = view({
      snapshot: { ...view().snapshot, filamentSensors: [{ ...sensor, enabled: false }] },
    });
    expect(startHurdles(off)).toEqual([]);
    expect(startHurdles(view({ filamentOut: true }))).toEqual(['no_filament']);
    const since = new Date('2026-12-10T14:20:00Z');
    expect(startHurdles(view({ empty: { since, by: 'by_hand' } }))).toEqual(['no_filament']);
  });

  it('a restart armed after the print holds every start until it went through', () => {
    const since = new Date('2026-11-27T22:10:00Z');
    const waiting = view({ restartAfterPrint: { kind: 'firmware', name: 'Bob', since } });
    expect(startHurdles(waiting)).toEqual(['restart_waiting']);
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
  const spoolOn = (spool: WarnedSpool | null) => new Map(spool === null ? [] : [[0, spool]]);
  const warnings = (spool: { filamentId: string | null; remainingG: number | null } | null) =>
    spoolWarnings({ slots, spools: spoolOn(spool), profiles });

  it('a warning names the tool it is about', () => {
    const twoTools = [
      { slot: 0, filamentProfileId: 'pla', grams: 10, feed: 'tool' as const, nozzleC: null },
      { slot: 1, filamentProfileId: 'pla', grams: 80, feed: 'tool' as const, nozzleC: null },
    ];
    const spools = new Map([
      [0, { filamentId: 'f-black', remainingG: 500 }],
      [1, { filamentId: 'f-black', remainingG: 30 }],
    ]);
    const answer = spoolWarnings({ slots: twoTools, spools, profiles });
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

  it('30 g left for 45 g warns', () => {
    expect(warnings({ filamentId: 'f-black', remainingG: 30 })).toEqual([
      { kind: 'may_run_short', slot: 0, remainingG: 30, neededG: 45 },
    ]);
  });

  it('counts the need with the density on the printer, not the slicer’s', () => {
    const [slot] = slots;
    if (slot === undefined) throw new Error('No slot');
    const on = (density: number | null, remainingG: number | null = 230) =>
      spoolWarnings({
        slots: [{ ...slot, grams: 236, slicerDensity: 1.27 }],
        spools: spoolOn({ filamentId: 'f-black', remainingG }),
        profiles,
        densityOf: () => density,
      });
    // Whiskers takes 233 g of the slicer's 236 g, Tom 227 g.
    expect(on(1.256)).toEqual([
      { kind: 'may_run_short', slot: 0, remainingG: 230, neededG: expect.closeTo(233.4, 1) },
    ]);
    expect(on(1.219)).toEqual([]);
    expect(on(null)).toMatchObject([{ neededG: 236 }]);
    expect(on(1.219, 0)).toMatchObject([{ remainingG: 0 }]);
    expect(on(1.219, null)).toEqual([]);
  });
});

describe('a one-off print', () => {
  it('a one-off file on a printing printer is refused', () => {
    const answer = fileStartRefusals({
      view: view({ state: 'printing' }),
      openRun: false,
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
    expect(refused({ idexMode: 'copy' })).toEqual(['mode_mismatch']);
  });

  it('is refused when the printer is, with the same words as any start', () => {
    expect(refused({}, { view: view({ state: 'printing' }) })).toEqual(['printing']);
    expect(refused({}, { openRun: true })).toEqual(['start_in_progress']);
    expect(refused({}, { profile: null })).toEqual(['other_profile']);
  });

  it('a filament change at a pause needs a plate', () => {
    const change = { toSlot: 1, share: 0.4, position: 0.4 };
    expect(refused({ pauseChanges: [change] })).toEqual(['one_off_pause_change']);
    expect(refused({ pauseChanges: [change], idexMode: 'mirror' })).toEqual([
      'mode_mismatch',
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
