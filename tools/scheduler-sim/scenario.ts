import {
  addDays,
  localToInstant,
  type Presence,
  type PresenceChange,
  type PrintBlock,
  type SchedulerInput,
  type SchedulerOrder,
  type SchedulerPlate,
  type SchedulerPrinter,
} from '@plastic-barrel/core';

/**
 * Everything of a decision input that does not change while a simulation runs; the simulation
 * adds the clock, the printers, the orders and the presence.
 */
export type FarmSetup = Omit<
  SchedulerInput,
  'now' | 'printers' | 'orders' | 'presence' | 'lastVisitAt'
>;

/**
 * A made-up farm for the scheduler simulation. It is synthetic on purpose: replaying real print
 * history (spec 8.6) comes later and needs data that never enters the repository.
 */
export interface Scenario {
  name: string;
  start: Date;
  end: Date;
  printers: SchedulerPrinter[];
  orders: SchedulerOrder[];
  farm: FarmSetup;
  /** Presence as planned when the run starts. */
  presence: Presence[];
  /** Changes people announce during the run, at the time they announce them. */
  presenceChanges?: { at: Date; change: PresenceChange }[];
  /** Real print times scatter around the slicer estimate by up to this share, either way. */
  jitter: number;
  seed: number;
}

const MIN = 60;
const ZONE = 'Europe/Paris';
/** The first day of every scenario, a Thursday. */
const FIRST_DAY = '2026-11-05';
const PROFILE = 'cat-0.4';
const LOCATION = 'farm';

/** A wall time of the scenarios: `days` after the first day. */
export function at(hhmm: string, days = 0): Date {
  return localToInstant(addDays(FIRST_DAY, days), hhmm, ZONE);
}

function printer(
  name: string,
  big: boolean,
  spoolG: number,
  placeId: string | null,
): SchedulerPrinter {
  return {
    id: name.toLowerCase(),
    name,
    locationId: LOCATION,
    placeId,
    tags: [big ? 'bed-300' : 'bed-220'],
    profileId: PROFILE,
    queueIds: ['wands', 'toys'],
    power: { sourceId: 'inverter', cost: 1 },
    preheatS: 10 * MIN,
    startMeshS: 0,
    coolingS: 0,
    spool: {
      id: `spool-${name.toLowerCase()}`,
      filamentId: 'orange-pla',
      material: 'PLA',
      colour: 'orange',
      remainingG: spoolG,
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
  };
}

function plate(
  id: string,
  name: string,
  minutes: number,
  filamentG: number,
  yields: SchedulerPlate['yields'],
  requiredTags: string[] = [],
): SchedulerPlate {
  return {
    id,
    versionId: `${id}-v1`,
    name,
    profileId: PROFILE,
    requiredTags,
    durationS: minutes * MIN,
    historyS: null,
    hassle: 'normal',
    filamentG,
    bedTempC: 60,
    yields,
    slots: [
      { slot: 0, compatibleFilamentIds: ['orange-pla'], material: 'PLA', filamentG, feed: 'tool' },
    ],
    roles: Object.keys(yields).map((partId) => ({ partId, roleId: `${partId}:colour`, slot: 0 })),
  };
}

function farmSetup(): FarmSetup {
  return {
    plates: [
      plate('handles', 'Wand handles x4', 195, 120, { handle: 4 }),
      plate('clips', 'Feather clips x12', 75, 40, { 'feather-clip': 12 }),
      plate('mice', 'Laser mouse shells x8', 90, 60, { 'mouse-shell': 8 }),
      plate('post', 'Scratching post base', 600, 400, { 'post-base': 1 }, ['bed-300']),
    ],
    queues: [
      { id: 'wands', name: 'Wands', priority: 1, partsOrder: 'balanced_kits', printerIds: [] },
      { id: 'toys', name: 'Toys', priority: 2, partsOrder: 'balanced_kits', printerIds: [] },
    ],
    powerSources: [{ id: 'inverter', locationId: LOCATION, name: 'Inverter', capacity: 4 }],
    spareSpools: [],
    powerHolds: [],
    people: { whiskers: { name: 'Whiskers' } },
    farmValues: {
      intervalS: 90 * MIN,
      toleranceS: 20 * MIN,
      idleAllowance: 0,
      clearMinS: 0,
      clearMaxS: 0,
      spoolChangeMaxS: 300,
    },
    zones: { [LOCATION]: ZONE },
    farmZone: ZONE,
    blocks: [],
    runoutPolicy: 'product_first',
    avoidRunoutsOn: {},
    blockMargin: { share: 0.05, minS: 10 * MIN },
    fullSpoolG: 1000,
    deadlineMarginShare: 0.2,
  };
}

function order(
  id: string,
  name: string,
  queueId: string,
  priority: number,
  remaining: Record<string, number>,
  deadline: Date | null = null,
): SchedulerOrder {
  return {
    id,
    name,
    queueId,
    priority,
    deadline,
    standing: false,
    runoutIdleMaxS: null,
    demand: Object.entries(remaining).map(([partId, count]) => ({
      partId,
      count,
      perKit: 1,
      roles: [],
    })),
  };
}

function stretch(userId: string | null, from: Date, to: Date): Presence {
  return { locationId: LOCATION, userId, from, to };
}

/** The first farm, with the queues served by every printer. */
function catFarm(placeOf: (name: string) => string | null = () => null) {
  const printers = [
    printer('Luna', true, 900, placeOf('Luna')),
    printer('Mittens', true, 350, placeOf('Mittens')),
    printer('Socks', true, 700, placeOf('Socks')),
    printer('Tiger', true, 1000, placeOf('Tiger')),
    printer('Ginger', false, 800, placeOf('Ginger')),
    printer('Nala', false, 250, placeOf('Nala')),
    printer('Pumpkin', false, 600, placeOf('Pumpkin')),
    printer('Smokey', false, 1000, placeOf('Smokey')),
  ];
  const farm = farmSetup();
  const ids = printers.map((p) => p.id);
  farm.queues = farm.queues.map((queue) => ({ ...queue, printerIds: ids }));
  return { printers, farm };
}

/**
 * Eight printers on one inverter that heats four beds at once, two days from Thursday 08:00. The
 * operator works 08:00 to 18:00, drops by at 20:00 and 22:00 on Thursday, and only at 22:00 on
 * Friday. The schedule goes on after the run ends, so the plan sees 48 hours ahead (SQ6).
 */
export function twoDayCatFarm(): Scenario {
  const { printers, farm } = catFarm();
  return {
    name: 'two days, eight printers, cat toys',
    start: at('08:00'),
    end: at('08:00', 2),
    printers,
    farm,
    orders: [
      order('cat-wands', 'Cat wands, 200 kits', 'wands', 1, { handle: 200, 'feather-clip': 200 }),
      order('laser-mice', 'Laser mice', 'toys', 1, { 'mouse-shell': 400 }),
      order('posts', 'Scratching posts', 'toys', 2, { 'post-base': 10 }, at('20:00', 1)),
    ],
    presence: [
      stretch('whiskers', at('08:00'), at('18:00')),
      stretch('whiskers', at('20:00'), at('20:20')),
      stretch('whiskers', at('22:00'), at('23:00')),
      stretch('whiskers', at('08:00', 1), at('18:00', 1)),
      stretch('whiskers', at('22:00', 1), at('22:30', 1)),
      stretch('whiskers', at('08:00', 2), at('18:00', 2)),
      stretch('whiskers', at('08:00', 3), at('18:00', 3)),
    ],
    jitter: 0.05,
    seed: 7,
  };
}

/**
 * The same farm and orders with two operators: a morning shift 08:00 to 14:00 and a day shift
 * 13:00 to 21:30. During the run the day shift stays until 23:30 on Thursday, says on Friday
 * morning it leaves at 18:00, and on Friday afternoon the morning shift cancels Saturday morning
 * until noon.
 */
export function twoOperatorsWithChanges(): Scenario {
  const base = twoDayCatFarm();
  const shift = (userId: string, day: number, from: string, to: string): Presence =>
    stretch(userId, at(from, day), at(to, day));
  const change = (time: Date, value: PresenceChange) => ({ at: time, change: value });
  return {
    ...base,
    name: 'two operators, plans change during the day',
    end: at('14:00', 2),
    farm: {
      ...base.farm,
      people: { morning: { name: 'Morning shift' }, day: { name: 'Day shift' } },
    },
    presence: [
      shift('morning', 0, '08:00', '14:00'),
      shift('day', 0, '13:00', '21:30'),
      shift('morning', 1, '08:00', '14:00'),
      shift('day', 1, '13:00', '21:30'),
      shift('morning', 2, '08:00', '14:00'),
      // After the run ends: the schedule goes on, so the plan sees 48 hours ahead (SQ6).
      shift('day', 2, '13:00', '21:30'),
      shift('morning', 3, '08:00', '14:00'),
      shift('day', 3, '13:00', '21:30'),
    ],
    presenceChanges: [
      change(at('15:00'), {
        kind: 'stay_until',
        userId: 'day',
        locationId: LOCATION,
        until: at('23:30'),
      }),
      change(at('10:00', 1), {
        kind: 'leave_at',
        userId: 'day',
        locationId: LOCATION,
        at: at('18:00', 1),
      }),
      change(at('17:00', 1), {
        kind: 'not_coming',
        userId: 'morning',
        locationId: LOCATION,
        from: at('00:00', 2),
        to: at('12:00', 2),
      }),
    ],
  };
}

function block(
  id: string,
  scope: PrintBlock['scope'],
  note: string,
  timing: PrintBlock['timing'],
  policy: Pick<PrintBlock['policy'], 'overrunMin' | 'preheatBeforeEndMin' | 'autoStartAfter'>,
): PrintBlock {
  return {
    id,
    scope,
    note,
    timing,
    policy: { ...policy, measurementsAllowed: false },
    announce: { recipients: 'nobody', groupChats: false },
    setById: null,
    setBy: 'whiskers',
    createdAt: at('00:00', -7),
    liftedAt: null,
    liftedBy: null,
  };
}

/**
 * The first farm at home with two print blocks. On the shelf no print may start from 22:00 to
 * 07:00 ("neighbours sleep"); pre-heat may begin ten minutes before the end and prints start by
 * themselves. The cabinet with Luna and Mittens has no such block. On Friday a planned power cut
 * from 10:00 to 13:00 covers the whole farm: batteries last 30 minutes, and after the cut prints
 * start only when someone is there.
 */
export function printBlocksAtHome(): Scenario {
  const { printers, farm } = catFarm((name) =>
    name === 'Luna' || name === 'Mittens' ? 'cabinet' : 'shelf',
  );
  const base = twoDayCatFarm();
  return {
    ...base,
    name: 'print blocks at home: every evening, and a planned power cut',
    printers,
    farm: {
      ...farm,
      blocks: [
        block(
          'evenings',
          { kind: 'place', id: 'shelf' },
          'neighbours sleep',
          {
            kind: 'weekly',
            stretches: ([1, 2, 3, 4, 5, 6, 7] as const).map((day) => ({
              day,
              from: '22:00',
              to: '07:00',
            })),
          },
          { overrunMin: 0, preheatBeforeEndMin: 10, autoStartAfter: true },
        ),
        block(
          'cut',
          { kind: 'farm' },
          'planned power cut',
          { kind: 'once', from: at('10:00', 1), until: at('13:00', 1) },
          { overrunMin: 30, preheatBeforeEndMin: 0, autoStartAfter: false },
        ),
      ],
    },
  };
}
