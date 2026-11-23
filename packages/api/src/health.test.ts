import type { PrinterView } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { readHealth } from './health.ts';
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
        notifications: { open: 3, raisedLastHour: 5 },
        eventStreams: { clients: 4, tokens: 1 },
        uploadSessions: { open: 1, receiving: 1, bytes: 42 },
      },
    });
  });
});
