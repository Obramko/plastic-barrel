import { randomUUID } from 'node:crypto';
import type { DecideInput, PassedQueue } from '@plastic-barrel/core';
import type { PlayerSnapshot } from './player-input.ts';

/** A printer a request asks about, with the queues it was handed (rethink spec 11.6d). */
export interface AskedPrinter {
  printerId: string;
  queueIds: string[];
  walked: PassedQueue[];
}

/** A decision request to an outside scheduler (spec 11.6d). */
export interface DecisionRequest {
  id: string;
  schedulerId: string;
  at: Date;
  printers: AskedPrinter[];
  /** The narrowed input the farm handed the scheduler, and the snapshot it came from. */
  input: DecideInput;
  snapshot: PlayerSnapshot;
}

/**
 * The open decision requests of outside schedulers (rethink spec 11.6d): one per scheduler. A run
 * opens one when printers reach the scheduler's queues; a run that finds the same printers at the
 * same queues on the same farm keeps it, so a slow scheduler is not asked anew every minute.
 */
export class OutsideRequests {
  readonly #open = new Map<string, { request: DecisionRequest; key: string }>();
  /** Since when each printer waits for a scheduler, kept across requests that replace each other. */
  readonly #since = new Map<string, Map<string, Date>>();
  readonly #listeners = new Set<(request: DecisionRequest) => void>();
  readonly #onError: (error: unknown) => void;

  constructor(onError: (error: unknown) => void = () => {}) {
    this.#onError = onError;
  }

  /** Hears every request opened; returns a function that stops it. */
  onOpen(listener: (request: DecisionRequest) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Opens a request for these printers, or keeps the open one when it asks the same; returns the
   * request in force. `key` names what the farm handed the scheduler.
   */
  open(
    schedulerId: string,
    printers: AskedPrinter[],
    input: DecideInput,
    snapshot: PlayerSnapshot,
    key: string,
    at: Date,
  ): DecisionRequest {
    const known = this.#open.get(schedulerId);
    if (known !== undefined && known.key === key) return known.request;
    const request: DecisionRequest = {
      id: randomUUID(),
      schedulerId,
      at,
      printers,
      input,
      snapshot,
    };
    this.#open.set(schedulerId, { request, key });
    const since = this.#since.get(schedulerId) ?? new Map<string, Date>();
    const now = new Map<string, Date>();
    for (const printer of printers) now.set(printer.printerId, since.get(printer.printerId) ?? at);
    this.#since.set(schedulerId, now);
    for (const listener of this.#listeners) {
      try {
        listener(request);
      } catch (error) {
        this.#onError(error);
      }
    }
    return request;
  }

  /** The request open for a scheduler; null when none. */
  current(schedulerId: string): DecisionRequest | null {
    return this.#open.get(schedulerId)?.request ?? null;
  }

  /** The printer as the open request of the scheduler asks about it; null when it does not. */
  asked(schedulerId: string, printerId: string): AskedPrinter | null {
    return this.current(schedulerId)?.printers.find((one) => one.printerId === printerId) ?? null;
  }

  /** The scheduler answered for a printer: it waits no more. */
  answered(schedulerId: string, printerId: string): void {
    const known = this.#open.get(schedulerId);
    if (known !== undefined) {
      const printers = known.request.printers.filter((one) => one.printerId !== printerId);
      if (printers.length === 0) this.#open.delete(schedulerId);
      else known.request = { ...known.request, printers };
    }
    this.#since.get(schedulerId)?.delete(printerId);
  }

  /** No printer waits for the scheduler any more: its request closes. */
  close(schedulerId: string): void {
    this.#open.delete(schedulerId);
    this.#since.delete(schedulerId);
  }

  /** Every request closes, as when auto starts go off. */
  closeAll(): void {
    this.#open.clear();
    this.#since.clear();
  }

  /** The schedulers with an open request. */
  schedulers(): string[] {
    return [...this.#open.keys()];
  }

  /** Since when printers wait for the scheduler, and which; null when none waits. */
  waiting(schedulerId: string): { since: Date; printerIds: string[] } | null {
    const since = this.#since.get(schedulerId);
    if (since === undefined || since.size === 0) return null;
    const first = Math.min(...[...since.values()].map((at) => at.getTime()));
    return { since: new Date(first), printerIds: [...since.keys()] };
  }
}
