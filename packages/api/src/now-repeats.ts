import {
  type Clock,
  type FarmNotification,
  NOW_REPEAT_S,
  type NotificationRepeat,
  routeOf,
} from '@plastic-barrel/core';

/** How often open notifications are looked at, by default. */
const DEFAULT_CHECK_MS = 60_000;
/**
 * How long after `NOW_REPEAT_S` a notification may still be repeated: a check that runs late, or a
 * restart, still catches it, and an old one is not dug up.
 */
const LATE_MS = 5 * 60_000;
/**
 * What a visit deals with, so an answer to the visit answers it too. Danger to the hardware and a
 * printer that dropped off the network are repeated whatever the person said about the visit.
 */
const VISIT_KINDS: readonly string[] = [
  'print_paused',
  'filament_change_needed',
  'print_failed',
  'print_cancelled',
  'needs_check',
];

export interface NowRepeatsDeps {
  clock: Clock;
  /** The open notifications. */
  open: () => Promise<FarmNotification[]>;
  /** The location of a printer, null for one the farm no longer runs. */
  locationOf: (printerId: string) => string | null;
  /** The people on site at a location now. */
  onSite: (locationId: string, at: Date) => Promise<string[]>;
  /** The people who answered the visit the printer is in: on the way, later or not going. */
  answered: (locationId: string, printerId: string) => string[];
  /** Tells channels to send it once more. */
  repeat: (repeat: NotificationRepeat) => Promise<void>;
  onError: (error: unknown) => void;
  checkMs?: number;
}

/**
 * Sends a Now notification once more when it is still open `NOW_REPEAT_S` after it was raised and
 * someone is on site (notifications design 7.2, plan R17), to the people on site then: they are the
 * ones who can walk to the printer. Someone who answered the visit that printer is in has heard of
 * it and is left alone. A held one waits for the shift, and a notification whose raiser chose its
 * people is theirs alone.
 */
export class NowRepeats {
  readonly #deps: NowRepeatsDeps;
  readonly #repeated = new Set<string>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;

  constructor(deps: NowRepeatsDeps) {
    this.#deps = deps;
  }

  start(): void {
    this.#timer = setInterval(() => void this.tick(), this.#deps.checkMs ?? DEFAULT_CHECK_MS);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  tick(): Promise<void> {
    this.#running ??= this.#check()
      .catch((error: unknown) => this.#deps.onError(error))
      .finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  async #check(): Promise<void> {
    const now = this.#deps.clock.now();
    const open = await this.#deps.open();
    const ids = new Set(open.map((notification) => notification.id));
    for (const id of this.#repeated) if (!ids.has(id)) this.#repeated.delete(id);
    for (const notification of open) {
      if (!this.#due(notification, now)) continue;
      const { printerId } = notification;
      const locationId = printerId === null ? null : this.#deps.locationOf(printerId);
      if (printerId === null || locationId === null) continue;
      const answered = VISIT_KINDS.includes(notification.kind)
        ? this.#deps.answered(locationId, printerId)
        : [];
      const people = (await this.#deps.onSite(locationId, now)).filter(
        (userId) => !answered.includes(userId),
      );
      if (people.length === 0) continue;
      this.#repeated.add(notification.id);
      await this.#deps.repeat({ notification, privateChatIds: people });
    }
  }

  #due(notification: FarmNotification, now: Date): boolean {
    if (notification.closedAt !== null || notification.held === true) return false;
    if ((notification.shelf ?? 'now') !== 'now') return false;
    if (this.#repeated.has(notification.id)) return false;
    if (routeOf(notification.kind, notification.reason, { printing: true }).ownAudience) {
      return false;
    }
    const age = now.getTime() - notification.createdAt.getTime();
    return age >= NOW_REPEAT_S * 1000 && age < NOW_REPEAT_S * 1000 + LATE_MS;
  }
}
