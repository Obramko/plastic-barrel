import type { SchedulerInput, SchedulerOrder, SchedulerPlate, SchedulerPrinter } from '../model.ts';
import { anyColour, ORANGE_PLA, oneSlot } from './filament.ts';
import { exampleTime, WORKED_EXAMPLE_NOW, WORKED_EXAMPLE_ZONE } from './worked-example.ts';

/**
 * A small farm where one plate serves several orders (scheduler spec 9.5 to 9.8):
 *
 * - Wands (1): Cat wands (1), 2 handles and 2 A clips left; Posts (2): Scratching posts (1), 1 base
 *   left;
 * - "Wand handles x4" (3 h 5 min), "Handle + post base" (2 h 30 min), "Clips A x6" (1 h 30 min) and
 *   "Post bases x2" (10 h), all on one profile and orange PLA;
 * - Luna serves Wands and Tiger serves Posts; both pre-heat in ten minutes and draw no power limit;
 * - the operator is there 20:00 to 20:20, 22:00 to 23:00 and from 08:00 the next day, as in the
 *   worked example, and the same evening (Thursday 5 November 2026, Europe/Paris).
 */
const MIN = 60;
const PROFILE = 'cat-0.4';

const plate = (
  id: string,
  name: string,
  durationS: number,
  yields: Record<string, number>,
): SchedulerPlate => ({
  id,
  versionId: `${id}-v1`,
  name,
  profileId: PROFILE,
  requiredTags: [],
  durationS,
  filamentG: 100,
  bedTempC: 60,
  yields,
  historyS: null,
  hassle: 'normal',
  ...oneSlot(yields, 100),
});

export const WAND_HANDLES = plate('wand-handles', 'Wand handles x4', 185 * MIN, { handle: 4 });
export const HANDLE_AND_BASE = plate('handle-and-base', 'Handle + post base', 150 * MIN, {
  handle: 1,
  base: 1,
});
export const CLIPS_A = plate('clips-a', 'Clips A x6', 90 * MIN, { clipA: 6 });
export const POST_BASES = plate('post-bases', 'Post bases x2', 600 * MIN, { base: 2 });

export const CAT_WANDS: SchedulerOrder = {
  id: 'cat-wands',
  name: 'Cat wands',
  queueId: 'wands',
  priority: 1,
  deadline: null,
  standing: false,
  runoutIdleMaxS: null,
  demand: anyColour({ handle: 2, clipA: 2 }),
};

export const SCRATCHING_POSTS: SchedulerOrder = {
  id: 'scratching-posts',
  name: 'Scratching posts',
  queueId: 'posts',
  priority: 1,
  deadline: null,
  standing: false,
  runoutIdleMaxS: null,
  demand: anyColour({ base: 1 }),
};

const printer = (name: string, queueIds: string[]): SchedulerPrinter => ({
  id: name.toLowerCase(),
  name,
  locationId: 'farm',
  placeId: null,
  tags: [],
  profileId: PROFILE,
  queueIds,
  power: null,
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

/** The farm at `now`, 20:00 on the evening unless a test moves it. */
export function kitPlates(now: Date = WORKED_EXAMPLE_NOW): SchedulerInput {
  const present = (from: Date, to: Date) => ({
    locationId: 'farm',
    userId: 'whiskers',
    from,
    to,
  });
  return {
    now,
    printers: [printer('Luna', ['wands']), printer('Tiger', ['posts'])],
    plates: [WAND_HANDLES, HANDLE_AND_BASE, CLIPS_A, POST_BASES],
    queues: [
      {
        id: 'wands',
        name: 'Wands',
        priority: 1,
        partsOrder: 'balanced_kits',
        printerIds: ['luna'],
      },
      {
        id: 'posts',
        name: 'Posts',
        priority: 2,
        partsOrder: 'balanced_kits',
        printerIds: ['tiger'],
      },
    ],
    orders: [CAT_WANDS, SCRATCHING_POSTS],
    spareSpools: [],
    powerSources: [],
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
