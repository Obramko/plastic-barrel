import type { Clock, EventTiming } from '@plastic-barrel/core';

const MINUTE_MS = 60_000;
/** The events are counted over this long. */
const COUNT_WINDOW_MS = 15 * MINUTE_MS;
/** Queue waits are kept this long. */
const WAIT_WINDOW_MS = 5 * MINUTE_MS;
/** At most this many waits per printer, the newest. */
const MAX_WAITS = 5000;
/** Events are counted in slots this long. */
const SLOT_MS = 10_000;

/** How busy a printer's event stream is and how long its events wait to be handled. */
export interface PrinterEventView {
  /** Events in the last minute. */
  lastMinute: number;
  /** Events per minute on average over the last 15 minutes, or since the count began. */
  perMinute: number;
  /** When the last event arrived; null when none did in the last 15 minutes. */
  lastAt: Date | null;
  /** The 95th percentile and the longest wait in the printer's queue over the last 5 minutes. */
  waitP95Ms: number | null;
  waitMaxMs: number | null;
  /** The longest an event took to handle over the last 5 minutes. */
  tookMaxMs: number | null;
}

interface PrinterCounts {
  /** Event counts by slot number (time divided by `SLOT_MS`). */
  slots: Map<number, number>;
  waits: Array<{ at: number; waitMs: number; tookMs: number }>;
  lastAt: number | null;
}

/**
 * Counts the events each printer's adapter sends and how long they wait in the printer's queue
 * (F31), from the farm's event timings. Kept in memory for the last 15 minutes only.
 */
export class PrinterEventStats {
  readonly #clock: Clock;
  readonly #since: number;
  #printers = new Map<string, PrinterCounts>();

  constructor(deps: { clock: Clock }) {
    this.#clock = deps.clock;
    this.#since = deps.clock.now().getTime();
  }

  record(timing: EventTiming): void {
    let counts = this.#printers.get(timing.printerId);
    if (counts === undefined) {
      counts = { slots: new Map(), waits: [], lastAt: null };
      this.#printers.set(timing.printerId, counts);
    }
    const arrived = timing.arrivedAt.getTime();
    const slot = Math.floor(arrived / SLOT_MS);
    counts.slots.set(slot, (counts.slots.get(slot) ?? 0) + 1);
    counts.lastAt = Math.max(counts.lastAt ?? arrived, arrived);
    counts.waits.push({
      at: arrived,
      waitMs: timing.startedAt.getTime() - arrived,
      tookMs: timing.endedAt.getTime() - timing.startedAt.getTime(),
    });
    if (counts.waits.length > MAX_WAITS) counts.waits.splice(0, counts.waits.length - MAX_WAITS);
    this.#prune(counts, arrived);
  }

  forget(printerId: string): void {
    this.#printers.delete(printerId);
  }

  view(printerId: string): PrinterEventView {
    const now = this.#clock.now().getTime();
    const counts = this.#printers.get(printerId);
    if (counts === undefined) {
      return {
        lastMinute: 0,
        perMinute: 0,
        lastAt: null,
        waitP95Ms: null,
        waitMaxMs: null,
        tookMaxMs: null,
      };
    }
    this.#prune(counts, now);
    const minuteFrom = Math.floor((now - MINUTE_MS) / SLOT_MS) + 1;
    let lastMinute = 0;
    let total = 0;
    for (const [slot, count] of counts.slots) {
      total += count;
      if (slot >= minuteFrom) lastMinute += count;
    }
    const watchedMs = Math.min(COUNT_WINDOW_MS, Math.max(MINUTE_MS, now - this.#since));
    const waits = counts.waits.filter((wait) => wait.at > now - WAIT_WINDOW_MS);
    const sorted = waits.map((wait) => wait.waitMs).sort((a, b) => a - b);
    const p95 = sorted.length === 0 ? null : (sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null);
    return {
      lastMinute,
      perMinute: total / (watchedMs / MINUTE_MS),
      lastAt: counts.lastAt === null || total === 0 ? null : new Date(counts.lastAt),
      waitP95Ms: p95,
      waitMaxMs: sorted.at(-1) ?? null,
      tookMaxMs: waits.length === 0 ? null : Math.max(...waits.map((wait) => wait.tookMs)),
    };
  }

  #prune(counts: PrinterCounts, now: number): void {
    const oldest = Math.floor((now - COUNT_WINDOW_MS) / SLOT_MS);
    for (const slot of counts.slots.keys()) if (slot <= oldest) counts.slots.delete(slot);
    const firstKept = counts.waits.findIndex((wait) => wait.at > now - WAIT_WINDOW_MS);
    if (firstKept === -1) counts.waits.length = 0;
    else if (firstKept > 0) counts.waits.splice(0, firstKept);
  }
}
