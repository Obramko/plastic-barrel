import type { Clock } from '../clock.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface QuestionLimitSettings {
  perPersonHour: number;
  perFarmDay: number;
}

export type LimitAnswer = { ok: true } | { ok: false; retryAt: Date };

/**
 * How many questions a person may ask in an hour and the farm in 24 hours, in windows that roll. Kept
 * in memory: a restart forgets them (ask-the-farm spec, "Limits").
 */
export class QuestionLimits {
  readonly #clock: Clock;
  /** When each counted question of the last 24 hours was asked and by whom, oldest first. */
  #asked: { at: number; userId: string }[] = [];

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** Whether the person may ask now, or when they may; counts nothing. */
  room(userId: string, { perPersonHour, perFarmDay }: QuestionLimitSettings): LimitAnswer {
    const now = this.#clock.now().getTime();
    this.#asked = this.#asked.filter(({ at }) => at > now - DAY_MS);
    const own = this.#asked.filter((entry) => entry.userId === userId && entry.at > now - HOUR_MS);
    // A full window has room again when the oldest question that fills it leaves.
    const ownFull = own[own.length - perPersonHour];
    const farmFull = this.#asked[this.#asked.length - perFarmDay];
    if (ownFull !== undefined || farmFull !== undefined) {
      const free = Math.max(
        ownFull === undefined ? 0 : ownFull.at + HOUR_MS,
        farmFull === undefined ? 0 : farmFull.at + DAY_MS,
      );
      return { ok: false, retryAt: new Date(free) };
    }
    return { ok: true };
  }

  /** Counts a question, or says when the person may ask the next one; a refused one does not count. */
  take(userId: string, settings: QuestionLimitSettings): LimitAnswer {
    const room = this.room(userId, settings);
    if (room.ok) this.#asked.push({ at: this.#clock.now().getTime(), userId });
    return room;
  }
}
