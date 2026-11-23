import { describe, expect, it } from 'vitest';
import type {
  Announcement,
  BlockedStretch,
  DecideOptions,
  Decision,
  Dispatcher,
  EngineValues,
  MeasureDecision,
  MeasurementNeed,
  Option,
  PassedOver,
  PowerHold,
  PowerSource,
  Presence,
  PresenceChange,
  PrintBlock,
  PrintBlockPolicy,
  RunningPrint,
  RunoutAdvice,
  SchedulerInput,
  SchedulerOrder,
  SchedulerPlate,
  SchedulerPrinter,
  SchedulerQueue,
  SchedulerVisit,
  SkippedPlate,
  Spool,
  StartDecision,
  WaitDecision,
  WeeklyStretch,
} from '../index.ts';
import { anyColour, oneSlot } from './fixtures/filament.ts';

const at = (iso: string) => new Date(iso);

const plate = {
  id: 'handles',
  versionId: 'handles-v1',
  name: 'Wand handles x4',
  profileId: 'large-0.4',
  requiredTags: ['large'],
  durationS: 8 * 3600,
  filamentG: 120,
  bedTempC: 60,
  yields: { handle: 4 },
  historyS: null,
  hassle: 'normal',
  ...oneSlot({ handle: 4 }, 120),
} satisfies SchedulerPlate;

const order = {
  id: 'wands',
  name: 'Cat wand toys',
  queueId: 'toys',
  priority: 1,
  deadline: null,
  standing: false,
  runoutIdleMaxS: null,
  demand: anyColour({ handle: 12 }),
} satisfies SchedulerOrder;

const queue = {
  id: 'toys',
  name: 'Toys',
  priority: 1,
  partsOrder: 'balanced_kits',
  printerIds: ['luna'],
} satisfies SchedulerQueue;

const values = {
  intervalS: 5400,
  toleranceS: 1200,
  idleAllowance: 0,
  clearMinS: 15,
  clearMaxS: 90,
  spoolChangeMaxS: 300,
} satisfies EngineValues;

const policy = {
  overrunMin: 30,
  preheatBeforeEndMin: 10,
  autoStartAfter: true,
  measurementsAllowed: false,
} satisfies PrintBlockPolicy;

const announce = { recipients: 'nobody', groupChats: false } satisfies Announcement;

const night = { day: 1, from: '22:00', to: '07:00' } satisfies WeeklyStretch;

const block = {
  id: 'quiet',
  scope: { kind: 'location', id: 'farm' },
  note: 'neighbours sleep',
  timing: { kind: 'weekly', stretches: [night] },
  policy,
  announce,
  setById: null,
  setBy: 'whiskers',
  createdAt: at('2026-10-30T08:00:00Z'),
  liftedAt: null,
  liftedBy: null,
} satisfies PrintBlock;

const spool = {
  id: '7',
  filamentId: '3',
  material: 'PLA',
  colour: 'orange',
  remainingG: 800,
  initialG: 1000,
  source: 'spoolman',
} satisfies Spool;

const measurement = {
  due: true,
  forced: false,
  expectedS: 900,
  heatUpS: 300,
} satisfies MeasurementNeed;

const luna = {
  id: 'luna',
  name: 'Luna',
  locationId: 'farm',
  placeId: null,
  tags: ['large'],
  profileId: 'large-0.4',
  queueIds: ['toys'],
  power: { sourceId: 'inverter', cost: 1 },
  preheatS: 600,
  startMeshS: 180,
  coolingS: 0,
  spool,
  state: { kind: 'ready' },
  settings: {
    swapThresholdS: 7200,
    swapStrategy: 'step_by_step',
    reservationMinSavingS: 900,
    runoutIdleMaxS: 7200,
  },
  measurement,
} satisfies SchedulerPrinter;

const option = {
  plateId: plate.id,
  orderId: order.id,
  allocation: [{ orderId: order.id, parts: plate.yields }],
  queuePriority: 1,
  orderPriority: 1,
  deadlineAtRisk: false,
  onlyAtRisk: false,
  heatAt: at('2026-10-30T19:00:00Z'),
  printAt: at('2026-10-30T19:10:00Z'),
  runoutAt: null,
  endsAt: at('2026-10-31T03:10:00Z'),
  clearAt: at('2026-10-31T07:00:00Z'),
  visitAt: at('2026-10-31T07:00:00Z'),
  visitLatestAt: at('2026-10-31T07:20:00Z'),
  idleS: 13_800,
  followUp: null,
  costS: 13_800,
  setupS: 0,
  addedVisits: 0,
  visitCostS: 0,
  samePartInVisit: false,
  surplus: 0,
  confirmationReasons: [],
  hassle: 'normal',
  freeTime: false,
  spoolFirst: false,
  spanEndsAt: null,
  kitsShort: 0,
} satisfies Option;

describe('the scheduler model', () => {
  it('builds one value of every exported type', () => {
    const presence = {
      locationId: 'farm',
      userId: null,
      from: at('2026-10-30T19:00:00Z'),
      to: at('2026-10-30T19:20:00Z'),
    } satisfies Presence;
    const change = {
      kind: 'not_coming',
      userId: null,
      locationId: 'farm',
      from: at('2026-10-31T00:00:00Z'),
      to: at('2026-11-01T00:00:00Z'),
    } satisfies PresenceChange;
    const visit = {
      locationId: 'farm',
      opensAt: at('2026-10-30T19:00:00Z'),
      at: at('2026-10-30T19:00:00Z'),
      windowEndsAt: at('2026-10-30T19:20:00Z'),
      latestAt: at('2026-10-30T19:20:00Z'),
      userIds: [],
      printers: [],
    } satisfies SchedulerVisit;
    const stretch = {
      from: at('2026-10-30T21:00:00Z'),
      to: null,
      blockIds: [block.id],
      notes: [block.note],
      policy,
    } satisfies BlockedStretch;
    const source = {
      id: 'inverter',
      locationId: 'farm',
      name: 'Inverter',
      capacity: 4,
    } satisfies PowerSource;
    const hold = {
      sourceId: source.id,
      cost: 1,
      from: at('2026-10-30T19:00:00Z'),
      to: at('2026-10-30T19:10:00Z'),
    } satisfies PowerHold;
    const running = {
      printerId: 'mittens',
      runId: 'run-mittens',
      plateId: null,
      versionId: null,
      allocation: [],
      yields: {},
      parts: [],
      endsAt: at('2026-10-30T21:40:00Z'),
      filamentRemainingG: null,
      slot: null,
    } satisfies RunningPrint;
    const advice = { advice: 'none', idleS: 0, runoutAt: null } satisfies RunoutAdvice;
    const skipped = {
      plateId: plate.id,
      orderId: order.id,
      endsAt: option.endsAt,
    } satisfies SkippedPlate;
    const passed = { option, reason: 'lower_priority', savedS: -600 } satisfies PassedOver;
    const start = {
      printerId: luna.id,
      kind: 'start',
      chosen: option,
      rule: 'measurement_first',
      passedOver: [passed],
      powerWaitS: 0,
      thresholdS: 7200,
      minReplaceSavingS: 900,
      awaitsConfirmation: false,
      confirmationReasons: [],
      frozen: false,
      replaces: null,
      presenceChange: change,
      cancelsPreheat: false,
      stretch,
      skipped: [skipped],
      measurementFirst: { at: option.heatAt, endsAt: option.printAt },
      measurementSkipped: null,
      farmPlan: null,
    } satisfies StartDecision;
    const wait = { printerId: 'socks', kind: 'wait', reason: 'no_filament' } satisfies WaitDecision;
    const measure = {
      printerId: 'tiger',
      kind: 'measure',
      at: option.heatAt,
      endsAt: option.printAt,
      reason: 'nothing_to_print',
    } satisfies MeasureDecision;
    const decisions: Decision[] = [start, wait, measure];
    const options = { lookahead: false, atRisk: new Set([order.id]) } satisfies DecideOptions;
    const input = {
      now: at('2026-10-30T19:00:00Z'),
      printers: [
        luna,
        { ...luna, id: 'smokey', state: { kind: 'measuring', endsAt: option.printAt } },
      ],
      plates: [plate],
      queues: [queue],
      orders: [order],
      spareSpools: [],
      powerSources: [source],
      powerHolds: [hold],
      presence: [presence],
      people: { whiskers: { name: 'Whiskers', toleranceS: 600 } },
      farmValues: values,
      lastVisitAt: { farm: null },
      zones: { farm: 'Europe/Paris' },
      farmZone: 'Europe/Paris',
      blocks: [block],
      runoutPolicy: 'product_first',
      avoidRunoutsOn: { farm: ['2026-11-06'] },
      blockMargin: { share: 0.05, minS: 600 },
      fullSpoolG: 1000,
      deadlineMarginShare: 0.2,
    } satisfies SchedulerInput;
    const dispatcher: Pick<Dispatcher, 'heatersOff'> = { heatersOff: async () => {} };

    expect(decisions.map((decision) => decision.kind)).toEqual(['start', 'wait', 'measure']);
    expect(input.printers[1]?.state.kind).toBe('measuring');
    expect([visit.userIds, advice.advice, running.plateId, options.lookahead]).toEqual([
      [],
      'none',
      null,
      false,
    ]);
    expect(typeof dispatcher.heatersOff).toBe('function');
  });
});
