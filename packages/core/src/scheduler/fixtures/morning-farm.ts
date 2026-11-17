import type { SchedulerInput, SchedulerPlate, SchedulerPrinter } from '../model.ts';
import { dayPrinter } from './day-farm.ts';
import { anyColour, oneSlot } from './filament.ts';
import { exampleTime } from './worked-example.ts';

const MIN = 60;
const BED = 'cat-wide';

const plate = (
  id: string,
  name: string,
  durationS: number,
  yields: Record<string, number>,
): SchedulerPlate => ({
  id,
  versionId: `${id}-v1`,
  name,
  profileId: BED,
  requiredTags: [],
  durationS,
  filamentG: 40,
  bedTempC: 60,
  yields,
  historyS: null,
  hassle: 'normal',
  ...oneSlot(yields, 40),
});

/** Five feather clips in 50 minutes. */
export const CLIP_X5 = plate('clip-x5', 'Feather clip x5', 50 * MIN, { clip: 5 });
/** One feather clip and one wand handle in 16 minutes. */
export const CLIP_HANDLE = plate('clip-handle', 'Feather clip x1, wand handle x1', 16 * MIN, {
  clip: 1,
  handle: 1,
});

/**
 * The morning of 17 November 2026, in cats (scheduler spec 18.9). It is 08:23 and Whiskers is on
 * site from 08:00 to 20:00, called at most every 30 minutes with a tolerance of 45; a visit is worth
 * 120 minutes. Every printer finished in the night. Whiskers has just cleared Luna and is walking
 * along the others: Mittens, Tiger, Simba and Nala still wait to be cleared, and Oscar has paused
 * for a spool since 03:05 with two hours left. The wand toy order lacks 70 feather clips and 49
 * wand handles, far more than the farm prints this morning.
 */
export function morningFarm(): SchedulerInput {
  const now = exampleTime('08:23');
  const waiting = ['Mittens', 'Tiger', 'Simba', 'Nala'].map(
    (name): SchedulerPrinter => ({
      ...dayPrinter(name, BED),
      state: { kind: 'unavailable', reason: 'not_cleared', readyAt: exampleTime('05:10') },
    }),
  );
  const oscar: SchedulerPrinter = {
    ...dayPrinter('Oscar', 'cat-small'),
    state: {
      kind: 'busy',
      endsAt: new Date(now.getTime() + 120 * MIN * 1000),
      plateId: 'scratching-post',
      parts: ['post'],
      paused: true,
      needsSpool: true,
    },
  };
  const printers = [dayPrinter('Luna', BED), ...waiting, oscar];
  return {
    now,
    printers,
    plates: [CLIP_X5, CLIP_HANDLE],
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
        id: 'wands',
        name: 'Cat wand toys',
        queueId: 'toys',
        priority: 1,
        deadline: null,
        standing: false,
        runoutIdleMaxS: null,
        demand: anyColour({ clip: 70, handle: 49 }),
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
      clearMinS: 15,
      clearMaxS: 90,
      spoolChangeMaxS: 300,
      visitCostS: 120 * MIN,
    },
    lastVisitAt: { farm: new Date(now.getTime() - 500) },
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
