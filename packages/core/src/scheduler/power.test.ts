import { describe, expect, it } from 'vitest';
import type { PowerHold, PowerSource } from './model.ts';
import { earliestSlot, peakLoad } from './power.ts';

const MIN = 60_000;
const START = new Date('2026-11-05T20:00:00Z');
const at = (minutes: number) => new Date(START.getTime() + minutes * MIN);
const inverter: PowerSource = { id: 'inverter', locationId: 'farm', name: 'Inverter', capacity: 2 };
const hold = (from: number, to: number, cost = 1): PowerHold => ({
  sourceId: 'inverter',
  cost,
  from: at(from),
  to: at(to),
});

describe('earliestSlot', () => {
  it('starts right away when the source has room', () => {
    expect(earliestSlot([hold(0, 10)], inverter, 1, at(0), 600)).toEqual(at(0));
  });

  it('waits for the first hold to end when the source is full', () => {
    expect(earliestSlot([hold(0, 10), hold(2, 12)], inverter, 1, at(5), 600)).toEqual(at(10));
  });

  it('does not start a heat-up that would collide with a hold starting later', () => {
    // Free at 0, but a printer heating outside the scheduler takes the whole source at 5.
    expect(earliestSlot([hold(5, 15, 2)], inverter, 1, at(0), 600)).toEqual(at(15));
  });

  it('refuses a printer that costs more than the source can ever take', () => {
    expect(earliestSlot([], inverter, 3, at(0), 600)).toBeNull();
  });

  it('ignores holds on other sources', () => {
    const elsewhere = { ...hold(0, 10, 2), sourceId: 'grid' };
    expect(earliestSlot([elsewhere], inverter, 2, at(0), 600)).toEqual(at(0));
  });
});

describe('peakLoad', () => {
  it('finds the highest overlap inside the window', () => {
    expect(peakLoad([hold(0, 10), hold(5, 15), hold(20, 30)], 'inverter', at(0), at(30))).toBe(2);
  });
});
