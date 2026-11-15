import type { PrinterView } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { DecisionRunStats, readHealth } from './health.ts';
import { PrinterEventStats } from './printer-events.ts';

const T0 = Date.UTC(2026, 10, 15, 9, 0, 0);

function clockAt(ms: number) {
  let now = ms;
  return {
    clock: { now: () => new Date(now) },
    set(next: number) {
      now = next;
    },
  };
}

describe('DecisionRunStats', () => {
  it('keeps the last run and counts the runs and failures of the last hour', () => {
    const time = clockAt(T0);
    const stats = new DecisionRunStats({ clock: time.clock });
    expect(stats.view()).toEqual({ lastRun: null, runsLastHour: 0, failedLastHour: 0 });
    const run = (at: number, failed: boolean) =>
      stats.record({
        events: ['tick'],
        mode: 'shadow',
        startedAt: new Date(at),
        endedAt: new Date(at + 30),
        failed,
      });
    run(T0, false);
    run(T0 + 30 * 60_000, true);
    run(T0 + 50 * 60_000, false);
    time.set(T0 + 70 * 60_000);
    expect(stats.view()).toEqual({
      lastRun: {
        at: new Date(T0 + 50 * 60_000),
        tookMs: 30,
        events: ['tick'],
        failed: false,
      },
      runsLastHour: 2,
      failedLastHour: 1,
    });
  });
});

describe('readHealth', () => {
  it('gathers the server, storage, printers and queues into one answer', async () => {
    const time = clockAt(T0 + 90_000);
    const events = new PrinterEventStats({ clock: time.clock });
    events.record({
      printerId: 'p-mittens',
      type: 'snapshot',
      arrivedAt: new Date(T0 + 80_000),
      startedAt: new Date(T0 + 80_005),
      endedAt: new Date(T0 + 80_007),
    });
    const runs = new DecisionRunStats({ clock: time.clock });
    const health = await readHealth({
      clock: time.clock,
      version: '0.0.0',
      commit: 'abc1234',
      startedAt: new Date(T0),
      memory: () => ({ rss: 300, heapUsed: 100, heapTotal: 200 }),
      loopDelay: () => ({ p50Ms: 1, p99Ms: 4, maxMs: 9 }),
      database: async () => ({ bytes: 5000, tables: [{ name: 'printer_log', bytes: 3000 }] }),
      files: async () => ({
        disk: { totalBytes: 1000, freeBytes: 400 },
        backends: [{ backend: 'disk', files: 3, bytes: 600 }],
        consumers: [],
        unused: 1,
      }),
      printers: () => [
        {
          id: 'p-mittens',
          name: 'Mittens',
          snapshot: { connection: 'online' },
        } as unknown as PrinterView,
      ],
      queuedEvents: () => 2,
      events,
      scheduler: { mode: () => 'shadow', waiting: () => 1, runs },
      dispatchJobs: () => 0,
      notifications: async () => ({ open: 3, raisedLastHour: 5 }),
      streams: () => ({ clients: 4, tokens: 1 }),
      uploads: () => ({ open: 1, receiving: 1, bytes: 42 }),
    });
    expect(health).toEqual({
      readAt: new Date(T0 + 90_000).toISOString(),
      server: {
        version: '0.0.0',
        commit: 'abc1234',
        node: process.version,
        startedAt: new Date(T0).toISOString(),
        uptimeS: 90,
        memory: { rssBytes: 300, heapUsedBytes: 100, heapTotalBytes: 200 },
        loopDelay: { p50Ms: 1, p99Ms: 4, maxMs: 9 },
      },
      storage: {
        database: { bytes: 5000, tables: [{ name: 'printer_log', bytes: 3000 }] },
        files: { backends: [{ backend: 'disk', files: 3, bytes: 600 }], unused: 1 },
        volume: { totalBytes: 1000, freeBytes: 400 },
      },
      printers: [
        {
          id: 'p-mittens',
          name: 'Mittens',
          connection: 'online',
          eventsLastMinute: 1,
          eventsPerMinute: 1,
          lastEventAt: new Date(T0 + 80_000).toISOString(),
          waitP95Ms: 5,
          waitMaxMs: 5,
          tookMaxMs: 2,
          queued: 2,
        },
      ],
      queues: {
        scheduler: {
          mode: 'shadow',
          waiting: 1,
          lastRun: null,
          runsLastHour: 0,
          failedLastHour: 0,
        },
        dispatchJobs: { running: 0 },
        notifications: { open: 3, raisedLastHour: 5 },
        eventStreams: { clients: 4, tokens: 1 },
        uploadSessions: { open: 1, receiving: 1, bytes: 42 },
      },
    });
  });
});
