import { describe, expect, it } from 'vitest';
import { visitsFor } from '../../visits/visits.ts';
import type { SchedulerOrder } from '../model.ts';
import {
  exampleTime,
  HANDLES,
  LARGE,
  MICE,
  POST,
  SMALL,
  WORKED_EXAMPLE_NOW,
  workedExample,
} from './worked-example.ts';

const MIN = 60;

/** The counts of an order's demand by part id. */
const countsOf = (order: SchedulerOrder) =>
  Object.fromEntries(order.demand.map((part) => [part.partId, part.count]));

describe('the worked example', () => {
  const input = workedExample();

  it('the worked example matches spec 10.1 to 10.3', () => {
    // 10.1: eight printers on one inverter of four beds, ten-minute pre-heats, orange PLA, both queues.
    expect(input.printers.map((printer) => printer.name)).toEqual([...LARGE, ...SMALL]);
    expect(input.powerSources).toEqual([
      { id: 'inverter', locationId: 'farm', name: 'Inverter', capacity: 4 },
    ]);
    for (const printer of input.printers) {
      expect(printer.power).toEqual({ sourceId: 'inverter', cost: 1 });
      expect(printer.preheatS).toBe(10 * MIN);
      expect(printer.spool).toMatchObject({ material: 'PLA', colour: 'orange' });
      expect(printer.queueIds).toEqual(['wands', 'toys']);
      expect(printer.state).toEqual({ kind: 'ready' });
      expect(printer.settings).toEqual({
        runoutIdleMaxS: Number.POSITIVE_INFINITY,
      });
    }
    expect(input.printers.filter((p) => p.tags.includes('large')).map((p) => p.name)).toEqual([
      ...LARGE,
    ]);

    // The queues, orders and plates of the table.
    expect(input.queues.map((queue) => [queue.name, queue.priority])).toEqual([
      ['Wands', 1],
      ['Toys', 2],
    ]);
    expect(
      input.orders.map((order) => [order.name, order.queueId, order.priority, countsOf(order)]),
    ).toEqual([
      ['Cat wands', 'wands', 1, { handle: 32 }],
      ['Laser mice', 'toys', 1, { 'mouse-shell': 48 }],
      ['Scratching posts', 'toys', 2, { 'post-base': 4 }],
    ]);
    expect(
      [HANDLES, MICE, POST].map((plate) => [plate.name, plate.durationS, plate.yields]),
    ).toEqual([
      ['Wand handles x4', 195 * MIN, { handle: 4 }],
      ['Laser mouse shells x8', 90 * MIN, { 'mouse-shell': 8 }],
      ['Scratching post base', 600 * MIN, { 'post-base': 1 }],
    ]);

    // 10.3: the small printers have two candidates, the large ones three.
    const fitting = (tags: string[]) =>
      input.plates.filter((plate) => plate.requiredTags.every((tag) => tags.includes(tag)));
    expect(fitting(['small'])).toEqual([HANDLES, MICE]);
    expect(fitting(['large'])).toEqual([HANDLES, MICE, POST]);

    // 10.2: the visits that matter are at 22:00 and 08:00, and the window of 22:00 lasts to 23:00.
    expect(input.farmValues).toMatchObject({
      intervalS: 90 * MIN,
      toleranceS: 20 * MIN,
      clearMaxS: 0,
    });
    const visits = visitsFor({
      presence: input.presence,
      farmValues: input.farmValues,
      people: {},
      ready: [
        { id: 'ginger', readyAt: exampleTime('21:40'), action: 'clear' },
        { id: 'luna', readyAt: exampleTime('06:20', 1), action: 'clear' },
      ],
      lastVisitAt: null,
      now: WORKED_EXAMPLE_NOW,
    });
    expect(visits?.map((visit) => [visit.at, visit.windowEndsAt])).toEqual([
      [exampleTime('22:00'), exampleTime('23:00')],
      [exampleTime('08:00', 1), exampleTime('20:00', 1)],
    ]);
  });

  it('reads its wall times in Paris', () => {
    expect(WORKED_EXAMPLE_NOW).toEqual(new Date('2026-11-05T19:00:00Z'));
    expect(workedExample(exampleTime('21:00')).now).toEqual(new Date('2026-11-05T20:00:00Z'));
  });
});
