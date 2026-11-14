import { FakeClock } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { DeliveryLog } from './delivery-log.ts';

const DAY_MS = 86_400_000;

function setup(days = 90) {
  const clock = new FakeClock(new Date('2026-11-14T03:00:00Z'));
  const cuts: Date[] = [];
  const failures: unknown[] = [];
  let failing = false;
  const log = new DeliveryLog({
    clock,
    days: async () => days,
    prune: async (before) => {
      if (failing) throw new Error('the database is down');
      cuts.push(before);
      return { messages: 0, presses: 0 };
    },
    onError: (error) => failures.push(error),
    checkMs: 60_000_000,
  });
  return {
    clock,
    log,
    cuts,
    failures,
    fail: (on: boolean) => {
      failing = on;
    },
  };
}

describe('DeliveryLog', () => {
  it('prunes what is older than deliveryLogDays at start, then once a day', async () => {
    const { clock, log, cuts } = setup(90);
    await log.start();
    expect(cuts).toEqual([new Date(clock.now().getTime() - 90 * DAY_MS)]);

    clock.advance(23 * 3_600_000);
    await log.tick();
    expect(cuts).toHaveLength(1);

    clock.advance(3_600_000);
    await log.tick();
    expect(cuts).toHaveLength(2);
    expect(cuts[1]).toEqual(new Date(clock.now().getTime() - 90 * DAY_MS));
    await log.stop();
  });

  it('a failed prune is reported and tried again at the next check', async () => {
    const { log, cuts, failures, fail } = setup(30);
    fail(true);
    await log.start();
    expect(failures).toHaveLength(1);
    fail(false);
    await log.tick();
    expect(cuts).toHaveLength(1);
    await log.stop();
  });
});
