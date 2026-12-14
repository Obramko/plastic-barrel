import type { Presence } from '@plastic-barrel/core';
import type { ChannelMessage, NotificationRecord } from '@plastic-barrel/db';

/** Which part of the day the greeting names, by the local time its stretch began. */
export type GreetingHead = 'morning' | 'afternoon' | 'evening';

/** One cause of the block "While nobody was here": the printers it struck and when it first did. */
export interface WhileNobodyLine {
  kind: string;
  reason: string | null;
  /** Klipper's own words for a stop; null for most. */
  detail: string | null;
  printers: string[];
  at: Date;
}

/** What a person's first visit message of a stretch adds (notifications design 5.8). */
export interface Greeting {
  head: GreetingHead;
  whileNobody: WhileNobodyLine[];
  /** The location was empty before the stretch and nothing went to nobody. */
  nothingHappened: boolean;
}

/**
 * The person's stretch of presence at the location that holds `now`, counting their own tolerance
 * after its end; the one that began last when two do. Null when they are not on shift.
 */
export function stretchAt(
  presence: readonly Presence[],
  userId: string,
  locationId: string,
  now: Date,
  toleranceS: number,
): Presence | null {
  let found: Presence | null = null;
  for (const stretch of presence) {
    if (stretch.userId !== userId || stretch.locationId !== locationId) continue;
    const holds = stretch.from <= now && now.getTime() <= stretch.to.getTime() + toleranceS * 1000;
    if (holds && (found === null || stretch.from > found.from)) found = stretch;
  }
  return found;
}

/** Whether the stretch begins where one of the person's breaks ends (scheduler spec 4.1b). */
export function afterBreak(stretch: Presence, breaks: readonly Presence[]): boolean {
  return breaks.some(
    (away) =>
      away.userId === stretch.userId &&
      away.locationId === stretch.locationId &&
      away.to.getTime() === stretch.from.getTime(),
  );
}

/** How far apart the removal of a planned greeting and the call that took its place may be. */
const CARRIED_ON_MS = 60_000;

/** A visit message at the location that is still in the chat and still about a visit to come. */
function current(message: ChannelMessage, locationId: string): boolean {
  return (
    message.shelf === 'visit' &&
    message.locationId === locationId &&
    message.removedAt === null &&
    message.state !== null &&
    message.state !== 'done' &&
    message.state !== 'farewell'
  );
}

/**
 * Whether the chat's visit message at the location greets, from every message the chat got since
 * the stretch began, oldest first. Only the first message of the stretch greets: with none yet the
 * next visit message will, and the greeting then stays on it while it lasts. A planned greeting
 * removed for a call that rang at once passes the greeting on to that call. Anything else first,
 * such as a paused print, means no greeting in this stretch; so does a greeting taken away, so the
 * answer never turns back as the chat's messages come and go.
 */
export function stillGreeting(messages: readonly ChannelMessage[], locationId: string): boolean {
  const [first, second] = messages;
  if (first === undefined) return true;
  if (current(first, locationId)) return true;
  if (
    first.shelf !== 'visit' ||
    first.locationId !== locationId ||
    first.state !== 'planned' ||
    first.removedAt === null ||
    second === undefined
  ) {
    return false;
  }
  return (
    current(second, locationId) &&
    second.rang &&
    Math.abs(second.sentAt.getTime() - first.removedAt.getTime()) <= CARRIED_ON_MS
  );
}

/**
 * When the message that holds the stretch's greeting went out: the first message, or the call that
 * took a planned greeting's place. Null while no message holds it, so the greeting's head follows
 * the time its message goes out (no-empty-greeting spec).
 */
export function greetingSentAt(
  messages: readonly ChannelMessage[],
  locationId: string,
): Date | null {
  const [first, second] = messages;
  if (first === undefined || !stillGreeting(messages, locationId)) return null;
  return current(first, locationId) ? first.sentAt : (second as ChannelMessage).sentAt;
}

/** How far back "while nobody was here" looks when no stretch at the location ended before. */
export const EMPTY_LOOKBACK_MS = 7 * 24 * 3_600_000;

/**
 * Since when the location was empty before `stretch` began: the end of the last stretch of anyone
 * there that ended by then, or a week before it when none did.
 */
export function emptySince(presence: readonly Presence[], stretch: Presence): Date {
  let since = new Date(stretch.from.getTime() - EMPTY_LOOKBACK_MS);
  for (const other of presence) {
    if (other.userId === null || other.locationId !== stretch.locationId) continue;
    if (other.to <= stretch.from && other.to > since) since = other.to;
  }
  return since;
}

/**
 * Whether anything about the location's printers went to nobody between `from` and `to`, open or
 * closed since: then "Nothing happened while nobody was here" would not be true.
 */
export function raisedWhileEmpty(
  held: readonly NotificationRecord[],
  printers: ReadonlyMap<string, { name: string; locationId: string }>,
  locationId: string,
  from: Date,
  to: Date,
): boolean {
  return held.some((notification) => {
    const printer =
      notification.printerId === null ? undefined : printers.get(notification.printerId);
    return (
      printer?.locationId === locationId &&
      notification.createdAt >= from &&
      notification.createdAt < to
    );
  });
}

/** "Good morning" before 12:00, "Good afternoon" until 18:00, "Good evening" after, in `zone`. */
export function greetingHead(start: Date, zone: string): GreetingHead {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: zone }).format(
      start,
    ),
  );
  if (hour < 12) return 'morning';
  return hour < 18 ? 'afternoon' : 'evening';
}

/**
 * The block "While nobody was here": the held notifications of the location's printers, joined by
 * kind, reason and Klipper's words, in the order they first came.
 */
export function whileNobodyOf(
  held: readonly NotificationRecord[],
  printers: ReadonlyMap<string, { name: string; locationId: string }>,
  locationId: string,
): WhileNobodyLine[] {
  const lines = new Map<string, WhileNobodyLine>();
  const ordered = [...held].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  for (const notification of ordered) {
    const printer =
      notification.printerId === null ? undefined : printers.get(notification.printerId);
    if (printer === undefined || printer.locationId !== locationId) continue;
    const key = JSON.stringify([notification.kind, notification.reason, notification.detail]);
    const line = lines.get(key);
    if (line === undefined) {
      lines.set(key, {
        kind: notification.kind,
        reason: notification.reason,
        detail: notification.detail,
        printers: [printer.name],
        at: notification.createdAt,
      });
    } else if (!line.printers.includes(printer.name)) {
      line.printers.push(printer.name);
    }
  }
  return [...lines.values()];
}
