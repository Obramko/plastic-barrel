/**
 * Runs tasks that share a key one after the other and tasks with different keys side by side. It
 * lives in one process only; the server runs as a single instance.
 */
export class KeyedLock {
  /** The tail of each key's queue; a key is removed once nothing waits behind its last task. */
  readonly #tails = new Map<string, Promise<void>>();

  /** How many keys are held or waited for right now. */
  get size(): number {
    return this.#tails.size;
  }

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(key) ?? Promise.resolve();
    const result = previous.then(task);
    // A failing task must not poison the queue behind it.
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.#tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    }
  }
}
