import {
  addDays,
  type Clock,
  localDate,
  type Scheduler,
  type SchedulerInput,
  type Settings,
  type ShiftEndGate,
  type ShiftEndView,
} from '@plastic-barrel/core';
import type { ShiftEndQuestion, ShiftEndQuestionRepository } from '@plastic-barrel/db';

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
  questions: Pick<ShiftEndQuestionRepository, 'from' | 'shown' | 'asked' | 'answered'>;
  clock: Clock;
  /** Each person's settings, for how early a chat may ask. */
  settings: { effective(userId: string): Promise<Settings> };
  /**
   * Says the person stays until `until`: a `stay_until` change, announced as any other, with the
   * channel the answer came from.
   */
  stayUntil: (userId: string, locationId: string, until: Date, via: 'web' | 'bot') => Promise<void>;
  /**
   * Says the person leaves now: a `leave_at` change, announced as any other. "Leaving the farm"
   * under "Are you at the farm?" in a chat (spec 9.2) answers with it.
   */
  leaveNow: (userId: string, locationId: string, via: 'web' | 'bot') => Promise<void>;
  /**
   * The timers that ask when a question falls due between two updates; without them the questions
   * act only on `update`.
   */
  timers?: Scheduler;
  /** An update the timer ran that failed. */
  onError?: (error: unknown) => void;
}

/** The open ends as `update` takes them, with the time zones of their locations. */
interface Plan {
  views: readonly ShiftEndView[];
  input: Pick<SchedulerInput, 'zones'>;
}

/** A question with its open end as of the last update; `view` is null once the end is not open. */
export interface ShiftEndEntry {
  row: ShiftEndQuestion;
  view: ShiftEndView | null;
}

const closedBy = (row: ShiftEndQuestion) => row.answer === 'time' || row.answer === 'stop_today';

/**
 * The questions until when a person on site stays (shift-end spec 4 to 8). It shows the question of
 * every open end with choices in the app and asks in the chat when a print ends between the
 * person's end and their latest end. Nobody waits for the answer: it only moves the end of the
 * person's presence (rethink spec 6.3). It is the gate of the open ends: it says whose question of
 * the day is closed.
 *
 * The farm hands it the open ends whenever they may have changed (`update`); in between, its own
 * timer asks at the moment a question falls due (rethink spec 13.1), with the open ends it last got.
 */
export class ShiftEndQuestions implements ShiftEndGate {
  readonly #deps: ShiftEndQuestionsDeps;
  readonly #rows = new Map<string, ShiftEndQuestion>();
  #views: readonly ShiftEndView[] = [];
  /**
   * "Are you at the farm?" for people who acted outside their presence (spec 9), by person and
   * location; each lasts until its latest end.
   */
  readonly #offShift = new Map<string, ShiftEndView>();
  /** The time zone of each location, from the last update; UTC before one. */
  #zones: Record<string, string> = {};
  /** Updates run one after another, in the order they came. */
  #queue: Promise<void> = Promise.resolve();
  /** The open ends of the last update, for the timer. */
  #plan: Plan | null = null;
  #cancelTimer: (() => void) | null = null;
  #closed = false;

  constructor(deps: ShiftEndQuestionsDeps) {
    this.#deps = deps;
  }

  /** Reads the questions of yesterday and later back, so the limits on asking outlive a restart. */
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

  /** Stops the timer for good; updates still act. */
  close(): void {
    this.#closed = true;
    this.#cancelTimer?.();
    this.#cancelTimer = null;
  }

  /**
   * Asks "Are you at the farm? Until when?" of a person who cleared a plate or confirmed a check
   * outside their presence (spec 9, notifications design 6), at once: unless the question of the
   * day is closed, it was asked three times, or a chat asked or heard "Don't know yet" less than
   * an hour ago. The question then shows in the app until its latest end.
   */
  offShift(view: ShiftEndView): Promise<void> {
    return this.#enqueue(async () => {
      const now = this.#deps.clock.now();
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
      if (closedBy(row)) return;
      this.#offShift.set(`${view.userId}|${view.locationId}`, view);
      if (row.asks >= MAX_ASKS || now.getTime() - this.#lastContact(row) < ASK_AGAIN_MS) return;
      await this.#deps.questions.asked(row.id, now);
      this.#rows.set(row.id, {
        ...row,
        askedAt: now,
        asks: row.asks + 1,
      });
    });
  }

  /**
   * The open ends of the last update with the questions of people off their presence; a person
   * with an open end of their own has that one. `running` leaves out those past their latest end,
   * which a chat still needs to edit the message it sent.
   */
  #allViews(now: Date, running: boolean): ShiftEndView[] {
    const views = [...this.#views];
    for (const [key, view] of this.#offShift) {
      // A question of another day is gone; one past its latest end only stops showing in the app.
      if (this.#dayOf(view.locationId, view.earliestEnd) !== this.#dayOf(view.locationId, now)) {
        this.#offShift.delete(key);
        continue;
      }
      if (running && view.latestEnd <= now) continue;
      const own = views.some(
        (other) => other.userId === view.userId && other.locationId === view.locationId,
      );
      if (!own) views.push(view);
    }
    return views;
  }

  /** Takes in the open ends of the farm now, and the input they were worked out from. */
  update(views: readonly ShiftEndView[], input: Pick<SchedulerInput, 'zones'>): Promise<void> {
    const plan = { views, input };
    this.#plan = plan;
    return this.#enqueue(() => this.#update(plan));
  }

  #enqueue(run: () => Promise<void>): Promise<void> {
    const next = this.#queue.then(run);
    this.#queue = next.catch(() => {});
    return next;
  }

  async #update(plan: Plan): Promise<void> {
    const { views, input } = plan;
    this.#views = views;
    this.#zones = input.zones;
    const now = this.#deps.clock.now();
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
      if (await this.#shouldAsk(row, view, now)) {
        await this.#deps.questions.asked(row.id, now);
        this.#rows.set(row.id, {
          ...row,
          askedAt: now,
          asks: row.asks + 1,
        });
      }
    }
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
      this.#enqueue(() => this.#update(plan)).catch((error: unknown) =>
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

  /**
   * When the chat may ask (spec 4.2 to 4.4): while a visit after the person's end clears a printer,
   * at most three times a day, an hour apart and no earlier than their lead before `E`.
   */
  async #shouldAsk(row: ShiftEndQuestion, view: ShiftEndView, now: Date): Promise<boolean> {
    if (closedBy(row) || row.asks >= MAX_ASKS || view.dependent.length === 0) return false;
    if (now.getTime() - this.#lastContact(row) < ASK_AGAIN_MS) return false;
    const leadMin = (await this.#deps.settings.effective(row.userId)).shiftEndAskLeadMin;
    return now.getTime() >= view.earliestEnd.getTime() - leadMin * MINUTE_MS;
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
    // A chat shows "Don't ask today" of a person off their presence as "Leaving the farm" (spec
    // 9.2), so from a chat it is a leave. The app keeps "Don't ask today" beside its own "Leaving
    // now", so there it only stops the question.
    const offShift = this.#allViews(now, false).some(
      (view) =>
        view.userId === userId && view.locationId === locationId && view.kind === 'off_shift',
    );
    await this.#deps.questions.answered(row.id, { answer: reply.kind, at: now, via, until });
    this.#rows.set(row.id, {
      ...row,
      answer: reply.kind,
      answeredAt: now,
      answeredVia: via,
      answeredUntil: until,
    });
    if (reply.kind === 'time') await this.#deps.stayUntil(userId, locationId, reply.until, via);
    if (reply.kind === 'stop_today' && offShift && via === 'bot') {
      await this.#deps.leaveNow(userId, locationId, via);
    }
    return true;
  }

  /** The person's open questions now, with their choices, for the app (spec 8.1). */
  open(userId: string): ShiftEndEntry[] {
    const now = this.#deps.clock.now();
    return this.#allViews(now, true).flatMap((view) => {
      if (view.userId !== userId || view.choices.length === 0) return [];
      const row = this.#today(userId, view.locationId, now);
      if (row === undefined || closedBy(row)) return [];
      return [{ row, view }];
    });
  }

  /** Today's questions a chat asked, in any state, for the channels (spec 8.2, 8.3). */
  asked(): ShiftEndEntry[] {
    const now = this.#deps.clock.now();
    const views = this.#allViews(now, false);
    return [...this.#rows.values()]
      .filter((row) => row.askedAt !== null && row.day === this.#dayOf(row.locationId, now))
      .map((row) => ({
        row,
        view:
          views.find((view) => view.userId === row.userId && view.locationId === row.locationId) ??
          null,
      }));
  }
}
