import type { Clock } from '@plastic-barrel/core';

const MINUTE_MS = 60_000;

interface Calls {
  /** When the calls of the last minute began. */
  begun: number[];
  running: number;
  waiting: (() => void)[];
}

/** How often and how many at once each connection may call the farm (MCP design, "Limits"). */
export class CallPace {
  readonly #clock: Clock;
  readonly #limits: { perMinute: number; atOnce: number };
  readonly #calls = new Map<string, Calls>();

  constructor(clock: Clock, limits = { perMinute: 60, atOnce: 2 }) {
    this.#clock = clock;
    this.#limits = limits;
  }

  /** Runs `work` when its turn comes; null when the connection used its calls of this minute up. */
  async run<T>(
    connectionId: string,
    signal: AbortSignal,
    work: () => Promise<T>,
  ): Promise<T | null> {
    const now = this.#clock.now().getTime();
    this.#forgetIdle(now);
    const calls = this.#calls.get(connectionId) ?? { begun: [], running: 0, waiting: [] };
    this.#calls.set(connectionId, calls);
    calls.begun = calls.begun.filter((at) => now - at < MINUTE_MS);
    if (calls.begun.length >= this.#limits.perMinute) return null;
    calls.begun.push(now);
    if (calls.running >= this.#limits.atOnce) await this.#turn(calls, signal);
    else calls.running += 1;
    try {
      return await work();
    } finally {
      // The place goes to the next in line, or is free.
      const next = calls.waiting.shift();
      if (next === undefined) calls.running -= 1;
      else next();
    }
  }

  #turn(calls: Calls, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const go = () => {
        signal.removeEventListener('abort', leave);
        resolve();
      };
      const leave = () => {
        calls.waiting = calls.waiting.filter((one) => one !== go);
        reject(signal.reason);
      };
      calls.waiting.push(go);
      signal.addEventListener('abort', leave, { once: true });
    });
  }

  #forgetIdle(now: number): void {
    for (const [id, { begun, running }] of this.#calls) {
      if (running === 0 && now - (begun.at(-1) ?? 0) >= MINUTE_MS) this.#calls.delete(id);
    }
  }
}
