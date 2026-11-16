import type { SchedulerInput, SchedulerPlate, SchedulerPrinter } from '../model.ts';
import { anyColour, ORANGE_PLA, oneSlot } from './filament.ts';
import { exampleTime } from './worked-example.ts';

const MIN = 60;
export const LARGE_BED = 'cat-large';
export const SMALL_BED = 'cat-small';

const plate = (
  id: string,
  name: string,
  profileId: string,
  durationS: number,
  part: string,
  count: number,
): SchedulerPlate => ({
  id,
  versionId: `${id}-v1`,
  name,
  profileId,
  requiredTags: [],
  durationS,
  filamentG: 100,
  bedTempC: 60,
  yields: { [part]: count },
  historyS: null,
  hassle: 'normal',
  ...oneSlot({ [part]: count }, 100),
});

/** Laser mice on the large beds, one or three to a plate. */
export const MOUSE_X1 = plate('mouse-x1', 'Laser mouse x1', LARGE_BED, 125 * MIN, 'mouse', 1);
export const MOUSE_X3 = plate('mouse-x3', 'Laser mouse x3', LARGE_BED, 380 * MIN, 'mouse', 3);
/** The small bed has the mice only as a plate of three. */
export const MOUSE_X3_SMALL = plate(
  'mouse-x3-small',
  'Laser mouse x3, small bed',
  SMALL_BED,
  400 * MIN,
  'mouse',
  3,
);
export const dayPrinter = (name: string, profileId: string): SchedulerPrinter => ({
  id: name.toLowerCase(),
  name,
  locationId: 'farm',
  placeId: null,
  tags: [],
  profileId,
  queueIds: ['toys'],
  power: null,
  preheatS: 10 * MIN,
  startMeshS: 0,
  coolingS: 0,
  spool: {
    id: `spool-${name.toLowerCase()}`,
    filamentId: ORANGE_PLA,
    material: 'PLA',
    colour: 'orange',
    remainingG: 5000,
    initialG: 5000,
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

/**
 * A farm in the middle of a working day, for the price of a visit and the farm plan (scheduler
 * spec section 18). It is 11:00 and Whiskers is at the farm from 08:00 to 20:00, today and
 * tomorrow, called at most every 30 minutes with a tolerance of 45; a visit is worth `visitCostMin`
 * minutes of idle time. Luna, Tiger and Mittens have large beds and are ready; Oscar has a small
 * one and prints laser mice until 17:50. The laser mice order needs `mice` more mice besides
 * Oscar's, and the farm has no other work.
 */
export function dayFarm(options: { mice: number; visitCostMin?: number }): SchedulerInput {
  const large = ['Luna', 'Mittens', 'Tiger'].map((name) => dayPrinter(name, LARGE_BED));
  const oscar: SchedulerPrinter = {
    ...dayPrinter('Oscar', SMALL_BED),
    state: {
      kind: 'busy',
      endsAt: exampleTime('17:50'),
      plateId: MOUSE_X3_SMALL.id,
      parts: ['mouse'],
      paused: false,
    },
  };
  const printers = [...large, oscar];
  return {
    now: exampleTime('11:00'),
    printers,
    plates: [MOUSE_X1, MOUSE_X3, MOUSE_X3_SMALL],
    queues: [
      {
        id: 'toys',
        name: 'Toys',
        priority: 1,
        partsOrder: 'part_by_part',
        printerIds: printers.map((p) => p.id),
      },
    ],
    orders: [
      {
        id: 'mice',
        name: 'Laser mice',
        queueId: 'toys',
        priority: 1,
        deadline: null,
        standing: false,
        runoutIdleMaxS: null,
        demand: anyColour({ mouse: options.mice }),
      },
    ],
    spareSpools: [],
    powerSources: [],
    powerHolds: [],
    presence: [0, 1].map((day) => ({
      locationId: 'farm',
      userId: 'whiskers',
      from: exampleTime('08:00', day),
      to: exampleTime('20:00', day),
    })),
    people: { whiskers: { name: 'Whiskers' } },
    farmValues: {
      intervalS: 30 * MIN,
      toleranceS: 45 * MIN,
      idleAllowance: 0,
      clearMinS: 0,
      clearMaxS: 0,
      spoolChangeMaxS: 300,
      ...(options.visitCostMin === undefined ? {} : { visitCostS: options.visitCostMin * MIN }),
    },
    lastVisitAt: { farm: exampleTime('10:55') },
    zones: { farm: 'Europe/Paris' },
    farmZone: 'Europe/Paris',
    blocks: [],
    runoutPolicy: 'product_first',
    avoidRunoutsOn: {},
    blockMargin: { share: 0.05, minS: 10 * MIN },
    fullSpoolG: 1000,
    deadlineMarginShare: 0.2,
  };
}
