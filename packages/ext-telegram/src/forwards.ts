import type { Clock } from '@plastic-barrel/core';

/** How long a forwarded text and the words about it belong together. */
export const TOGETHER_MS = 10 * 60_000;
/** The longest forwarded text the farm takes. */
export const FORWARDED_MAX = 4_000;

interface Run {
  texts: string[];
  /** When the last of them came. */
  at: number;
  ended: boolean;
  forget: ReturnType<typeof setTimeout>;
}

/**
 * What people forwarded lately, by private chat, for the words they write beside it (bot commands
 * spec): data for a command, never a command. Several messages in a row are one text. It stays in
 * memory only, and no longer than it can belong to something.
 */
export class Forwards {
  readonly #clock: Clock;
  readonly #runs = new Map<string, Run>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  add(address: string, text: string): void {
    const earlier = this.#fresh(address);
    this.drop(address);
    const forget = setTimeout(() => this.#runs.delete(address), TOGETHER_MS);
    forget.unref();
    this.#runs.set(address, {
      texts: [...(earlier === null || earlier.ended ? [] : earlier.texts), text],
      at: this.#clock.now().getTime(),
      ended: false,
      forget,
    });
  }

  /** The text that goes with what a person of the chat says now; null when there is none. */
  beside(address: string): string | null {
    const run = this.#fresh(address);
    return run === null ? null : run.texts.join('\n\n').slice(0, FORWARDED_MAX);
  }

  /** The person wrote words of their own: what they forward next is another text. */
  end(address: string): void {
    const run = this.#runs.get(address);
    if (run !== undefined) run.ended = true;
  }

  drop(address: string): void {
    clearTimeout(this.#runs.get(address)?.forget);
    this.#runs.delete(address);
  }

  #fresh(address: string): Run | null {
    const run = this.#runs.get(address);
    if (run === undefined || this.#clock.now().getTime() - run.at > TOGETHER_MS) return null;
    return run;
  }
}
