/** Whose view of the notifications went stale: one person's, or everyone's (`userId` null). */
export interface NotificationChange {
  userId: string | null;
}

/**
 * Tells listeners (the event stream) that notifications changed in a way a new notification does not
 * announce: someone read some, or they were deleted.
 */
export class NotificationChanges {
  readonly #listeners = new Set<(change: NotificationChange) => void>();

  onChange(listener: (change: NotificationChange) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  emit(change: NotificationChange): void {
    for (const listener of this.#listeners) listener(change);
  }
}
