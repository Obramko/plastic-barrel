import { describe, expect, it } from 'vitest';
import { FakeClock } from '../clock.ts';
import { FakeScheduler } from './fake-scheduler.ts';

describe('FakeScheduler', () => {
  it('keeps the delay of every timer set, cancelled or fired', async () => {
    const schedule = new FakeScheduler(new FakeClock(new Date('2026-11-16T08:00:00Z')));
    const cancel = schedule.after(30 * 60_000, () => undefined);
    schedule.after(1_000, () => undefined);
    cancel();
    await schedule.advance(1_000);
    expect(schedule.delays).toEqual([30 * 60_000, 1_000]);
    expect(schedule.pending).toBe(0);
  });
});
