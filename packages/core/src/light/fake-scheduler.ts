import type { FakeClock } from '../clock.ts';
import type { Scheduler } from './runner.ts';

/**
 * Timers on a `FakeClock`, for tests and simulations. `advance` fires them in time order and lets
 * pending promises settle between them, so code that awaits a driver between timers runs as it
 * would with real time.
 */
export class FakeScheduler implements Scheduler {
  #timers: Array<{ at: number; fn: () => void; id: number }> = [];
  #next = 0;
  readonly clock: FakeClock;
  /**
   * The delay of every timer set so far, in order. A test that moves the schedule waits until the
   * timer it means to fire is here: one set after `advance` counts from the moved time.
   */
  readonly delays: number[] = [];

  constructor(clock: FakeClock) {
    this.clock = clock;
  }

  after(ms: number, fn: () => void): () => void {
    this.delays.push(ms);
    const id = ++this.#next;
    this.#timers.push({ at: this.clock.now().getTime() + ms, fn, id });
    return () => {
      this.#timers = this.#timers.filter((timer) => timer.id !== id);
    };
  }

  /** How many timers are waiting. */
  get pending(): number {
    return this.#timers.length;
  }

  async advance(ms: number): Promise<void> {
    const until = this.clock.now().getTime() + ms;
    await settle();
    for (;;) {
      this.#timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const due = this.#timers[0];
      if (due === undefined || due.at > until) break;
      this.#timers.shift();
      this.clock.set(new Date(Math.max(due.at, this.clock.now().getTime())));
      due.fn();
      await settle();
    }
    this.clock.set(new Date(until));
    await settle();
  }
}

/** Lets pending promise callbacks run, a few rounds deep. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}
