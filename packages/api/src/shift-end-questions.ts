import {
  addDays,
  type Clock,
  type Decision,
  localDate,
  type Scheduler,
  type SchedulerInput,
  type SchedulerMode,
  type Settings,
  type ShiftEndGate,
  type ShiftEndView,
} from '@plastic-barrel/core';
import type {
  ShiftEndOutcome,
  ShiftEndQuestion,
  ShiftEndQuestionRepository,
} from '@plastic-barrel/db';

const MINUTE_MS = 60_000;
/** A chat asks again no sooner than this after it last asked or heard "Don't know yet" (spec 4.3). */
const ASK_AGAIN_MS = 60 * MINUTE_MS;
/** A chat asks one person at one location at most this often a day (spec 4.3). */
const MAX_ASKS = 3;

/** An answer to the question until when (shift-end spec 7). */
export type ShiftEndReply =
  | { kind: 'time'; until: Date }
  | { kind: 'unknown' }
  | { kind: 'stop_today' };

export interface ShiftEndQuestionsDeps {
  questions: Pick<ShiftEndQuestionRepository, 'from' | 'shown' | 'asked' | 'answered' | 'outcome'>;
  clock: Clock;
  /** The farm's settings for the wait, and each person's for how early a chat may ask. */
  settings: {
    farm(): Promise<Partial<Settings>>;
    effective(userId: string): Promise<Settings>;
  };
  /**
   * Says the person stays until `until`: a `stay_until` change, announced as any other, with the
   * channel the answer came from.
   */
  stayUntil: (userId: string, locationId: string, until: Date, via: 'web' | 'bot') => Promise<void>;
  /** Asks the scheduler to decide again, as when a wait starts or ends. */
  poke: () => void;
  /**
   * The timers that ask when a question falls due between two decision runs; without them the
   * questions act only on `update`.
   */
  timers?: Scheduler;
  /** An update the timer ran that failed. */
  onError?: (error: unknown) => void;
}

/** What one decision run made of the open ends, as `update` takes it. */
interface Plan {
  views: readonly ShiftEndView[];
  decisions: ReadonlyMap<string, Decision>;
  input: SchedulerInput | null;
  mode: SchedulerMode;
}

/** A question with what the last decision run made of it; `view` is null once the end is not open. */
export interface ShiftEndEntry {
  row: ShiftEndQuestion;
  view: ShiftEndView | null;
}

const closedBy = (row: ShiftEndQuestion) => row.answer === 'time' || row.answer === 'stop_today';

/**
 * The questions until when a person on site stays (shift-end spec 4 to 8). It shows the question of
 * every open end in the app, asks in the chat when the answer changes a decision, starts and ends
 * the wait, and records what was planned when a wait ran out with no answer. It is the scheduler's
 * gate: it says whose question is closed and until when the farm waits.
 *
 * The scheduler hands it the open ends after each decision run (`update`); in between, its own
 * timer asks at the moment a question falls due (rethink spec 13.1), with the open ends of the last
 * run. A run of the timer only shows and asks: a wait that ran out is recorded by the next decision
 * run, which the scheduler makes when the wait ends, so the record says what it planned after it.
 */
export class ShiftEndQuestions implements ShiftEndGate {
  readonly #deps: ShiftEndQuestionsDeps;
  readonly #rows = new Map<string, ShiftEndQuestion>();
  #views: readonly ShiftEndView[] = [];
  /** The time zone of each location, from the last decision run; UTC before one. */
  #zones: Record<string, string> = {};
  /** Updates run one after another, in the order the decision runs ended. */
  #queue: Promise<void> = Promise.resolve();
  /** The open ends of the last decision run, for the timer. */
  #plan: Plan | null = null;
  #cancelTimer: (() => void) | null = null;
  #closed = false;

  constructor(deps: ShiftEndQuestionsDeps) {
    this.#deps = deps;
  }

  /** Reads the questions of yesterday and later back, so waits and limits outlive a restart. */
  async start(): Promise<void> {
    const yesterday = addDays(localDate(this.#deps.clock.now(), 'UTC'), -1);
    for (const row of await this.#deps.questions.from(yesterday)) this.#rows.set(row.id, row);
  }

  #dayOf(locationId: string, now: Date): string {
    return localDate(now, this.#zones[locationId] ?? 'UTC');
  }

  /** Today's question of a person at a location, if it was shown. */
  #today(userId: string, locationId: string, now: Date): ShiftEndQuestion | undefined {
    const day = this.#dayOf(locationId, now);
    for (const row of this.#rows.values()) {
      if (row.userId === userId && row.locationId === locationId && row.day === day) return row;
    }
    return undefined;
  }

  closed(userId: string, locationId: string, now: Date): boolean {
    const row = this.#today(userId, locationId, now);
    return row !== undefined && closedBy(row);
  }

  waitsFor(userId: string, locationId: string, now: Date): Date | null {
    return this.#today(userId, locationId, now)?.waitsUntil ?? null;
  }

  /** Stops the timer for good; updates still act. */
  close(): void {
    this.#closed = true;
    this.#cancelTimer?.();
    this.#cancelTimer = null;
  }

  /** Takes in a decision run: its open ends, decisions, input and mode. */
  update(
    views: readonly ShiftEndView[],
    decisions: ReadonlyMap<string, Decision>,
    input: SchedulerInput | null,
    mode: SchedulerMode,
  ): Promise<void> {
    const plan = { views, decisions, input, mode };
    this.#plan = plan;
    return this.#enqueue(() => this.#update(plan, false));
  }

  #enqueue(run: () => Promise<void>): Promise<void> {
    const next = this.#queue.then(run);
    this.#queue = next.catch(() => {});
    return next;
  }

  async #update(plan: Plan, byTimer: boolean): Promise<void> {
    const { views, decisions, input, mode } = plan;
    this.#views = views;
    if (input !== null) this.#zones = input.zones;
    const now = this.#deps.clock.now();
    const farm = await this.#deps.settings.farm();
    const waitMin = farm.shiftEndWaitMin ?? 15;
    let poke = false;
    for (const view of views) {
      if (view.choices.length === 0) continue;
      const key = {
        userId: view.userId,
        locationId: view.locationId,
        day: this.#dayOf(view.locationId, now),
      };
      let row = this.#today(view.userId, view.locationId, now);
      if (row === undefined) {
        row = await this.#deps.questions.shown(key, now);
        this.#rows.set(row.id, row);
      }
      if (this.#waitRanOut(row, now)) {
        // The decision run after the wait records what the scheduler planned without the answer.
        if (byTimer) continue;
        const outcome = this.#outcomeOf(view, decisions, input, mode, now);
        await this.#deps.questions.outcome(row.id, outcome);
        row = { ...row, outcome };
        this.#rows.set(row.id, row);
      }
      if (await this.#shouldAsk(row, view, now)) {
        const waitsUntil = waitMin > 0 ? new Date(now.getTime() + waitMin * MINUTE_MS) : null;
        await this.#deps.questions.asked(row.id, now, waitsUntil);
        this.#rows.set(row.id, {
          ...row,
          askedAt: now,
          asks: row.asks + 1,
          waitsUntil,
          outcome: null,
        });
        if (waitsUntil !== null) poke = true;
      }
    }
    if (poke) this.#deps.poke();
    await this.#arm(now);
  }

  /** Sets the timer for the next moment a chat may ask one of the open questions (spec 4.1 to 4.4). */
  async #arm(now: Date): Promise<void> {
    this.#cancelTimer?.();
    this.#cancelTimer = null;
    const { timers } = this.#deps;
    if (timers === undefined || this.#closed) return;
    let next = Number.POSITIVE_INFINITY;
    for (const view of this.#views) {
      const due = await this.#askAt(view, now);
      if (due !== null && due > now.getTime()) next = Math.min(next, due);
    }
    if (!Number.isFinite(next)) return;
    this.#cancelTimer = timers.after(next - now.getTime(), () => {
      this.#cancelTimer = null;
      const plan = this.#plan;
      if (plan === null) return;
      this.#enqueue(() => this.#update(plan, true)).catch((error: unknown) =>
        this.#deps.onError?.(error),
      );
    });
  }

  /** The epoch milliseconds from which a chat may ask the view's person; null when it may not. */
  async #askAt(view: ShiftEndView, now: Date): Promise<number | null> {
    if (view.choices.length === 0 || view.dependent.length === 0) return null;
    const row = this.#today(view.userId, view.locationId, now);
    if (row === undefined || closedBy(row) || row.asks >= MAX_ASKS) return null;
    const leadMin = (await this.#deps.settings.effective(row.userId)).shiftEndAskLeadMin;
    return Math.max(
      this.#lastContact(row) + ASK_AGAIN_MS,
      view.earliestEnd.getTime() - leadMin * MINUTE_MS,
    );
  }

  /** When a chat last asked the person, or last heard "Don't know yet" (spec 4.3). */
  #lastContact(row: ShiftEndQuestion): number {
    return Math.max(
      row.askedAt?.getTime() ?? Number.NEGATIVE_INFINITY,
      row.answer === 'unknown'
        ? (row.answeredAt?.getTime() ?? Number.NEGATIVE_INFINITY)
        : -Infinity,
    );
  }

  /** A chat asked, the wait is over and nobody answered since (spec 5.4). */
  #waitRanOut(row: ShiftEndQuestion, now: Date): boolean {
    const { askedAt, waitsUntil, answeredAt } = row;
    if (askedAt === null || waitsUntil === null || waitsUntil > now || row.outcome !== null) {
      return false;
    }
    return answeredAt === null || answeredAt < askedAt;
  }

  /** When the chat may ask (spec 4.1 to 4.4). */
  async #shouldAsk(row: ShiftEndQuestion, view: ShiftEndView, now: Date): Promise<boolean> {
    if (closedBy(row) || row.asks >= MAX_ASKS || view.dependent.length === 0) return false;
    if (now.getTime() - this.#lastContact(row) < ASK_AGAIN_MS) return false;
    const leadMin = (await this.#deps.settings.effective(row.userId)).shiftEndAskLeadMin;
    return now.getTime() >= view.earliestEnd.getTime() - leadMin * MINUTE_MS;
  }

  #outcomeOf(
    view: ShiftEndView,
    decisions: ReadonlyMap<string, Decision>,
    input: SchedulerInput | null,
    mode: SchedulerMode,
    now: Date,
  ): ShiftEndOutcome {
    const printerName = (id: string) => input?.printers.find((p) => p.id === id)?.name ?? id;
    const plateName = (id: string) => input?.plates.find((p) => p.id === id)?.name ?? id;
    return {
      at: now,
      plannedFor: view.earliestEnd,
      started: mode === 'on',
      printers: view.dependent.map((printerId) => {
        const decision = decisions.get(printerId);
        const start = decision?.kind === 'start' ? decision.chosen : null;
        return {
          printerId,
          printerName: printerName(printerId),
          plateName: start === null ? null : plateName(start.plateId),
          endsAt: start === null ? null : start.endsAt,
        };
      }),
    };
  }

  /**
   * Takes an answer from the person (spec 7). False when they have no question at the location
   * today.
   */
  async answer(
    userId: string,
    locationId: string,
    reply: ShiftEndReply,
    via: 'web' | 'bot',
  ): Promise<boolean> {
    const now = this.#deps.clock.now();
    const row = this.#today(userId, locationId, now);
    if (row === undefined) return false;
    const until = reply.kind === 'time' ? reply.until : null;
    await this.#deps.questions.answered(row.id, { answer: reply.kind, at: now, via, until });
    this.#rows.set(row.id, {
      ...row,
      answer: reply.kind,
      answeredAt: now,
      answeredVia: via,
      answeredUntil: until,
      waitsUntil: null,
    });
    if (reply.kind === 'time') await this.#deps.stayUntil(userId, locationId, reply.until, via);
    this.#deps.poke();
    return true;
  }

  /** The person's open questions now, with their choices, for the app (spec 8.1). */
  open(userId: string): ShiftEndEntry[] {
    const now = this.#deps.clock.now();
    return this.#views.flatMap((view) => {
      if (view.userId !== userId || view.choices.length === 0) return [];
      const row = this.#today(userId, view.locationId, now);
      if (row === undefined || closedBy(row)) return [];
      return [{ row, view }];
    });
  }

  /** Today's questions a chat asked, in any state, for the channels (spec 8.2, 8.3). */
  asked(): ShiftEndEntry[] {
    const now = this.#deps.clock.now();
    return [...this.#rows.values()]
      .filter((row) => row.askedAt !== null && row.day === this.#dayOf(row.locationId, now))
      .map((row) => ({
        row,
        view:
          this.#views.find(
            (view) => view.userId === row.userId && view.locationId === row.locationId,
          ) ?? null,
      }));
  }
}
