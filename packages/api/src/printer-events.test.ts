import { describe, expect, it } from 'vitest';
import { PrinterEventStats } from './printer-events.ts';

const T0 = Date.UTC(2026, 10, 15, 9, 0, 0);

function setup() {
  let now = T0;
  const clock = { now: () => new Date(now) };
  const stats = new PrinterEventStats({ clock });
  const at = (ms: number) => new Date(ms);
  const event = (printerId: string, arrived: number, waitMs = 0, tookMs = 0) =>
    stats.record({
      printerId,
      type: 'snapshot',
      arrivedAt: at(arrived),
      startedAt: at(arrived + waitMs),
      endedAt: at(arrived + waitMs + tookMs),
    });
  return {
    stats,
    event,
    set(ms: number) {
      now = ms;
    },
  };
}

describe('PrinterEventStats', () => {
  it('knows nothing of a printer that sent nothing', () => {
    const { stats } = setup();
    expect(stats.view('mittens')).toEqual({
      lastMinute: 0,
      perMinute: 0,
      lastAt: null,
      waitP95Ms: null,
      waitMaxMs: null,
      tookMaxMs: null,
    });
  });

  it('counts the events of the last minute and the average per minute over 15 minutes', () => {
    const context = setup();
    // 30 events in the first minute, 6 in the last.
    for (let i = 0; i < 30; i++) context.event('mittens', T0 + i * 1000);
    for (let i = 0; i < 6; i++) context.event('mittens', T0 + 14 * 60_000 + i * 5000);
    context.set(T0 + 15 * 60_000 - 1);
    const view = context.stats.view('mittens');
    expect(view.lastMinute).toBe(6);
    expect(view.perMinute).toBeCloseTo(36 / 15, 5);
    expect(view.lastAt).toEqual(new Date(T0 + 14 * 60_000 + 25_000));
    expect(context.stats.view('socks').lastMinute).toBe(0);
  });

  it('averages over the time it has watched when that is less than 15 minutes', () => {
    const context = setup();
    for (let i = 0; i < 20; i++) context.event('tiger', T0 + i * 3000);
    context.set(T0 + 2 * 60_000);
    expect(context.stats.view('tiger').perMinute).toBeCloseTo(10, 5);
  });

  it('forgets events older than 15 minutes', () => {
    const context = setup();
    context.event('socks', T0);
    context.set(T0 + 16 * 60_000);
    context.event('socks', T0 + 16 * 60_000);
    const view = context.stats.view('socks');
    expect(view.lastMinute).toBe(1);
    expect(view.perMinute).toBeCloseTo(1 / 15, 5);
  });

  it('reports queue waits of the last 5 minutes: the 95th percentile and the maximum', () => {
    const context = setup();
    for (let i = 0; i < 100; i++) context.event('mittens', T0 + i * 100, i, 2);
    context.event('mittens', T0 + 20_000, 900, 40);
    context.set(T0 + 60_000);
    const view = context.stats.view('mittens');
    expect(view.waitMaxMs).toBe(900);
    expect(view.waitP95Ms).toBe(95);
    expect(view.tookMaxMs).toBe(40);
    context.set(T0 + 6 * 60_000);
    expect(context.stats.view('mittens').waitMaxMs).toBeNull();
  });

  it('drops a printer on request', () => {
    const context = setup();
    context.event('tiger', T0);
    context.stats.forget('tiger');
    expect(context.stats.view('tiger').lastAt).toBeNull();
  });
});
