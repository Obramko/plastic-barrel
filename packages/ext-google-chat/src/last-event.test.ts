import { FakeClock } from '@plastic-barrel/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LastEventReporter } from './last-event.ts';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  const clock = new FakeClock(new Date('2026-11-17T08:00:00.000Z'));
  const reported: string[] = [];
  const reporter = new LastEventReporter({
    clock,
    report: async (at) => {
      reported.push(at.toISOString());
    },
    onError: () => {},
  });
  const later = async (ms: number) => {
    clock.advance(ms);
    await vi.advanceTimersByTimeAsync(ms);
  };
  return { clock, reported, reporter, later };
}

describe('LastEventReporter', () => {
  it('reports the first event at once and the latest one at most once a minute', async () => {
    const { reported, reporter, later } = setup();
    reporter.seen();
    await later(0);
    expect(reported).toEqual(['2026-11-17T08:00:00.000Z']);
    await later(10_000);
    reporter.seen();
    await later(20_000);
    reporter.seen();
    await later(29_999);
    expect(reported).toHaveLength(1);
    await later(1);
    expect(reported).toEqual(['2026-11-17T08:00:00.000Z', '2026-11-17T08:00:30.000Z']);
    await later(120_000);
    expect(reported).toHaveLength(2);
    reporter.seen();
    await later(0);
    expect(reported.at(-1)).toBe('2026-11-17T08:03:00.000Z');
    await reporter.stop();
  });

  it('reports what waits when it stops', async () => {
    const { reported, reporter, later } = setup();
    reporter.seen();
    await later(5_000);
    reporter.seen();
    await reporter.stop();
    expect(reported).toEqual(['2026-11-17T08:00:00.000Z', '2026-11-17T08:00:05.000Z']);
  });
});
