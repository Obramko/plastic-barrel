import { describe, expect, it } from 'vitest';
import { FakeClock } from './clock.ts';
import { PowerBudget, PowerSourceMissingError } from './power-budget.ts';

const start = new Date('2026-11-06T06:40:00Z');
const NAMES = ['luna', 'mittens', 'socks', 'tiger', 'ginger', 'whiskers'];

function setup(capacity = 4, withoutSource: string[] = []) {
  const clock = new FakeClock(start);
  const freed: string[] = [];
  const budget = new PowerBudget({
    clock,
    sources: () => [{ id: 'inverter', locationId: 'farm', name: 'Inverter', capacity }],
    printer: (id) =>
      NAMES.includes(id)
        ? {
            power: withoutSource.includes(id) ? null : { sourceId: 'inverter', cost: 1 },
            preheatS: 600,
          }
        : null,
    onFreed: (sourceId) => freed.push(sourceId),
  });
  return { clock, budget, freed };
}

const load = (budget: PowerBudget, clock: FakeClock) =>
  budget.holds(clock.now()).reduce((sum, hold) => sum + hold.cost, 0);

describe('PowerBudget', () => {
  it('a pre-heat holds its cost from the claim until it is released', () => {
    const { budget, clock, freed } = setup();
    const claim = budget.tryClaim('whiskers', 'preheat', clock.now());
    expect(budget.held('inverter')).toBe(1);
    expect(budget.holds(clock.now())).toEqual([
      {
        sourceId: 'inverter',
        cost: 1,
        from: start,
        to: new Date(start.getTime() + 600_000),
      },
    ]);
    claim?.release();
    expect(budget.held('inverter')).toBe(0);
    expect(load(budget, clock)).toBe(0);
    expect(freed).toEqual(['inverter']);
  });

  it('a released pre-heat lets the next waiting start go', async () => {
    const { budget, clock } = setup(1);
    const luna = budget.tryClaim('luna', 'preheat', clock.now());
    const waiting = budget.acquire('tiger', 'preheat', new AbortController().signal);
    luna?.release();
    expect(await waiting).toMatchObject({ printerId: 'tiger', purpose: 'preheat' });
    expect(budget.held('inverter')).toBe(1);
  });

  it('tryClaim refuses when the farm’s own heat-ups fill the source', () => {
    const { budget, clock } = setup(4);
    for (const id of ['luna', 'mittens', 'socks', 'tiger']) {
      expect(budget.tryClaim(id, 'preheat', clock.now())).not.toBeNull();
    }
    expect(budget.tryClaim('ginger', 'preheat', clock.now())).toBeNull();
    expect(load(budget, clock)).toBe(4);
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
      printer: () => ({ power: { sourceId: 'inverter', cost: 1 }, preheatS: 600 }),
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
      printer: () => ({ power: { sourceId: 'inverter', cost: 1 }, preheatS: 600 }),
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

  it('a printer without a source holds nothing', () => {
    const { budget, clock } = setup(1, ['smokey', 'luna']);
    const claim = budget.tryClaim('luna', 'preheat', clock.now());
    expect(claim).toMatchObject({ sourceId: null, cost: 0 });
    expect(load(budget, clock)).toBe(0);
    expect(budget.tryClaim('tiger', 'preheat', clock.now())).not.toBeNull();
  });

  it('a start under way that claims later holds its pre-heat from now', () => {
    const { budget, clock } = setup(2, ['smokey']);
    clock.advance(60_000);
    // Tiger's start uploads its file and will claim before it heats; Luna claimed already, and
    // Smokey has no source.
    const claim = budget.tryClaim('luna', 'preheat', start);
    const holds = budget.holds(clock.now(), ['tiger', 'luna', 'smokey']);
    expect(holds).toEqual([
      {
        sourceId: 'inverter',
        cost: 1,
        from: start,
        to: new Date(start.getTime() + 600_000),
      },
      {
        sourceId: 'inverter',
        cost: 1,
        from: clock.now(),
        to: new Date(clock.now().getTime() + 600_000),
      },
    ]);
    claim?.release();
    // Nothing is claimed by these holds: Whiskers still finds room.
    expect(budget.tryClaim('whiskers', 'preheat', clock.now())).not.toBeNull();
  });
});
