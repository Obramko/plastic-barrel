import type { Clock } from '../clock.ts';
import type { Exchange } from './sort.ts';

/** How long after its latest question a conversation is remembered. */
export const CONVERSATION_MS = 10 * 60_000;
/** Questions with their answers that are remembered. */
export const CONVERSATION_LENGTH = 3;

/** The latest questions of every conversation. Kept in memory only and never written down. */
export class Conversations {
  readonly #clock: Clock;
  readonly #open = new Map<string, { at: number; exchanges: Exchange[] }>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** What was asked and answered before in this conversation, oldest first. */
  earlier(key: string): readonly Exchange[] {
    this.#forget();
    return this.#open.get(key)?.exchanges ?? [];
  }

  add(key: string, exchange: Exchange): void {
    const exchanges = [...this.earlier(key), exchange].slice(-CONVERSATION_LENGTH);
    this.#open.set(key, { at: this.#clock.now().getTime(), exchanges });
  }

  /** How many conversations are remembered. */
  get size(): number {
    this.#forget();
    return this.#open.size;
  }

  #forget(): void {
    const oldest = this.#clock.now().getTime() - CONVERSATION_MS;
    for (const [key, { at }] of this.#open) if (at <= oldest) this.#open.delete(key);
  }
}
