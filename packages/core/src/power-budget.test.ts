import { describe, expect, it } from 'vitest';
import { emptySnapshot } from './adapter.ts';
import { FakeClock } from './clock.ts';
import { PowerBudget, PowerSourceMissingError } from './power-budget.ts';
import type { HeaterReading, PrinterSnapshot } from './printer.ts';

const start = new Date('2026-11-06T06:40:00Z');
const NAMES = ['luna', 'mittens', 'socks', 'tiger', 'ginger', 'whiskers'];

function setup(capacity = 4, withoutSource: string[] = []) {
  const clock = new FakeClock(start);
  const freed: string[] = [];
  const budget = new PowerBudget({
    clock,
    sources: () => [{ id: 'inverter', locationId: 'farm', name: 'Inverter', capacity }],
    printers: () =>
      NAMES.map((id) => ({
        id,
        power: withoutSource.includes(id) ? null : { sourceId: 'inverter', cost: 1 },
        preheatS: 600,
      })),
    onFreed: (sourceId) => freed.push(sourceId),
  });
  return { clock, budget, freed };
}

/** A printer whose bed draws `power` (0..1, or null when it reports none) towards `target`. */
function bed(power: number | null, target = 60, temperature = 25): PrinterSnapshot {
  const heater: HeaterReading = {
    id: 'heater_bed',
    kind: 'bed',
    temperature,
    target,
    power,
    maxPower: power === null ? null : 1,
  };
  return { ...emptySnapshot('online'), heaters: [heater] };
}

const load = (budget: PowerBudget, clock: FakeClock) =>
  budget.holds(clock.now()).reduce((sum, hold) => sum + hold.cost, 0);

describe('PowerBudget', () => {
  it('a manual print heating its bed holds its cost', () => {
    const { budget, clock, freed } = setup();
    budget.observe('whiskers', bed(1));
    expect(budget.holds(clock.now())).toEqual([
      {
        sourceId: 'inverter',
        cost: 1,
        from: start,
        to: new Date(start.getTime() + 600_000),
      },
    ]);
    clock.advance(5 * 60_000);
    budget.observe('whiskers', bed(0.3, 60, 60));
    clock.advance(61_000);
    budget.observe('whiskers', bed(0.3, 60, 60));
    expect(load(budget, clock)).toBe(0);
    expect(freed).toEqual(['inverter']);
  });

  it('a printer without power readings counts while below target', () => {
    const { budget, clock } = setup();
    budget.observe('whiskers', bed(null, 60, 30));
    expect(load(budget, clock)).toBe(1);
    clock.advance(4 * 60_000);
    budget.observe('whiskers', bed(null, 60, 59));
    clock.advance(61_000);
    budget.observe('whiskers', bed(null, 60, 59.5));
    expect(load(budget, clock)).toBe(0);
  });

  it('an M140 S0 dip does not release', () => {
    const { budget, clock, freed } = setup();
    budget.observe('whiskers', bed(1));
    clock.advance(60_000);
    budget.observe('whiskers', bed(0, 0));
    clock.advance(5_000);
    budget.observe('whiskers', bed(1));
    clock.advance(60_000);
    budget.observe('whiskers', bed(1));
    expect(load(budget, clock)).toBe(1);
    expect(freed).toEqual([]);
  });

  it('tryClaim refuses when a manual heat-up took the slot', () => {
    const { budget, clock } = setup(5);
    for (const id of ['luna', 'mittens', 'socks', 'tiger']) {
      expect(budget.tryClaim(id, 'preheat', clock.now())).not.toBeNull();
    }
    budget.observe('whiskers', bed(1));
    expect(budget.tryClaim('ginger', 'preheat', clock.now())).toBeNull();
    expect(load(budget, clock)).toBe(5);
  });

  it('hands a printer that holds a claim the same claim again', () => {
    const { budget, clock } = setup(1);
    const claim = budget.tryClaim('luna', 'preheat', clock.now());
    expect(budget.tryClaim('luna', 'preheat', clock.now())).toBe(claim);
  });

  it('acquire resolves when a hold ends', async () => {
    const { budget, clock } = setup(1);
    const luna = budget.tryClaim('luna', 'preheat', clock.now());
    let got = false;
    const waiting = budget
      .acquire('tiger', 'bed_measurement', new AbortController().signal)
      .then((claim) => {
        got = true;
        return claim;
      });
    await Promise.resolve();
    expect(got).toBe(false);
    luna?.release();
    const claim = await waiting;
    expect(claim).toMatchObject({ printerId: 'tiger', purpose: 'bed_measurement', cost: 1 });
  });

  it('acquire rejects when its signal aborts', async () => {
    const { budget, clock } = setup(1);
    budget.tryClaim('luna', 'preheat', clock.now());
    const controller = new AbortController();
    const waiting = budget.acquire('tiger', 'preheat', controller.signal);
    controller.abort(new Error('block began'));
    await expect(waiting).rejects.toThrow('block began');
  });

  it('acquire rejects a printer whose power source is gone, rather than wait forever', async () => {
    const clock = new FakeClock(start);
    const budget = new PowerBudget({
      clock,
      sources: () => [],
      printers: () => [{ id: 'luna', power: { sourceId: 'inverter', cost: 1 }, preheatS: 600 }],
      onFreed: () => {},
    });
    await expect(
      budget.acquire('luna', 'preheat', new AbortController().signal),
    ).rejects.toBeInstanceOf(PowerSourceMissingError);
  });

  it('acquire resolves when the source grows', async () => {
    let capacity = 1;
    const clock = new FakeClock(start);
    const budget = new PowerBudget({
      clock,
      sources: () => [{ id: 'inverter', locationId: 'farm', name: 'Inverter', capacity }],
      printers: () =>
        ['luna', 'tiger'].map((id) => ({
          id,
          power: { sourceId: 'inverter', cost: 1 },
          preheatS: 600,
        })),
      onFreed: () => {},
    });
    budget.tryClaim('luna', 'preheat', clock.now());
    const waiting = budget.acquire('tiger', 'preheat', new AbortController().signal);
    capacity = 2;
    budget.sourcesChanged();
    expect(await waiting).toMatchObject({ printerId: 'tiger' });
  });

  it('handOverToPreheat keeps the slot', () => {
    const { budget, clock, freed } = setup(1);
    const claim = budget.tryClaim('tiger', 'bed_measurement', clock.now());
    clock.advance(35 * 60_000);
    claim?.handOverToPreheat();
    expect(claim).toMatchObject({ purpose: 'preheat', from: clock.now() });
    expect(budget.tryClaim('luna', 'preheat', clock.now())).toBeNull();
    expect(freed).toEqual([]);
  });

  it('the fallback ends a hold after twice the pre-heat time', () => {
    const { budget, clock, freed } = setup();
    budget.observe('whiskers', bed(1));
    clock.advance(19 * 60_000);
    budget.observe('whiskers', bed(1));
    expect(load(budget, clock)).toBe(1);
    clock.advance(60_000);
    expect(load(budget, clock)).toBe(0);
    expect(freed).toEqual(['inverter']);
    // The bed still draws full power: no new hold until it has stopped once.
    budget.observe('whiskers', bed(1));
    expect(load(budget, clock)).toBe(0);
  });

  it('a printer without a source holds nothing', () => {
    const { budget, clock } = setup(1, ['smokey', 'luna']);
    budget.observe('luna', bed(1));
    expect(load(budget, clock)).toBe(0);
    const claim = budget.tryClaim('luna', 'preheat', clock.now());
    expect(claim).toMatchObject({ sourceId: null, cost: 0 });
    expect(budget.tryClaim('tiger', 'preheat', clock.now())).not.toBeNull();
  });
});
