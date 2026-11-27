import { FakeClock, type Situation, startKey } from '@plastic-barrel/core';
import { playerFixtures as cats } from '@plastic-barrel/core/testing';
import { describe, expect, it } from 'vitest';
import { ForecastRunner } from './forecast-runner.ts';
import { playLocation } from './player-forecast.ts';
import type { PlayerSnapshot } from './player-input.ts';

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

  it('another tolerance or another row computes the forecast again', async () => {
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
    expect(await playLocation(runner, farm, cats.LOCATION, { until })).toBe(first);
  });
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
