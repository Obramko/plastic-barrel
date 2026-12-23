import { FakeClock, type Situation, startKey } from '@plastic-barrel/core';
import { playerFixtures as cats } from '@plastic-barrel/core/testing';
import { describe, expect, it } from 'vitest';
import { ForecastRunner } from './forecast-runner.ts';
import { playLocation } from './player-forecast.ts';
import { heldOf, type PlayerSnapshot } from './player-input.ts';

const printers = ['Whiskers', 'Mittens'].map((name) => cats.printer(name, { queueIds: ['Day'] }));
const day = cats.queue('Day', [cats.row('Day', ['Wand handles x6'], 60)], { ends: 'here' });

/** The cat room at `now`: Whiskers and Mittens on a Day queue of wand handles. */
function snapshot(now: Date): PlayerSnapshot {
  return {
    input: cats.input(now, printers, [day]),
    auto: printers,
    busy: new Map(),
    waiting: new Map(),
    visitValues: {
      farmValues: {
        toleranceS: 20 * 60,
        intervalS: 0,
        idleAllowance: 0,
        clearMinS: 0,
        clearMaxS: 0,
        spoolChangeMaxS: 0,
      },
      people: {},
      lastVisitAt: {},
    },
  };
}

describe('the forecast of a location on the forecast runner', () => {
  const until = cats.at('18:00', 1);

  it('the same farm within the same minute reuses the forecast; another minute computes it again', async () => {
    const runner = new ForecastRunner();
    const first = await playLocation(runner, snapshot(cats.at('09:00')), cats.LOCATION, { until });
    expect(first.starts.length).toBeGreaterThan(0);
    const again = await playLocation(
      runner,
      snapshot(new Date(cats.at('09:00').getTime() + 20_000)),
      cats.LOCATION,
      { until },
    );
    expect(again).toBe(first);
    const later = await playLocation(runner, snapshot(cats.at('09:01')), cats.LOCATION, { until });
    expect(later).not.toBe(first);
  });

  it('another tolerance, another row or another first pick computes the forecast again', async () => {
    const runner = new ForecastRunner();
    const farm = snapshot(cats.at('09:00'));
    const first = await playLocation(runner, farm, cats.LOCATION, { until });
    const tolerance = await playLocation(runner, farm, cats.LOCATION, { until, toleranceS: 600 });
    expect(tolerance).not.toBe(first);
    const preview = await playLocation(runner, farm, cats.LOCATION, {
      until,
      queues: [cats.queue('Day', [cats.row('Day', ['Feather clips x24'], 48)], { ends: 'here' })],
    });
    expect(preview).not.toBe(first);
    const groupPick = new Map([['Day', 'least_idle' as const]]);
    const idle = { ...farm, input: { ...farm.input, groupPick } };
    expect(await playLocation(runner, idle, cats.LOCATION, { until })).not.toBe(first);
    expect(await playLocation(runner, farm, cats.LOCATION, { until })).toBe(first);
  });

  it.each(['queues', 'rows', 'parts', 'products'] as const)(
    'a pause of %s, its end and its lifting count at once',
    async (kind) => {
      const runner = new ForecastRunner();
      const farm = snapshot(cats.at('09:00'));
      const paused = (end: Date | null) => {
        const none = { queues: new Map(), rows: new Map(), parts: new Map(), products: new Map() };
        const pauses = { ...none, [kind]: new Map([['Day', end]]) };
        return { ...farm, input: { ...farm.input, paused: pauses } };
      };
      const play = (one: typeof farm) => playLocation(runner, one, cats.LOCATION, { until });
      const first = await play(farm);
      const held = await play(paused(null));
      expect(held).not.toBe(first);
      expect(await play(paused(cats.at('12:00')))).not.toBe(held);
      if (kind === 'queues') expect(held.starts).toEqual([]);
      expect((await play(farm)).starts).toEqual(first.starts);
    },
  );
});

describe('a queue on an outside scheduler in the forecast (rethink spec 11.6i)', () => {
  const night = cats.queue(
    'Night',
    [cats.row('Night', ['Wand handles x6', 'Wand handles x10'], 200)],
    { schedulerId: 'longest-plate-first' },
  );
  const whiskers = cats.printer('Whiskers', { queueIds: ['Night'] });
  const farm = (): PlayerSnapshot => ({
    input: cats.input(cats.at('09:00'), [whiskers], [night]),
    auto: [whiskers],
    busy: new Map(),
    waiting: new Map(),
    visitValues: snapshot(cats.at('09:00')).visitValues,
  });
  const until = cats.at('18:00', 3);
  const clock = new FakeClock(cats.at('09:00'));
  /** A scheduler that always takes the longer handles. */
  const longest = (asked: number[]) => ({
    clock,
    imagining: async () => new Set(['longest-plate-first']),
    ask: async (_id: string, situations: Situation[]) => {
      asked.push(situations.length);
      return new Map(
        situations.map((one) => [
          one.key,
          {
            kind: 'start' as const,
            rowId: night.rows[0]?.id ?? '',
            plateId: 'Wand handles x10',
            sentence: 'Whiskers takes the longer handles.',
          },
        ]),
      );
    },
  });

  it('plays the scheduler’s answers for two days and the list order after', async () => {
    const asked: number[] = [];
    const played = await playLocation(
      new ForecastRunner(),
      farm(),
      cats.LOCATION,
      { until },
      longest(asked),
    );
    const twoDays = cats.at('09:00', 2);
    const early = played.starts.filter((start) => start.printAt < twoDays);
    const late = played.starts.filter((start) => start.printAt >= twoDays);
    expect(early.length).toBeGreaterThan(0);
    expect(early.every((start) => start.plateId === 'Wand handles x10')).toBe(true);
    expect(late.every((start) => start.plateId === 'Wand handles x6')).toBe(true);
    expect(late.every((start) => played.listOrdered.has(startKey(start)))).toBe(true);
  });

  it('a scheduler that does not answer, or does not imagine, gets the list order', async () => {
    const silent = { ...longest([]), ask: async () => new Map() };
    const quiet = await playLocation(
      new ForecastRunner(),
      farm(),
      cats.LOCATION,
      { until },
      silent,
    );
    expect(quiet.starts.every((start) => start.plateId === 'Wand handles x6')).toBe(true);
    const asked: number[] = [];
    const none = { ...longest(asked), imagining: async () => new Set<string>() };
    await playLocation(new ForecastRunner(), farm(), cats.LOCATION, { until }, none);
    expect(asked).toEqual([]);
  });
});

describe('what the location forecast waits for (paused, needs check, bed measurements)', () => {
  const until = cats.at('18:00');

  it('a paused printer starts nothing before the visit that sees to it and its print ends', async () => {
    const farm: PlayerSnapshot = {
      ...snapshot(cats.at('09:00')),
      // Mittens paused for a spool with an hour of the print left; the visit forecast's plan does
      // not list her as a plate to clear.
      held: new Map([
        ['mittens', { readyAt: cats.at('09:00'), action: 'spool_change', printsOnS: 3600 }],
      ]),
    };
    const forecast = await playLocation(new ForecastRunner(), farm, cats.LOCATION, { until });
    const first = forecast.starts.find((start) => start.printerId === 'mittens');
    expect(first?.printAt).toEqual(cats.at('10:00'));
  });

  it('a printer that needs a check waits for the check, and only once', async () => {
    const farm: PlayerSnapshot = {
      ...snapshot(cats.at('09:00')),
      waiting: new Map([['mittens', cats.at('09:30')]]),
      held: new Map([
        ['mittens', { readyAt: cats.at('09:30'), action: 'check', printsOnS: null } as const],
      ]),
    };
    const forecast = await playLocation(new ForecastRunner(), farm, cats.LOCATION, { until });
    const visits = forecast.visits.filter(
      (visit) => visit.at.getTime() === cats.at('09:30').getTime(),
    );
    expect(visits.map((visit) => visit.visit.printers.map((one) => one.printerId))).toEqual([
      ['mittens'],
    ]);
    expect(forecast.starts.find((start) => start.printerId === 'mittens')?.printAt).toEqual(
      cats.at('09:30'),
    );
  });

  it('a printer measuring its bed is free once the measurement ends', async () => {
    const farm: PlayerSnapshot = {
      ...snapshot(cats.at('09:00')),
      busyUntil: new Map([['whiskers', cats.at('09:40')]]),
    };
    const forecast = await playLocation(new ForecastRunner(), farm, cats.LOCATION, { until });
    expect(forecast.starts.find((start) => start.printerId === 'whiskers')?.printAt).toEqual(
      cats.at('09:40'),
    );
  });

  it('a measurement that falls due goes in front of a plate', async () => {
    const farm: PlayerSnapshot = {
      ...snapshot(cats.at('09:00')),
      measurements: new Map([
        [
          'whiskers',
          {
            lastDoneAt: cats.at('08:00', -1),
            intervalDays: 1,
            forceDays: null,
            expectedS: 1800,
            heatUpS: 900,
          },
        ],
      ]),
    };
    const forecast = await playLocation(new ForecastRunner(), farm, cats.LOCATION, { until });
    expect(forecast.measurements).toEqual([
      { printerId: 'whiskers', from: cats.at('09:00'), to: cats.at('09:45'), forced: false },
    ]);
    expect(forecast.starts.find((start) => start.printerId === 'whiskers')?.printAt).toEqual(
      cats.at('09:45'),
    );
  });
});

describe('the printers that wait for a person, from their state', () => {
  const now = cats.at('09:00');

  it('a paused print with its time left, a check, a bed measurement; a free printer is none', () => {
    const { held, busyUntil } = heldOf(
      [
        {
          id: 'mittens',
          state: {
            kind: 'busy',
            endsAt: cats.at('10:30'),
            plateId: null,
            parts: [],
            paused: true,
            needsSpool: true,
          },
        },
        {
          id: 'socks',
          state: {
            kind: 'busy',
            endsAt: new Date(Number.NaN),
            plateId: null,
            parts: [],
            paused: true,
          },
        },
        {
          id: 'luna',
          state: { kind: 'unavailable', reason: 'needs_check', readyAt: cats.at('08:40') },
        },
        { id: 'tom', state: { kind: 'measuring', endsAt: cats.at('09:45') } },
        { id: 'whiskers', state: { kind: 'ready' } },
      ],
      now,
    );
    expect(held).toEqual(
      new Map([
        ['mittens', { readyAt: now, action: 'spool_change', printsOnS: 5400 }],
        ['socks', { readyAt: now, action: 'look', printsOnS: null }],
        ['luna', { readyAt: cats.at('08:40'), action: 'check', printsOnS: null }],
      ]),
    );
    expect(busyUntil).toEqual(new Map([['tom', cats.at('09:45')]]));
  });
});

describe('a clearing hold in the forecast (spec 4.2.15)', () => {
  const until = cats.at('18:00');
  /** Whiskers' last plate has been ready since 08:30; Mittens is clear. */
  const farm = (clearingHold?: PlayerSnapshot['clearingHold']): PlayerSnapshot => ({
    ...snapshot(cats.at('09:00')),
    waiting: new Map([['whiskers', cats.at('08:30')]]),
    ...(clearingHold === undefined ? {} : { clearingHold }),
  });
  const whiskersStarts = async (snap: PlayerSnapshot) =>
    (await playLocation(new ForecastRunner(), snap, cats.LOCATION, { until })).starts.filter(
      (start) => start.printerId === 'whiskers',
    );

  it('without a hold, Whiskers is cleared and prints again before noon', async () => {
    const starts = await whiskersStarts(farm());
    expect(starts[0]?.printAt.getTime()).toBeLessThan(cats.at('12:00').getTime());
  });

  it('a hold without an end keeps Whiskers’ plate on the bed: nothing starts there', async () => {
    expect(await whiskersStarts(farm({ until: null }))).toEqual([]);
  });

  it('a hold until noon clears Whiskers no earlier than noon', async () => {
    const starts = await whiskersStarts(farm({ until: cats.at('12:00') }));
    expect(starts.length).toBeGreaterThan(0);
    expect(starts[0]?.printAt.getTime()).toBeGreaterThanOrEqual(cats.at('12:00').getTime());
  });

  it('another hold computes the forecast again', async () => {
    const runner = new ForecastRunner();
    const free = await playLocation(runner, farm(), cats.LOCATION, { until });
    const held = await playLocation(runner, farm({ until: null }), cats.LOCATION, { until });
    expect(held).not.toBe(free);
  });
});
