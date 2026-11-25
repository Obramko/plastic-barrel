import { setImmediate as yieldToEvents } from 'node:timers/promises';

export interface ForecastRunnerOptions {
  /** How long a forecast computes before it lets other work run, in milliseconds. */
  sliceMs?: number;
  /** How many finished forecasts are kept for reuse. */
  keep?: number;
}

/**
 * Runs forecasts without holding up the server. A forecast is a generator that yields after each
 * step; the runner computes steps for a slice of time and then lets requests and printer events
 * run before it goes on. Forecasts are kept by a key that names everything they depend on: a run
 * with a key already computing waits for that computation, and one already finished is reused.
 */
export class ForecastRunner {
  readonly #sliceMs: number;
  readonly #keep: number;
  /** Computing and finished forecasts by key, the most recently used last. */
  readonly #runs = new Map<string, Promise<unknown>>();

  constructor(options: ForecastRunnerOptions = {}) {
    this.#sliceMs = options.sliceMs ?? 10;
    this.#keep = options.keep ?? 16;
  }

  run<T>(key: string, steps: () => Generator<void, T, void>): Promise<T> {
    const known = this.#runs.get(key);
    if (known !== undefined) {
      this.#runs.delete(key);
      this.#runs.set(key, known);
      return known as Promise<T>;
    }
    const running = this.#drive(steps());
    this.#runs.set(key, running);
    running.catch(() => {
      if (this.#runs.get(key) === running) this.#runs.delete(key);
    });
    for (const old of this.#runs.keys()) {
      if (this.#runs.size <= this.#keep) break;
      this.#runs.delete(old);
    }
    return running;
  }

  async #drive<T>(steps: Generator<void, T, void>): Promise<T> {
    // The first slice waits too, so the request that asked answers its caller's other work first.
    await yieldToEvents();
    for (;;) {
      const sliceEnds = performance.now() + this.#sliceMs;
      do {
        const step = steps.next();
        if (step.done === true) return step.value;
      } while (performance.now() < sliceEnds);
      await yieldToEvents();
    }
  }
}
