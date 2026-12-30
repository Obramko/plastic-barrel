import type { ReadyAction, SpoolRunoutNotice } from '@plastic-barrel/core';

const ABOUT_MS = 5 * 60_000;

/** A likely time as a chat says it: the nearest five minutes, before `limit` when `at` is. */
export function aboutTime(at: Date, limit?: Date): Date {
  const near = Math.round(at.getTime() / ABOUT_MS) * ABOUT_MS;
  const past = limit !== undefined && at < limit && near >= limit.getTime();
  return new Date(past ? near - ABOUT_MS : near);
}

/** A printer whose spool will likely run out at `at`, in the past once the print outlived it. */
export interface NamedRunout {
  printer: { id: string; name: string };
  at: Date;
}

/** What the message about a location's planned visit says, before it is known which chat gets it. */
export interface PlannedMessage {
  /** The visit's time; null for a message that only tells of spools that run out any moment. */
  at: Date | null;
  /** The visit counts the change of a spool that will likely run out. */
  about: boolean;
  printers: Array<{ id: string; name: string; action: ReadyAction }>;
  /** The spools it names beside the visit, soonest first. */
  runouts: NamedRunout[];
  /** The soonest likely runout it tells of, in the visit or beside it. */
  soonest: Date | null;
  /** Who is on site at the visit's time. */
  onSiteThen: readonly string[];
}

/** The messages a location could show about its planned visit. */
export interface PlannedMessages<M extends PlannedMessage = PlannedMessage> {
  /** The visit to the plates alone. */
  plates: M | null;
  /** The visit that takes the changes of spools too; null when no likely runout is ahead. */
  withRunouts: M | null;
  /** The spools that run out any moment, when no visit is planned; null without one. */
  runoutsOnly: M | null;
}

/**
 * The message a chat gets (spool runout warning design): of the visit with the spools and the one
 * without, the first in the order `notice` asks for whose time the person will be there at, so a
 * person who leaves before one still hears of the other. `userId` is null for a group chat, which
 * hears of every visit; `answers` is true for the person who said they are going.
 */
export function plannedFor<M extends PlannedMessage>(
  messages: PlannedMessages<M>,
  chat: { notice: SpoolRunoutNotice; userId: string | null; onSite: boolean; answers: boolean },
): M | null {
  const { userId } = chat;
  const always = userId === null || chat.answers;
  const order =
    chat.notice === 'visit'
      ? [messages.withRunouts, messages.plates]
      : [messages.plates, messages.withRunouts];
  const visit = order.find(
    (message) =>
      message !== null && (always || (chat.onSite && message.onSiteThen.includes(userId))),
  );
  return visit ?? (always || chat.onSite ? messages.runoutsOnly : null);
}

/**
 * Whether the chat may hear of it now: `delayMin` after the last work at the location (spec
 * 4.8.10), or at once when a spool will run out sooner than that. A delay of 0 tells nothing.
 */
export function mayTell(
  message: Pick<PlannedMessage, 'soonest'>,
  workAt: Date | null,
  delayMin: number,
  now: Date,
): boolean {
  if (delayMin === 0) return false;
  if (workAt === null) return true;
  const from = workAt.getTime() + delayMin * 60_000;
  return from <= now.getTime() || (message.soonest !== null && message.soonest.getTime() < from);
}
