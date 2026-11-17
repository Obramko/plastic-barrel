import type { ActionVia } from './farm-action.ts';

/**
 * A person's answer "I'm going" to a visit reminder (spec 4.8.6a): who is on the way to a location,
 * since when, and until when they have to record a visit there before everyone is reminded again.
 * Each location has at most one at a time (H4).
 */
export interface OnMyWay {
  id: string;
  /** The location they are on the way to. */
  locationId: string;
  /** Who is on the way; null once that account is deleted. */
  userId: string | null;
  /** Their username at the time, kept after the account is gone. */
  username: string;
  since: Date;
  /** When the answer runs out if nobody has recorded a visit by then. */
  until: Date;
  /** Where the answer came from; null for answers from before it was kept. */
  via: ActionVia | null;
  /**
   * Who said it when that was someone else, answering for the person on the way; null or left out
   * when they said it themselves. `userId` is null once that account is deleted.
   */
  setBy?: { userId: string | null; username: string } | null;
  /**
   * `going` for "I'm going"; `postponed` for "I'll go on the next one" (notifications design 5.3,
   * plan R10). Left out on an answer from before it was kept, which was `going`.
   */
  kind?: OnMyWayKind;
  /** For a postponed answer, when the person is called again: the next visit's time. */
  callAt?: Date | null;
}

export type OnMyWayKind = 'going' | 'postponed';

/**
 * Why someone stopped being on the way: a visit was recorded (`visit`), they took it back
 * (`cancelled`), the time ran out (`timed_out`), or someone else answered (`replaced`).
 */
export type OnMyWayEnd = 'visit' | 'cancelled' | 'timed_out' | 'replaced';

/** The ends that leave the visit to nobody, so everyone may be reminded again. */
export const MISSED_ENDS: readonly OnMyWayEnd[] = ['cancelled', 'timed_out'];

/** A cancel this soon after answering is a slip of the finger, not a miss: nobody is reminded. */
export const CANCEL_GRACE_S = 120;

/** Everyone is reminded again at most once in this time, however often answers are taken back. */
export const REMIND_AGAIN_EVERY_S = 300;

/**
 * Whether an answer that ended at `at` for `reason` reminds everyone again: a miss (cancelled or run
 * out), not a cancel within `CANCEL_GRACE_S` of answering, and at least `REMIND_AGAIN_EVERY_S` after
 * the last time everyone was reminded again (`lastAt`).
 */
export function remindsAgain(
  way: OnMyWay,
  reason: OnMyWayEnd,
  at: Date,
  lastAt: Date | null,
): boolean {
  if (!MISSED_ENDS.includes(reason)) return false;
  if (reason === 'cancelled' && at.getTime() - way.since.getTime() < CANCEL_GRACE_S * 1000) {
    return false;
  }
  return lastAt === null || at.getTime() - lastAt.getTime() >= REMIND_AGAIN_EVERY_S * 1000;
}

/** Whether the person is still on the way at `now`: their time has not run out. */
export function onMyWayActive(way: OnMyWay | null, now: Date): boolean {
  return way !== null && way.until.getTime() > now.getTime();
}
