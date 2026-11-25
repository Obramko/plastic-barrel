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
