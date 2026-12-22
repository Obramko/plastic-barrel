/**
 * A stop asked for while the server still starts, held until it has started. The farm marks its
 * record as running when it starts, so a server that a signal killed after that and before its
 * clean stop could run would leave every printer waiting for a check.
 */
export class StopRequest {
  readonly #stop: (why: string) => void;
  #started = false;
  #asked: string | null = null;

  constructor(stop: (why: string) => void) {
    this.#stop = stop;
  }

  /** Stops the server now, or as soon as it has started. */
  ask(why: string): void {
    if (this.#started) this.#stop(why);
    else this.#asked ??= why;
  }

  /** The server has started: a stop asked for before happens now. */
  started(): void {
    this.#started = true;
    if (this.#asked !== null) this.#stop(this.#asked);
  }
}
