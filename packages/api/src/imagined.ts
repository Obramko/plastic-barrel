import { randomUUID } from 'node:crypto';
import type { OutsideAnswer, Situation } from '@plastic-barrel/core';
import type { PlayerSnapshot } from './player-input.ts';

/** How many answers are kept for situations that come again. */
const KEEP = 5_000;

/** A batch of imagined situations asked of one outside scheduler (rethink spec 11.6i). */
export interface ImaginedBatch {
  id: string;
  schedulerId: string;
  situations: Situation[];
  /** The snapshot the forecast played, for the facts of the situations' inputs. */
  snapshot: PlayerSnapshot;
}

interface Open {
  batch: ImaginedBatch;
  answered: Map<string, OutsideAnswer>;
  done(): void;
}

/**
 * Imagined situations asked of outside schedulers (rethink spec 11.6i): what each would pick at a
 * moment of the forecast, or for a printer as if it were ready. A batch waits for its answers up to
 * a time; the answers are kept by situation key, so the same situation is not asked again.
 */
export class Imagined {
  readonly #timers: { after(ms: number, fn: () => void): () => void };
  readonly #known = new Map<string, OutsideAnswer>();
  readonly #open = new Map<string, Open>();
  readonly #listeners = new Set<(batch: ImaginedBatch) => void>();
  readonly #onError: (error: unknown) => void;

  constructor(deps: {
    timers: { after(ms: number, fn: () => void): () => void };
    onError?: (error: unknown) => void;
  }) {
    this.#timers = deps.timers;
    this.#onError = deps.onError ?? (() => {});
  }

  /** Hears every batch asked; returns a function that stops it. */
  onBatch(listener: (batch: ImaginedBatch) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * The answers to these situations: the known ones at once, the others asked as one batch and
   * waited for up to `timeoutMs`. A situation still unanswered then is left out.
   */
  async ask(
    schedulerId: string,
    situations: Situation[],
    snapshot: PlayerSnapshot,
    timeoutMs: number,
  ): Promise<Map<string, OutsideAnswer>> {
    const unknown = situations.filter((one) => !this.#known.has(one.key));
    if (unknown.length > 0) {
      const batch: ImaginedBatch = { id: randomUUID(), schedulerId, situations: unknown, snapshot };
      await new Promise<void>((resolve) => {
        let stop = () => {};
        const done = () => {
          stop();
          this.#open.delete(batch.id);
          resolve();
        };
        this.#open.set(batch.id, { batch, answered: new Map(), done });
        stop = this.#timers.after(timeoutMs, done);
        for (const listener of this.#listeners) {
          try {
            listener(batch);
          } catch (error) {
            this.#onError(error);
          }
        }
      });
    }
    const answers = new Map<string, OutsideAnswer>();
    for (const one of situations) {
      const known = this.#known.get(one.key);
      if (known !== undefined) answers.set(one.key, known);
    }
    return answers;
  }

  /** A batch still waiting for the scheduler; null when none, or another scheduler's. */
  batch(batchId: string, schedulerId: string): ImaginedBatch | null {
    const open = this.#open.get(batchId);
    return open === undefined || open.batch.schedulerId !== schedulerId ? null : open.batch;
  }

  /**
   * The scheduler answers situations of a batch; returns how many it took. The batch ends when
   * every situation is answered. Answers to a batch that ended count for nothing.
   */
  answer(
    batchId: string,
    schedulerId: string,
    answers: Array<{ key: string } & OutsideAnswer>,
  ): number {
    const open = this.#open.get(batchId);
    if (open === undefined || open.batch.schedulerId !== schedulerId) return 0;
    const keys = new Set(open.batch.situations.map((one) => one.key));
    let taken = 0;
    for (const { key, ...answer } of answers) {
      if (!keys.has(key)) continue;
      open.answered.set(key, answer as OutsideAnswer);
      this.#remember(key, answer as OutsideAnswer);
      taken += 1;
    }
    if (open.answered.size >= keys.size) open.done();
    return taken;
  }

  #remember(key: string, answer: OutsideAnswer): void {
    this.#known.delete(key);
    this.#known.set(key, answer);
    for (const old of this.#known.keys()) {
      if (this.#known.size <= KEEP) break;
      this.#known.delete(old);
    }
  }
}
