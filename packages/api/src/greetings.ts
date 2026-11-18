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

/**
 * Whether the chat's next visit message still greets, from the visit messages it got at the
 * location since the stretch began, oldest first: none yet, or only the first call, still in the
 * chat and not done. A planned message removed when the call rang does not count, so the call
 * carries the greeting on.
 */
export function stillGreeting(messages: readonly ChannelMessage[]): boolean {
  const calls = messages.filter(
    (message) => !(message.state === 'planned' && message.removedAt !== null),
  );
  const first = calls[0];
  if (first === undefined) return true;
  return calls.length === 1 && first.removedAt === null && first.state !== 'done';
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
