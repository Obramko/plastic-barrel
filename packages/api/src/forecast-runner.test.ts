import { describe, expect, it } from 'vitest';
import { ForecastRunner } from './forecast-runner.ts';

/** Burns about `ms` of the thread, as a step of a long forecast does. */
function busy(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // spin
  }
}

/** A forecast of `steps` steps of `ms` each; counts how often it is started. */
function slow(steps: number, ms: number, result: string) {
  const started = { count: 0 };
  function* run(): Generator<void, string, void> {
    started.count += 1;
    for (let step = 0; step < steps; step++) {
      busy(ms);
      yield;
    }
    return result;
  }
  return { run, started };
}

describe('running forecasts without blocking the server', () => {
  it('other work runs while a long forecast computes', async () => {
    const runner = new ForecastRunner({ sliceMs: 5 });
    const forecast = slow(100, 2, 'cat room');
    const order: string[] = [];
    const running = runner.run('cat-room', forecast.run).then((result) => {
      order.push(`forecast ${result}`);
    });
    // A request that arrives while the forecast runs, such as a printer's event.
    setTimeout(() => order.push('other request'), 1);
    await running;
    expect(order).toEqual(['other request', 'forecast cat room']);
  });

  it('two requests for the same forecast while it runs share one computation', async () => {
    const runner = new ForecastRunner({ sliceMs: 5 });
    const forecast = slow(20, 1, 'cat room');
    const [first, second] = await Promise.all([
      runner.run('cat-room', forecast.run),
      runner.run('cat-room', forecast.run),
    ]);
    expect([first, second]).toEqual(['cat room', 'cat room']);
    expect(forecast.started.count).toBe(1);
  });

  it('a finished forecast is reused while its inputs stay the same, and computed again when they change', async () => {
    const runner = new ForecastRunner({ sliceMs: 5 });
    const forecast = slow(3, 0, 'cat room');
    await runner.run('cat-room tolerance 20', forecast.run);
    await runner.run('cat-room tolerance 20', forecast.run);
    expect(forecast.started.count).toBe(1);
    await runner.run('cat-room tolerance 15', forecast.run);
    expect(forecast.started.count).toBe(2);
  });

  it('keeps only the latest forecasts', async () => {
    const runner = new ForecastRunner({ sliceMs: 5, keep: 2 });
    const forecast = slow(1, 0, 'cat room');
    for (const key of ['whiskers', 'mittens', 'tom', 'whiskers']) {
      await runner.run(key, forecast.run);
    }
    // Whiskers fell out when Tom came in, so it is computed again.
    expect(forecast.started.count).toBe(4);
  });

  it('a forecast that fails is not kept', async () => {
    const runner = new ForecastRunner({ sliceMs: 5 });
    let calls = 0;
    // biome-ignore lint/correctness/useYield: a forecast that fails before its first step.
    function* broken(): Generator<void, string, void> {
      calls += 1;
      throw new Error('no presence for the cat room');
    }
    await expect(runner.run('cat-room', broken)).rejects.toThrow('no presence');
    await expect(runner.run('cat-room', broken)).rejects.toThrow('no presence');
    expect(calls).toBe(2);
  });
});
