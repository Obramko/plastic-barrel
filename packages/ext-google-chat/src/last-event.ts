import type { Clock } from '@plastic-barrel/core';

export interface LastEventReporterOptions {
  clock: Clock;
  /** Tells the core when Google last called (the bot report's `lastEventAt`, Google spec 6.5). */
  report: (at: Date) => Promise<void>;
  /** The least time between two reports; a minute by default. */
  intervalMs?: number;
  onError: (error: unknown) => void;
}

/**
 * Reports when Google Chat last sent the extension a verified request, so the settings page can
 * say the bot is reachable. The first request is reported at once; later ones at most once per
 * `intervalMs`, the latest time winning.
 */
export class LastEventReporter {
  readonly #options: LastEventReporterOptions;
  readonly #intervalMs: number;
  #lastReportAt = Number.NEGATIVE_INFINITY;
  #waiting: Date | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #reporting: Promise<void> = Promise.resolve();

  constructor(options: LastEventReporterOptions) {
    this.#options = options;
    this.#intervalMs = options.intervalMs ?? 60_000;
  }

  /** A verified request arrived now. */
  seen(): void {
    this.#waiting = this.#options.clock.now();
    if (this.#timer !== null) return;
    const dueIn = this.#lastReportAt + this.#intervalMs - this.#waiting.getTime();
    this.#timer = setTimeout(() => this.#flush(), Math.max(0, dueIn));
  }

  /** Reports what waits and stops. */
  async stop(): Promise<void> {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#flush();
    await this.#reporting;
  }

  #flush(): void {
    this.#timer = null;
    const at = this.#waiting;
    if (at === null) return;
    this.#waiting = null;
    this.#lastReportAt = this.#options.clock.now().getTime();
    this.#reporting = this.#reporting
      .then(() => this.#options.report(at))
      .catch((error: unknown) => this.#options.onError(error));
  }
}
