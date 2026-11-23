import { addDays, localToInstant } from '../../local-time.ts';
import type { Presence } from '../../presence/model.ts';
import type { SchedulerInput, SchedulerOrder, SchedulerPlate, SchedulerPrinter } from '../model.ts';
import { anyColour, ORANGE_PLA, oneSlot } from './filament.ts';

/**
 * The farm of the scheduler spec's worked example (section 10), as a decision input. Every engine
 * test treats it as ground truth, so it follows spec 10.1 to 10.3 to the number:
 *
 * - eight printers on one inverter that heats four beds at once, each pre-heat ten minutes; Luna,
 *   Mittens, Socks and Tiger have large beds, Ginger, Nala, Pumpkin and Smokey small ones; every
 *   printer serves both queues and has orange PLA loaded;
 * - Wands (1): Cat wands (1), 32 handles left, "Wand handles x4", 3 h 15 min, fits all;
 *   Toys (2): Laser mice (1), 48 shells left, "Laser mouse shells x8", 1 h 30 min, fits all;
 *   Toys (2): Scratching posts (2), 4 bases left, "Scratching post base", 10 h, large beds;
 * - the operator is there 20:00 to 20:20, 22:00 to 23:00 and from 08:00 the next day; minimum
 *   interval 90 minutes, tolerance 20 minutes, N = 2 hours, step by step; clearing takes no time.
 *
 * Wall times are in Europe/Paris on Thursday 5 November 2026. Every printer shares one profile, since
 * the spec's plates fit all of them; the bed size is a tag that only the post base requires. The
 * slicer's start mesh and the cooling time are 0, as the spec's times leave them out.
 */
export const WORKED_EXAMPLE_ZONE = 'Europe/Paris';
export const WORKED_EXAMPLE_DATE = '2026-11-05';

/** A wall time of the example: on its date, or `days` later. */
export function exampleTime(hhmm: string, days = 0): Date {
  return localToInstant(addDays(WORKED_EXAMPLE_DATE, days), hhmm, WORKED_EXAMPLE_ZONE);
}

/** 20:00 on the example's evening, when the operator clears every printer. */
export const WORKED_EXAMPLE_NOW = exampleTime('20:00');

const MIN = 60;
const PROFILE = 'cat-0.4';
export const LARGE = ['Luna', 'Mittens', 'Socks', 'Tiger'] as const;
export const SMALL = ['Ginger', 'Nala', 'Pumpkin', 'Smokey'] as const;

const plate = (
  id: string,
  name: string,
  durationS: number,
  part: string,
  count: number,
  requiredTags: string[],
): SchedulerPlate => ({
  id,
  versionId: `${id}-v1`,
  name,
  profileId: PROFILE,
  requiredTags,
  durationS,
  filamentG: 100,
  bedTempC: 60,
  yields: { [part]: count },
  historyS: null,
  hassle: 'normal',
  ...oneSlot({ [part]: count }, 100),
});

export const HANDLES = plate('handles', 'Wand handles x4', 195 * MIN, 'handle', 4, []);
export const MICE = plate('mice', 'Laser mouse shells x8', 90 * MIN, 'mouse-shell', 8, []);
/** Not on the example's list: a shorter plate of the same part, for tests of ending together. */
export const MICE_SHORT = plate(
  'mice-short',
  'Laser mouse shells, fast',
  60 * MIN,
  'mouse-shell',
  8,
  [],
);
export const POST = plate('post', 'Scratching post base', 600 * MIN, 'post-base', 1, ['large']);

const order = (
  id: string,
  name: string,
  queueId: string,
  priority: number,
  part: string,
  remaining: number,
): SchedulerOrder => ({
  id,
  name,
  queueId,
  priority,
  deadline: null,
  standing: false,
  runoutIdleMaxS: null,
  demand: anyColour({ [part]: remaining }),
});

const printer = (name: string, size: 'large' | 'small'): SchedulerPrinter => ({
  id: name.toLowerCase(),
  name,
  locationId: 'farm',
  placeId: null,
  tags: [size],
  profileId: PROFILE,
  queueIds: ['wands', 'toys'],
  power: { sourceId: 'inverter', cost: 1 },
  preheatS: 10 * MIN,
  startMeshS: 0,
  coolingS: 0,
  spool: {
    id: `spool-${name.toLowerCase()}`,
    filamentId: ORANGE_PLA,
    material: 'PLA',
    colour: 'orange',
    remainingG: 1000,
    initialG: 1000,
    source: 'spoolman',
  },
  state: { kind: 'ready' },
  settings: {
    swapThresholdS: 120 * MIN,
    swapStrategy: 'step_by_step',
    reservationMinSavingS: 15 * MIN,
    runoutIdleMaxS: Number.POSITIVE_INFINITY,
  },
  measurement: null,
});

const present = (from: Date, to: Date): Presence => ({
  locationId: 'farm',
  userId: 'whiskers',
  from,
  to,
});

/** The worked example's farm at `now`, 20:00 on its evening unless a test moves it. */
export function workedExample(now: Date = WORKED_EXAMPLE_NOW): SchedulerInput {
  const printers = [
    ...LARGE.map((name) => printer(name, 'large')),
    ...SMALL.map((name) => printer(name, 'small')),
  ];
  return {
    now,
    printers,
    plates: [HANDLES, MICE, POST],
    queues: [
      {
        id: 'wands',
        name: 'Wands',
        priority: 1,
        partsOrder: 'balanced_kits',
        printerIds: printers.map((p) => p.id),
      },
      {
        id: 'toys',
        name: 'Toys',
        priority: 2,
        partsOrder: 'balanced_kits',
        printerIds: printers.map((p) => p.id),
      },
    ],
    orders: [
      order('wands', 'Cat wands', 'wands', 1, 'handle', 32),
      order('mice', 'Laser mice', 'toys', 1, 'mouse-shell', 48),
      order('posts', 'Scratching posts', 'toys', 2, 'post-base', 4),
    ],
    spareSpools: [],
    powerSources: [{ id: 'inverter', locationId: 'farm', name: 'Inverter', capacity: 4 }],
    powerHolds: [],
    presence: [
      present(exampleTime('20:00'), exampleTime('20:20')),
      present(exampleTime('22:00'), exampleTime('23:00')),
      present(exampleTime('08:00', 1), exampleTime('20:00', 1)),
    ],
    people: { whiskers: { name: 'Whiskers' } },
    farmValues: {
      intervalS: 90 * MIN,
      toleranceS: 20 * MIN,
      idleAllowance: 0,
      clearMinS: 0,
      clearMaxS: 0,
      spoolChangeMaxS: 300,
    },
    lastVisitAt: { farm: null },
    zones: { farm: WORKED_EXAMPLE_ZONE },
    farmZone: WORKED_EXAMPLE_ZONE,
    blocks: [],
    runoutPolicy: 'product_first',
    avoidRunoutsOn: {},
    blockMargin: { share: 0.05, minS: 10 * MIN },
    fullSpoolG: 1000,
    deadlineMarginShare: 0.2,
  };
}
