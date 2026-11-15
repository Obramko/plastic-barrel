import { monitorEventLoopDelay } from 'node:perf_hooks';
import type {
  Clock,
  DecisionRun,
  PrinterView,
  SchedulerEventKind,
  SchedulerMode,
} from '@plastic-barrel/core';
import type { DatabaseSize, FileStats } from '@plastic-barrel/db';
import type { PrinterEventStats } from './printer-events.ts';

const HOUR_MS = 3_600_000;

/** The scheduler's decision runs of the last hour, for the health view (F31). */
export class DecisionRunStats {
  readonly #clock: Clock;
  #runs: Array<{ at: number; failed: boolean }> = [];
  #last: DecisionRun | null = null;

  constructor(deps: { clock: Clock }) {
    this.#clock = deps.clock;
  }

  record(run: DecisionRun): void {
    this.#last = run;
    this.#runs.push({ at: run.startedAt.getTime(), failed: run.failed });
    this.#prune(run.startedAt.getTime());
  }

  view(): {
    lastRun: { at: Date; tookMs: number; events: SchedulerEventKind[]; failed: boolean } | null;
    runsLastHour: number;
    failedLastHour: number;
  } {
    this.#prune(this.#clock.now().getTime());
    const last = this.#last;
    return {
      lastRun:
        last === null
          ? null
          : {
              at: last.startedAt,
              tookMs: last.endedAt.getTime() - last.startedAt.getTime(),
              events: last.events,
              failed: last.failed,
            },
      runsLastHour: this.#runs.length,
      failedLastHour: this.#runs.filter((run) => run.failed).length,
    };
  }

  #prune(now: number): void {
    const from = now - HOUR_MS;
    const first = this.#runs.findIndex((run) => run.at > from);
    if (first === -1) this.#runs = [];
    else if (first > 0) this.#runs = this.#runs.slice(first);
  }
}

/** How often the event loop delay is sampled, in milliseconds. */
const RESOLUTION_MS = 10;

/** How late the event loop ran over the last minute, in milliseconds. */
export interface LoopDelay {
  p50Ms: number;
  p99Ms: number;
  maxMs: number;
}

/**
 * Watches the event loop's delay, the plainest sign of whether the server keeps up; the figures
 * cover the minute before the last reset. Returns the reader and the way to stop.
 */
export function watchLoopDelay(): { read: () => LoopDelay | null; stop: () => void } {
  const histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
  histogram.enable();
  let last: LoopDelay | null = null;
  // The histogram measures the whole timer interval; the delay is what comes on top of it.
  const toMs = (ns: number) => Math.max(0, Math.round((ns / 1e6 - RESOLUTION_MS) * 10) / 10);
  const take = () => {
    if (histogram.count > 0) {
      last = {
        p50Ms: toMs(histogram.percentile(50)),
        p99Ms: toMs(histogram.percentile(99)),
        maxMs: toMs(histogram.max),
      };
    }
    histogram.reset();
  };
  const timer = setInterval(take, 60_000);
  timer.unref();
  return {
    read: () => {
      // Before the first minute is over, the figures so far.
      if (last === null && histogram.count > 0) {
        return {
          p50Ms: toMs(histogram.percentile(50)),
          p99Ms: toMs(histogram.percentile(99)),
          maxMs: toMs(histogram.max),
        };
      }
      return last;
    },
    stop: () => {
      clearInterval(timer);
      histogram.disable();
    },
  };
}

/** Where the health view reads each of its parts. */
export interface HealthSources {
  clock: Clock;
  version: string;
  commit: string | null;
  startedAt: Date;
  memory: () => { rss: number; heapUsed: number; heapTotal: number };
  loopDelay: () => LoopDelay | null;
  database: () => Promise<DatabaseSize>;
  files: () => Promise<FileStats>;
  printers: () => PrinterView[];
  queuedEvents: (printerId: string) => number;
  events: PrinterEventStats;
  scheduler: { mode: () => SchedulerMode; waiting: () => number; runs: DecisionRunStats };
  dispatchJobs: () => number;
  notifications: () => Promise<{ open: number; raisedLastHour: number }>;
  streams: () => { clients: number; tokens: number };
  uploads: () => { open: number; receiving: number; bytes: number };
}

/** The manager's own health, read now (F31). Read only; nothing is stored. */
export async function readHealth(sources: HealthSources) {
  const now = sources.clock.now();
  const [database, files, notifications] = await Promise.all([
    sources.database(),
    sources.files(),
    sources.notifications(),
  ]);
  const memory = sources.memory();
  const runs = sources.scheduler.runs.view();
  return {
    readAt: now.toISOString(),
    server: {
      version: sources.version,
      commit: sources.commit,
      node: process.version,
      startedAt: sources.startedAt.toISOString(),
      uptimeS: Math.max(0, Math.round((now.getTime() - sources.startedAt.getTime()) / 1000)),
      memory: {
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal,
      },
      loopDelay: sources.loopDelay(),
    },
    storage: {
      database,
      files: { backends: files.backends, unused: files.unused },
      volume: files.disk,
    },
    printers: sources
      .printers()
      .map((printer) => {
        const events = sources.events.view(printer.id);
        return {
          id: printer.id,
          name: printer.name,
          connection: printer.snapshot.connection,
          eventsLastMinute: events.lastMinute,
          eventsPerMinute: events.perMinute,
          lastEventAt: events.lastAt?.toISOString() ?? null,
          waitP95Ms: events.waitP95Ms,
          waitMaxMs: events.waitMaxMs,
          tookMaxMs: events.tookMaxMs,
          queued: sources.queuedEvents(printer.id),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
    queues: {
      scheduler: {
        mode: sources.scheduler.mode(),
        waiting: sources.scheduler.waiting(),
        lastRun:
          runs.lastRun === null ? null : { ...runs.lastRun, at: runs.lastRun.at.toISOString() },
        runsLastHour: runs.runsLastHour,
        failedLastHour: runs.failedLastHour,
      },
      dispatchJobs: { running: sources.dispatchJobs() },
      notifications,
      eventStreams: sources.streams(),
      uploadSessions: sources.uploads(),
    },
  };
}

export type Health = Awaited<ReturnType<typeof readHealth>>;
