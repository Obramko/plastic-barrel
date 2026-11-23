import type { WeeklyStretch } from '../local-time.ts';

/**
 * A pause that repeats every week inside a weekly schedule, such as lunch (scheduler spec 4.1b). It
 * cuts the weekly stretches on its days, and nothing else.
 */
export interface WeeklyBreak {
  /** ISO weekdays it falls on: 1 is Monday, 7 is Sunday. */
  days: Array<WeeklyStretch['day']>;
  /** Local start, "HH:MM". */
  from: string;
  /** Local end, "HH:MM", later than `from` on the same day. */
  to: string;
}

/**
 * Hours that repeat every week in which whoever the schedule belongs to has time for hassle plates
 * (scheduler spec 17.4). They mark the weekly stretches on their days and add no presence.
 */
export interface WeeklyFreeHours {
  /** ISO weekdays they fall on: 1 is Monday, 7 is Sunday. */
  days: Array<WeeklyStretch['day']>;
  /** Local start, "HH:MM". */
  from: string;
  /** Local end, "HH:MM", later than `from` on the same day. */
  to: string;
}

/**
 * A span during which someone is at a location and can clear plates (scheduler spec 4.1). `userId`
 * null is the location's staffed hours: "someone", with the farm's visit values (H3).
 */
export interface Presence {
  locationId: string;
  userId: string | null;
  from: Date;
  to: Date;
  /** Marked free, with time for hassle plates (scheduler spec 17.4); absent or false is busy. */
  free?: boolean;
  /**
   * The latest the person may stay past `to` when their end is flexible and not known yet
   * (shift-end spec 2); absent once a change moved the end, and on every other stretch.
   */
  latestEnd?: Date;
}

/**
 * A change someone announces during the day (scheduler spec 4.2). `stay_until`: "today I'll stay
 * until 23:00", also when it is earlier than planned. `leave_at`: "I'm leaving at 18:00"; at now it
 * is "leaving now". `not_coming`: removes presence between `from` and `to`; `userId` null is the
 * location's staffed hours ("nobody tomorrow"). `coming`: "tomorrow I'll be here 10 to 20", also a
 * drop-in. `free` and `busy` mark presence without changing it (scheduler spec 17.4): `free` is "I
 * have time until 14:00" from `from` to `to`, `busy` ends the person's free time from `at` on.
 */
export type PresenceChange =
  | { kind: 'stay_until'; userId: string; locationId: string; until: Date }
  | { kind: 'leave_at'; userId: string; locationId: string; at: Date }
  | { kind: 'not_coming'; userId: string | null; locationId: string; from: Date; to: Date }
  | { kind: 'coming'; userId: string; locationId: string; from: Date; to: Date }
  | { kind: 'free'; userId: string; locationId: string; from: Date; to: Date }
  | { kind: 'busy'; userId: string; locationId: string; at: Date };
