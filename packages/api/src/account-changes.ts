/**
 * Tells listeners (the event stream) that users, roles or tokens changed, so whoever holds open
 * connections checks their credentials again instead of waiting for the next periodic check.
 */
export class AccountChanges {
  readonly #listeners = new Set<() => void>();

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  emit(): void {
    for (const listener of this.#listeners) listener();
  }
}
