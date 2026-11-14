import type { Clock } from '@plastic-barrel/core';

const DAY_MS = 86_400_000;

/** How often the job looks whether a day has passed, by default. */
const DEFAULT_CHECK_MS = 3_600_000;

export interface DeliveryLogDeps {
  clock: Clock;
  /** The farm's `deliveryLogDays` as it is now. */
  days: () => Promise<number>;
  /** Removes the sent messages and the presses before the time. */
  prune: (before: Date) => Promise<{ messages: number; presses: number }>;
  onError: (error: unknown) => void;
  /** How often it checks whether a day has passed since the last prune; an hour by default. */
  checkMs?: number;
}

/**
 * Keeps the record of sent messages and presses to the farm's `deliveryLogDays` (notifications
 * design section 10): it prunes once at start and then once a day by its clock. Notifications are
 * never pruned. A prune that fails is tried again at the next check.
 */
export class DeliveryLog {
  readonly #deps: DeliveryLogDeps;
  #timer: ReturnType<typeof setInterval> | null = null;
  #lastAt: Date | null = null;
  #running: Promise<void> | null = null;

  constructor(deps: DeliveryLogDeps) {
    this.#deps = deps;
  }

  async start(): Promise<void> {
    await this.tick();
    this.#timer = setInterval(() => void this.tick(), this.#deps.checkMs ?? DEFAULT_CHECK_MS);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  /** Prunes when no prune went through in the last day. */
  async tick(): Promise<void> {
    if (this.#running !== null) return this.#running;
    const now = this.#deps.clock.now();
    if (this.#lastAt !== null && now.getTime() - this.#lastAt.getTime() < DAY_MS) return;
    this.#running = (async () => {
      try {
        const days = await this.#deps.days();
        await this.#deps.prune(new Date(now.getTime() - days * DAY_MS));
        this.#lastAt = now;
      } catch (error) {
        this.#deps.onError(error);
      } finally {
        this.#running = null;
      }
    })();
    return this.#running;
  }
}
