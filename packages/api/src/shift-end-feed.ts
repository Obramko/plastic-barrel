import {
  type EndForecastOptions,
  type FarmAction,
  type FarmHooks,
  offShiftView,
  type Scheduler,
  type SchedulerInput,
  shiftEndViews,
} from '@plastic-barrel/core';
import type { ShiftEndQuestions } from './shift-end-questions.ts';

const TAP = 'shift-end-feed';
/** How often the open ends are worked out again with nothing else changing. */
export const SHIFT_END_FEED_PERIOD_MS = 5 * 60_000;

export interface ShiftEndFeedDeps {
  hooks: Pick<
    FarmHooks,
    'presenceChanged' | 'runChanged' | 'plateCleared' | 'blockChanged' | 'actionRecorded'
  >;
  /** The farm as the visit forecast reads it: presence, people, printers and time zones. */
  input: () => Promise<SchedulerInput>;
  /** The print blocks in force and how they call, as the visit forecast takes them. */
  visitOptions: () => Promise<EndForecastOptions>;
  questions: Pick<ShiftEndQuestions, 'closed' | 'update' | 'offShift'>;
  timers: Scheduler;
  /** A refresh that failed; the next change or tick tries again. */
  onError: (error: unknown) => void;
}

/**
 * Works out the open ends of the shifts and their choices from presence and the visit forecast, and
 * hands them to the questions until when (shift-end spec 3, 6; rethink stage 2): on a change of
 * presence, a run, a plate clear or a print block, and every five minutes. Refreshes
 * never overlap: changes that come during one make one more after it.
 */
export class ShiftEndFeed {
  readonly #deps: ShiftEndFeedDeps;
  #running: Promise<void> | null = null;
  #again = false;
  #stopped = false;
  #cancelTimer: (() => void) | null = null;

  constructor(deps: ShiftEndFeedDeps) {
    this.#deps = deps;
    const changed = async () => {
      this.#request();
    };
    deps.hooks.presenceChanged.tapPromise(TAP, changed);
    deps.hooks.runChanged.tapPromise(TAP, changed);
    deps.hooks.plateCleared.tapPromise(TAP, changed);
    deps.hooks.blockChanged.tapPromise(TAP, changed);
    deps.hooks.actionRecorded.tapPromise(TAP, async (action) => {
      if (this.#stopped) return;
      try {
        await this.#acted(action);
      } catch (error) {
        this.#deps.onError(error);
      }
    });
  }

  /**
   * A plate cleared or a check confirmed by a person outside their presence asks them "Are you at
   * the farm? Until when?" (shift-end spec 9, notifications design 6). A clear from the printer's
   * screen names nobody, so nobody is asked.
   */
  async #acted(action: FarmAction): Promise<void> {
    const { userId, locationId } = action;
    if (userId === null || action.kind === 'spool_replaced') return;
    const { input: read, visitOptions, questions } = this.#deps;
    const [input, options] = await Promise.all([read(), visitOptions()]);
    if (questions.closed(userId, locationId, input.now)) return;
    const view = offShiftView(input, { userId, locationId }, options);
    if (view !== null) await questions.offShift(view);
  }

  /**
   * Works the open ends out every five minutes from now, and on every change. Nothing is read at
   * the start: the questions read today's rows back themselves, the first tick or change comes
   * within five minutes, and a read while the server starts would only fill the presence cache
   * before anything had a chance to change it.
   */
  start(): void {
    this.#arm();
  }

  /** Resolves once no refresh runs or waits to run. */
  async idle(): Promise<void> {
    while (this.#running !== null) await this.#running;
  }

  /** Stops the timer and ignores later changes; resolves once a refresh under way is over. */
  async stop(): Promise<void> {
    this.#stopped = true;
    this.#cancelTimer?.();
    this.#cancelTimer = null;
    this.#again = false;
    await this.idle();
  }

  #arm(): void {
    if (this.#stopped) return;
    this.#cancelTimer = this.#deps.timers.after(SHIFT_END_FEED_PERIOD_MS, () => {
      this.#cancelTimer = null;
      this.#request();
      this.#arm();
    });
  }

  #request(): void {
    if (this.#stopped) return;
    if (this.#running !== null) {
      this.#again = true;
      return;
    }
    this.#running = this.#loop().finally(() => {
      this.#running = null;
    });
  }

  async #loop(): Promise<void> {
    do {
      this.#again = false;
      try {
        await this.#refresh();
      } catch (error) {
        this.#deps.onError(error);
      }
    } while (this.#again && !this.#stopped);
  }

  async #refresh(): Promise<void> {
    const { input: read, visitOptions, questions } = this.#deps;
    const [input, options] = await Promise.all([read(), visitOptions()]);
    await questions.update(shiftEndViews(input, questions, options), input);
  }
}
