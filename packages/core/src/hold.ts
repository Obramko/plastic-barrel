import type { Announcement } from './scheduler/model.ts';

/**
 * A clearing hold (spec 4.2.15): while it lasts, people are told to leave finished prints on the
 * bed and nobody is called to the farm. A plate someone cleared anyway is still recorded. It covers
 * the whole farm.
 */
export interface ClearingHold {
  id: string;
  /** Why the farm is on hold, such as "visitors on site". */
  note: string;
  /** Who set the hold or changed it last; null once that account is deleted. */
  setById: string | null;
  /** Their username at the time, kept after the account is gone. */
  setBy: string;
  startedAt: Date;
  /** When the hold ends by itself, or null when only a person ends it. */
  endsAt: Date | null;
  /**
   * Whom the hold's changes are told to (scheduler spec 5.8), the same choice a print block offers.
   * Every notice of the hold uses it, the one when the hold runs out included.
   */
  announce: Announcement;
}

/** The choice nobody has made: nobody is told, and no group chat. */
export const ANNOUNCE_NOBODY: Announcement = { recipients: 'nobody', groupChats: false };

/** The person who sets, changes or ends a hold. */
export interface HoldActor {
  userId: string;
  username: string;
}

/** The most characters a hold's note may have. */
export const HOLD_NOTE_MAX = 200;

/**
 * `text`, such as a hold's note, closed as a sentence: with a full stop, unless it already ends with
 * one or with "!", "?" or "…".
 */
export function endSentence(text: string): string {
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

/** Whether the hold still holds at `now`: it has no end time, or the end time has not come. */
export function holdActive(hold: ClearingHold | null, now: Date): boolean {
  return hold !== null && (hold.endsAt === null || hold.endsAt.getTime() > now.getTime());
}

/** Refuses a hold that cannot be set as asked: an empty or long note, an end time not in the future. */
export class HoldRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HoldRuleError';
  }
}
