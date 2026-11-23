import type { Presence } from '../../presence/model.ts';
import type { SchedulerInput, SchedulerPlate, SchedulerPrinter } from '../model.ts';
import { anyColour, oneSlot } from './filament.ts';

const ORANGE_PETG = 'orange-petg';

const plate = (
  id: string,
  name: string,
  profileId: string,
  durationS: number,
  historyS: number | null,
  hassle: SchedulerPlate['hassle'],
  filamentG: number,
  bedTempC: number,
  yields: Record<string, number>,
): SchedulerPlate => ({
  id,
  versionId: `${id}-v1`,
  name,
  profileId,
  requiredTags: [],
  durationS,
  historyS,
  hassle,
  filamentG,
  bedTempC,
  yields,
  ...oneSlot(yields, filamentG, 'PETG', [ORANGE_PETG]),
});

/** Every plate the farm had sliced that morning, with its print time from history where known. */
const PLATES: SchedulerPlate[] = [
  plate('rod-x1-small', 'Wand rod x1 (small bed)', 'small', 9695, 7721, 'normal', 121.77, 75, {
    rod: 1,
  }),
  plate(
    'handle-x10-closed',
    'Wand handle x10 (closed bed)',
    'closed',
    4065,
    3839,
    'hassle',
    67.59,
    75,
    { handle: 10 },
  ),
  plate(
    'post-x1-closed',
    'Scratching post x1 (closed bed)',
    'closed',
    8814,
    7838,
    'normal',
    117.89,
    75,
    { post: 1 },
  ),
  plate('rod-x1-closed', 'Wand rod x1 (closed bed)', 'closed', 8295, 7062, 'normal', 122.26, 75, {
    rod: 1,
  }),
  plate(
    'post-x2-closed',
    'Scratching post x2 (closed bed)',
    'closed',
    17976,
    null,
    'normal',
    236.67,
    75,
    { post: 2 },
  ),
  plate(
    'post-x3-closed',
    'Scratching post x3 (closed bed)',
    'closed',
    26933,
    23900,
    'normal',
    354.95,
    75,
    { post: 3 },
  ),
  plate(
    'post-x3-small',
    'Scratching post x3 (small bed)',
    'small',
    30631,
    24086,
    'normal',
    355.38,
    75,
    { post: 3 },
  ),
  plate('bell-x4-small', 'Bell x4 (small bed)', 'small', 2339, null, 'normal', 34.08, 75, {
    bell: 4,
  }),
  plate('handle-x10-wide', 'Wand handle x10 (wide bed)', 'wide', 3812, 3762, 'hassle', 63.88, 70, {
    handle: 10,
  }),
  plate('rod-x1-wide', 'Wand rod x1 (wide bed)', 'wide', 6358, 6344, 'normal', 117.64, 70, {
    rod: 1,
  }),
  plate(
    'handle-x10-wide-2',
    'Wand handle x10 (wide bed)',
    'wide',
    4042,
    3913,
    'hassle',
    64.18,
    70,
    { handle: 10 },
  ),
  plate('bell-x9-small', 'Bell x9 (small bed)', 'small', 5268, null, 'normal', 76.59, 75, {
    bell: 9,
  }),
  plate('post-x1-wide', 'Scratching post x1 (wide bed)', 'wide', 7674, 7290, 'normal', 116.63, 70, {
    post: 1,
  }),
  plate(
    'post-x2-wide',
    'Scratching post x2 (wide bed)',
    'wide',
    15406,
    null,
    'normal',
    233.47,
    70,
    { post: 2 },
  ),
  plate(
    'post-x3-wide',
    'Scratching post x3 (wide bed)',
    'wide',
    23161,
    21958,
    'normal',
    349.8,
    70,
    { post: 3 },
  ),
  plate('cap-x5-small', 'Post cap x5 (small bed)', 'small', 3828, 3469, 'hassle', 52.97, 75, {
    cap: 5,
  }),
  plate('cap-x5-closed', 'Post cap x5 (closed bed)', 'closed', 4107, 3734, 'hassle', 56.19, 75, {
    cap: 5,
  }),
  plate('cap-x5-wide', 'Post cap x5 (wide bed)', 'wide', 3449, 3314, 'hassle', 53.19, 70, {
    cap: 5,
  }),
  plate('base-x10-small', 'Post base x10 (small bed)', 'small', 5462, 4623, 'hassle', 65.43, 75, {
    base: 10,
  }),
  plate(
    'base-x10-closed',
    'Post base x10 (closed bed)',
    'closed',
    5311,
    4777,
    'hassle',
    67.56,
    75,
    { base: 10 },
  ),
  plate('base-x10-wide', 'Post base x10 (wide bed)', 'wide', 4094, 3970, 'hassle', 64.16, 70, {
    base: 10,
  }),
  plate(
    'clip-handle-wide',
    'Feather clip x1, wand handle x1 (wide bed)',
    'wide',
    974,
    986,
    'hassle',
    16.97,
    70,
    { clip: 1, handle: 1 },
  ),
  plate('clip-x5-small', 'Feather clip x5 (small bed)', 'small', 3517, 3201, 'hassle', 54.64, 75, {
    clip: 5,
  }),
  plate(
    'clip-x5-closed',
    'Feather clip x5 (closed bed)',
    'closed',
    3055,
    2884,
    'hassle',
    55.55,
    75,
    { clip: 5 },
  ),
  plate('clip-x5-wide', 'Feather clip x5 (wide bed)', 'wide', 3011, null, 'hassle', 52.98, 70, {
    clip: 5,
  }),
  plate(
    'handle-x10-small',
    'Wand handle x10 (small bed)',
    'small',
    5203,
    4404,
    'hassle',
    65.44,
    75,
    { handle: 10 },
  ),
];

const printer = (
  name: string,
  profileId: string,
  placeId: string,
  sourceId: string,
): SchedulerPrinter => ({
  id: name.toLowerCase(),
  name,
  locationId: 'farm',
  placeId,
  tags: [],
  profileId,
  queueIds: ['toys'],
  power: { sourceId, cost: 1 },
  preheatS: 600,
  startMeshS: 180,
  coolingS: 0,
  spool: {
    id: `spool-${name.toLowerCase()}`,
    filamentId: ORANGE_PETG,
    material: 'PETG',
    colour: '',
    remainingG: null,
    initialG: null,
    source: 'spoolman',
  },
  state: { kind: 'ready' },
  settings: {
    swapThresholdS: 7200,
    swapStrategy: 'step_by_step',
    reservationMinSavingS: 900,
    runoutIdleMaxS: 7200,
  },
  measurement: null,
});

const PRINTERS: SchedulerPrinter[] = [
  printer('Luna', 'wide', 'shelf-1', 'socket-2'),
  printer('Mittens', 'wide', 'shelf-1', 'socket-2'),
  printer('Oscar', 'wide', 'shelf-2', 'socket-1'),
  printer('Bella', 'small', 'shelf-2', 'socket-1'),
  printer('Daisy', 'closed', 'shelf-3', 'socket-1'),
  printer('Felix', 'closed', 'shelf-3', 'socket-1'),
  printer('Abby', 'small', 'shelf-2', 'socket-1'),
  printer('Coco', 'small', 'shelf-2', 'socket-1'),
];

const MORNING_PRESENCE: Presence[] = [
  {
    locationId: 'farm',
    userId: 'whiskers',
    from: new Date('2026-11-05T07:00:00.000Z'),
    to: new Date('2026-11-05T10:00:00.000Z'),
    free: true,
  },
  {
    locationId: 'farm',
    userId: null,
    from: new Date('2026-11-05T07:00:00.000Z'),
    to: new Date('2026-11-05T19:00:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'paws',
    from: new Date('2026-11-05T07:30:00.000Z'),
    to: new Date('2026-11-05T17:30:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'whiskers',
    from: new Date('2026-11-05T10:00:00.000Z'),
    to: new Date('2026-11-05T11:40:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'whiskers',
    from: new Date('2026-11-05T12:40:00.000Z'),
    to: new Date('2026-11-05T16:00:00.000Z'),
    latestEnd: new Date('2026-11-05T17:00:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'whiskers',
    from: new Date('2026-11-06T07:00:00.000Z'),
    to: new Date('2026-11-06T10:00:00.000Z'),
    free: true,
  },
  {
    locationId: 'farm',
    userId: null,
    from: new Date('2026-11-06T07:00:00.000Z'),
    to: new Date('2026-11-06T19:00:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'paws',
    from: new Date('2026-11-06T07:30:00.000Z'),
    to: new Date('2026-11-06T17:30:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'whiskers',
    from: new Date('2026-11-06T10:00:00.000Z'),
    to: new Date('2026-11-06T11:40:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'whiskers',
    from: new Date('2026-11-06T12:40:00.000Z'),
    to: new Date('2026-11-06T16:00:00.000Z'),
    latestEnd: new Date('2026-11-06T17:00:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'whiskers',
    from: new Date('2026-11-07T07:00:00.000Z'),
    to: new Date('2026-11-07T10:00:00.000Z'),
    free: true,
  },
  {
    locationId: 'farm',
    userId: null,
    from: new Date('2026-11-07T07:00:00.000Z'),
    to: new Date('2026-11-07T19:00:00.000Z'),
  },
];

const MORNING_STATES: Record<string, SchedulerPrinter['state']> = {
  luna: {
    kind: 'unavailable',
    reason: 'not_cleared',
    readyAt: new Date('2026-11-05T03:35:02.161Z'),
  },
  oscar: {
    kind: 'busy',
    endsAt: new Date('2026-11-05T09:12:10.730Z'),
    plateId: 'post-x3-wide',
    parts: ['post'],
    paused: true,
  },
  bella: {
    kind: 'unavailable',
    reason: 'not_cleared',
    readyAt: new Date('2026-11-05T04:08:28.268Z'),
  },
  daisy: {
    kind: 'unavailable',
    reason: 'not_cleared',
    readyAt: new Date('2026-11-05T04:09:48.285Z'),
  },
  felix: {
    kind: 'unavailable',
    reason: 'not_cleared',
    readyAt: new Date('2026-11-05T04:11:57.642Z'),
  },
  abby: {
    kind: 'unavailable',
    reason: 'not_cleared',
    readyAt: new Date('2026-11-05T04:08:25.276Z'),
  },
  coco: {
    kind: 'unavailable',
    reason: 'not_cleared',
    readyAt: new Date('2026-11-05T04:08:30.273Z'),
  },
};

const MORNING_DEMAND: Record<string, Record<string, number>> = {
  posts: { post: 7, cap: 90 },
  wands: { handle: 49, clip: 70, rod: 29 },
};

const SWITCH_ON_PRESENCE: Presence[] = [
  {
    locationId: 'farm',
    userId: 'whiskers',
    from: new Date('2026-11-05T07:00:00.000Z'),
    to: new Date('2026-11-05T10:00:00.000Z'),
    free: true,
  },
  {
    locationId: 'farm',
    userId: null,
    from: new Date('2026-11-05T07:00:00.000Z'),
    to: new Date('2026-11-05T19:00:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'paws',
    from: new Date('2026-11-05T07:30:00.000Z'),
    to: new Date('2026-11-05T17:30:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'whiskers',
    from: new Date('2026-11-05T10:00:00.000Z'),
    to: new Date('2026-11-05T11:40:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'whiskers',
    from: new Date('2026-11-05T12:40:00.000Z'),
    to: new Date('2026-11-05T16:00:00.000Z'),
    latestEnd: new Date('2026-11-05T17:00:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'whiskers',
    from: new Date('2026-11-06T07:00:00.000Z'),
    to: new Date('2026-11-06T10:00:00.000Z'),
    free: true,
  },
  {
    locationId: 'farm',
    userId: null,
    from: new Date('2026-11-06T07:00:00.000Z'),
    to: new Date('2026-11-06T19:00:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'paws',
    from: new Date('2026-11-06T07:30:00.000Z'),
    to: new Date('2026-11-06T17:30:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'whiskers',
    from: new Date('2026-11-06T10:00:00.000Z'),
    to: new Date('2026-11-06T11:40:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'whiskers',
    from: new Date('2026-11-06T12:40:00.000Z'),
    to: new Date('2026-11-06T16:00:00.000Z'),
    latestEnd: new Date('2026-11-06T17:00:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'whiskers',
    from: new Date('2026-11-07T07:00:00.000Z'),
    to: new Date('2026-11-07T10:00:00.000Z'),
    free: true,
  },
  {
    locationId: 'farm',
    userId: null,
    from: new Date('2026-11-07T07:00:00.000Z'),
    to: new Date('2026-11-07T19:00:00.000Z'),
  },
  {
    locationId: 'farm',
    userId: 'paws',
    from: new Date('2026-11-07T07:30:00.000Z'),
    to: new Date('2026-11-07T17:30:00.000Z'),
  },
];

const SWITCH_ON_STATES: Record<string, SchedulerPrinter['state']> = {
  oscar: {
    kind: 'busy',
    endsAt: new Date('2026-11-05T09:15:00.000Z'),
    plateId: 'post-x3-wide',
    parts: ['post'],
    paused: false,
  },
};

const SWITCH_ON_DEMAND: Record<string, Record<string, number>> = {
  posts: { post: 7, cap: 90 },
  wands: { handle: 37, clip: 48, rod: 29 },
};

const order = (id: string, name: string, priority: number, demand: Record<string, number>) => ({
  id,
  name,
  queueId: 'toys',
  priority,
  deadline: null,
  standing: false,
  runoutIdleMaxS: null,
  demand: anyColour(demand),
});

/**
 * The morning of 17 November 2026 as the farm saw it, in cats (scheduler spec 18.9, 18.10). The
 * numbers are the farm's: plates, print times, demand, presence, visit values and the printers'
 * states; names, ids and the time zone are made up, and the day is moved to the worked example's.
 * Luna and Mittens have the wide bed, Abby, Bella and Coco the small one, Daisy and Felix the
 * closed one. Oscar, on the wide bed too, prints a plate of three scratching posts that paused
 * for a spool at 03:05 and resumed at 08:34.
 *
 * - `08:23`: every printer finished in the night. Whiskers has just cleared Mittens and walks
 *   along the others, which wait to be cleared; Oscar is still paused.
 * - `10:00`: Whiskers has cleared every printer and switched the scheduler on, a few seconds
 *   after the last clear. Oscar prints again and ends at 10:15.
 */
export function wandMorning(moment: '08:23' | '10:00'): SchedulerInput {
  const morning = moment === '08:23';
  const states = morning ? MORNING_STATES : SWITCH_ON_STATES;
  const demand = morning ? MORNING_DEMAND : SWITCH_ON_DEMAND;
  return {
    now: new Date(morning ? '2026-11-05T07:23:36.322Z' : '2026-11-05T09:00:12.755Z'),
    printers: PRINTERS.map((p) => ({ ...p, state: states[p.id] ?? { kind: 'ready' } })),
    // The clip and handle plate had not printed yet at 08:23: no time from history.
    plates: morning
      ? PLATES.map((p) => (p.id === 'clip-handle-wide' ? { ...p, historyS: null } : p))
      : PLATES,
    queues: [
      {
        id: 'toys',
        name: 'Toys',
        priority: 1,
        partsOrder: 'balanced_kits',
        printerIds: PRINTERS.map((p) => p.id),
      },
    ],
    orders: [
      order('posts', 'Scratching posts', 2, demand.posts ?? {}),
      order('wands', 'Cat wand toys', 1, demand.wands ?? {}),
    ],
    spareSpools: [
      { id: 'spare:orange-petg', filamentId: ORANGE_PETG, material: 'PETG', remainingG: null },
    ],
    powerSources: [
      { id: 'socket-1', locationId: 'farm', name: 'Socket 1', capacity: 4 },
      { id: 'socket-2', locationId: 'farm', name: 'Socket 2', capacity: 4 },
    ],
    powerHolds: [],
    presence: morning ? MORNING_PRESENCE : SWITCH_ON_PRESENCE,
    people: {
      whiskers: { name: 'Whiskers', ...VALUES },
      paws: { name: 'Paws', ...VALUES },
    },
    farmValues: VALUES,
    lastVisitAt: {
      farm: new Date(morning ? '2026-11-05T07:23:35.825Z' : '2026-11-05T09:00:09.918Z'),
    },
    zones: { farm: 'Europe/Paris' },
    farmZone: 'Europe/Paris',
    blocks: [],
    runoutPolicy: 'product_first',
    avoidRunoutsOn: {},
    blockMargin: { share: 0.05, minS: 600 },
    fullSpoolG: 1000,
    deadlineMarginShare: 0.2,
  };
}

const VALUES = {
  intervalS: 1800,
  toleranceS: 2700,
  idleAllowance: 0,
  clearMinS: 15,
  clearMaxS: 90,
  spoolChangeMaxS: 300,
  visitCostS: 7200,
};
