import {
  type Delivery as ChatDelivery,
  type Clock,
  GROUP_RETURN_HOLD_S,
  NOW_JOIN_S,
  notificationDelivery,
  quietSound,
  ringsInQuiet,
  sameCause,
  systemClock,
} from '@plastic-barrel/core';
import {
  type ButtonRow,
  type Control,
  type ControlHost,
  controlRows,
  type Done,
} from './controls.ts';
import type { FarmEvent } from './events-client.ts';
import type { Apologies } from './farewells.ts';
import { atPlace, groupsFor, type LocationName, otherPlace } from './group-chats.ts';
import type { ChannelLink, LinkCache } from './links.ts';
import {
  apologyText,
  closedSuffix,
  doneNote,
  endTime,
  holdText,
  isHoldKind,
  isModeKind,
  type Language,
  notificationLine,
  notificationLink,
  text,
} from './messages.ts';
import type { QuestionSubject } from './questions.ts';
import { quietSoundOf } from './quiet.ts';
import type { About, ChannelRecord, MessageRef } from './record.ts';

/**
 * `Ref` is how the channel knows a message: a number in Telegram, a name in Google Chat.
 */
export interface NotifierOptions<Ref extends MessageRef = number> {
  links: LinkCache;
  /**
   * Sends one message to a chat and returns it; throws the channel's error on failure. `rows` are
   * the buttons under it, none when empty or left out. `ring` true means it rings even in quiet
   * hours; `silent` true asks for no sound at all, which a channel that cannot send silently
   * ignores (notifications plan R30).
   */
  send: (
    address: string,
    text: string,
    rows?: ButtonRow[],
    ring?: boolean,
    silent?: boolean,
  ) => Promise<{ message_id: Ref }>;
  /**
   * Replaces the text of a message the bot sent and its buttons, which are gone when `rows` is
   * empty or left out; throws the channel's error on failure.
   */
  edit: (address: string, messageId: Ref, text: string, rows?: ButtonRow[]) => Promise<unknown>;
  /**
   * Deletes a message the bot sent, for a chat whose `closedMessages` is `remove`; throws the
   * channel's error on failure. Without it such a chat has its closed lines marked, as `mark` does.
   */
  remove?: (address: string, messageId: Ref) => Promise<unknown>;
  /**
   * Follows a message with the picture `event` rests on, such as the bed a start was held for, and
   * returns the picture's message; null when there is none any more. Without it, or when it fails,
   * the message stands alone.
   */
  picture?: (
    address: string,
    messageId: Ref,
    event: FarmEvent,
  ) => Promise<{ message_id: Ref } | null>;
  /**
   * How a message ref the record kept reads back as the channel's own; `Number` by default, as
   * Telegram numbers its messages.
   */
  refOf?: (recorded: string) => Ref;
  /**
   * How long to wait before trying a send or an edit once more after `error`, in seconds; null when
   * it is not worth another try. Without it nothing is tried twice.
   */
  retryAfterS?: (error: unknown) => number | null;
  /**
   * The run waiting on each printer's plate, by printer id. "Print finished" gets its clear buttons
   * from it; without it, or when it fails, the notification comes without them.
   */
  waitingRuns?: () => Promise<ReadonlyMap<string, string>>;
  /**
   * The printers whose next print the farm starts itself (clear-to-repair spec 10): their "print
   * finished" comes without "Cleared, repeat". Without it, or when it fails, the repeat stays.
   */
  farmStartsNext?: () => Promise<ReadonlySet<string>>;
  /**
   * The run of a printer that waits for the numbers of its rejects, the oldest when several do.
   * "Say how many parts were rejected" gets "Rejects…" for it; without it, when it fails or when
   * no run waits, the notification comes without a button.
   */
  detailsRun?: (printerId: string) => Promise<string | null>;
  /** Whether the channel answers a press of "Explain"; without it no message has the button. */
  explains?: boolean;
  /**
   * Whether the farm answers questions about its printers now. When it does, a stop the farm has no
   * text for gets "Explain" too, whose press asks the AI; without it, or when it fails, it gets none.
   */
  asksAi?: () => Promise<boolean>;
  /**
   * The address people open the app at, such as `https://farm.example.cat`. A repeat that did not
   * start links to the printer's page there; without it, there is no link.
   */
  webUrl?: string;
  /** Names the location of danger for a group of another one; without it the name is left out. */
  locationName?: LocationName;
  /** Where each message sent and edited is reported (notifications plan R2). */
  record?: ChannelRecord;
  /**
   * Whether the channel tells the chat about the notification in its own way, or not at all, such
   * as a Google Chat space with a day thread (Google spec 8.4): the chat gets nothing from here.
   */
  skips?: (link: ChannelLink, event: FarmEvent) => boolean;
  /** Tells when a notification with `deliverAt` is due; the system clock by default. */
  clock?: Clock;
  /** Who is owed an apology after a farewell: their first Now message says sorry (spec 5.8). */
  apologies?: Apologies;
  onError?: (error: unknown) => void;
}

/** A message the record kept, as `restore` takes it. */
export interface RecordedNotice {
  address: string;
  /** The message ref in the channel, as the record keeps it. */
  ref: string;
  shelf: string;
  notificationIds: string[];
}

/** At most this many notifications are listed in one message; the rest are counted. */
const MAX_LINES = 20;
const NOTIFICATIONS_VIEW = 'notifications.view';
const NO_MARKS: ReadonlyMap<string, string> = new Map();
/** Clearing holds are announced to everyone who clears plates, too (spec 4.2.15). */
const PRINTERS_OPERATE = 'printers.operate';
const PRINTERS_VIEW = 'printers.view';
const PRINTS_START = 'prints.start';
const PRINTS_REJECT = 'prints.reject';
const QUESTIONS_ASK = 'questions.ask';
/** The notifications whose `detail` tells of a stop, not of what a person did. */
const STOP_KINDS: ReadonlySet<string> = new Set(['needs_check', 'print_failed']);
/** How long a sent message is remembered for marking: the time Telegram lets a bot edit it. */
const EDITABLE_MS = 48 * 3_600_000;

/** A notification as one chat is told of it. */
type Told = FarmEvent & {
  /** The location its line names first: danger at another one than the group's. */
  place?: string | null;
};

interface Pending {
  events: Told[];
  timer: ReturnType<typeof setTimeout>;
  /** Whether every notification collected goes without a sound, by the chat's routing. */
  silent: boolean;
}

/** How a message is sent: on which shelf, and whether it asks for no sound. */
interface Delivery {
  /** The shelf of its notifications; null for those of a server before routes. */
  shelf: string | null;
  silent: boolean;
}

const LEGACY: Delivery = { shelf: null, silent: false };
const SHELF_NAMES = ['now', 'visit', 'dispatcher', 'log'] as const;

/** A message the bot sent, kept so its lines can be marked once their notifications close. */
interface Sent<Ref extends MessageRef> {
  address: string;
  messageId: Ref;
  sentAt: number;
  /** When it was sent by the clock, which the folding of a group chat goes by. */
  toldAt: number;
  /** The reasons of the notifications in it that closed, by notification id. */
  closed: Map<string, string>;
  /** What a person did with the buttons of a notification in it, by notification id. */
  done: Map<string, Done>;
  /**
   * Writes the message again with the closed lines marked and what people did noted, or with the
   * closed lines left out when `drop` is true.
   */
  render: (
    closed: ReadonlyMap<string, string>,
    done: ReadonlyMap<string, Done>,
    drop?: boolean,
  ) => string;
  /** The buttons under the message, by plate or spool; none for most messages. */
  controls: Control[];
  /** Whether the buttons carry the printer's name: the message lists several notifications. */
  named: boolean;
  language: Language;
  /** What the chat shows now. */
  text: string;
  rows: ButtonRow[];
  /** The edit in flight; one at a time, so the last edit carries every mark. */
  editing: Promise<void> | null;
  /** A line closed since the edit in flight rendered the message. */
  dirty: boolean;
  /** The pictures that follow it, deleted with it. */
  pictures: Ref[];
  /** It was deleted from its chat: it is never edited or joined again. */
  removed: boolean;
  /** The shelf of its notifications; null for those of a server before routes. */
  shelf: string | null;
  /** The notifications it lists; a Now message gains those that join it. */
  events: Told[];
  /** When each closed notification in it closed, written in the chat's time zone, for a Now message. */
  closedTimes: Map<string, string>;
}

/** A check the camera asked for: something is on the bed (empty bed check spec). */
const isBedCheck = ({ kind, reason }: Pick<FarmEvent, 'kind' | 'reason'>): boolean =>
  kind === 'needs_check' && reason === 'bed_not_empty';

/** Whether the chat gets notifications: its user may see them and the chat has them on. */
function canReceive(link: ChannelLink | null): link is ChannelLink {
  return link?.notify === true && link.permissions.includes(NOTIFICATIONS_VIEW);
}

/**
 * Whether the notification is for this private chat (H10): one of its recipients', or anyone's when
 * it names nobody, unless it stays out of private chats or its user was not on shift when it was
 * created (spec 4.8.9). Never for a group chat, which `groupsFor` chooses.
 */
function addressedTo(event: FarmEvent, link: ChannelLink): boolean {
  if (link.chatKind === 'group') return false;
  if (event.toPrivateChats === false) return false;
  const recipients = event.recipientIds ?? null;
  const onShift = event.privateChatIds ?? null;
  return (
    (recipients === null || recipients.includes(link.userId)) &&
    (onShift === null || onShift.includes(link.userId))
  );
}

function canReceiveHold(link: ChannelLink): boolean {
  return (
    link.notify &&
    [NOTIFICATIONS_VIEW, PRINTERS_OPERATE].some((name) => link.permissions.includes(name))
  );
}

/**
 * Delivers notifications to linked chats (spec 4.8.5). Notifications for one chat are collected for
 * the chat's grouping window (its user's `notificationGroupS` in a private chat, the farm's in a
 * group) and sent as one message in the link's language. When a notification closes (notification
 * cleanup spec 1.4), its line leaves the messages still collected, and a message left empty is not
 * sent; a chat whose `closedMessages` is `mark` gets the messages already sent edited, the closed
 * line ending in "✓" and why, and one whose `closedMessages` is `remove` has the closed lines taken
 * out and a message deleted once every line in it closed (sent message rules, 12.4af). Sent messages are remembered in memory for the 48 hours Telegram lets
 * a bot edit them, so after a restart earlier ones are left as they are.
 * Permissions are checked when a notification arrives and again right before sending, so a user who
 * loses `notifications.view` stops getting messages. A clearing hold is announced at once, outside
 * the window, to every chat the hold is addressed to (those it names, else all) whose user has
 * `notifications.view` or `printers.operate`, with times in the link's time zone (spec 4.2.15). A
 * chat that fails (blocked bot, rate limit) never holds up the others.
 */
export class Notifier<Ref extends MessageRef = number> implements ControlHost {
  readonly #options: NotifierOptions<Ref>;
  readonly #pending = new Map<string, Pending>();
  readonly #sending = new Set<Promise<void>>();
  readonly #announcing = new Map<string, Promise<void>>();
  /** The messages sent with each notification in them, by notification id. */
  readonly #sent = new Map<string, Sent<Ref>[]>();
  /** The same messages by chat and message id, kept after their notifications closed, for presses. */
  readonly #byMessage = new Map<string, Sent<Ref>>();
  /**
   * Recent closings, by notification id, so one that closes while its notification is being
   * queued or sent still counts.
   */
  readonly #closed = new Map<string, { reason: string; at: number }>();
  /** Notifications that wait for their `deliverAt`, by id. */
  readonly #delayed = new Map<string, ReturnType<typeof setTimeout>>();
  /** The Now messages of the last `GROUP_RETURN_HOLD_S`, by chat address, for group folding. */
  readonly #nowMessages = new Map<string, Sent<Ref>[]>();
  /** Sends and joins of Now and Dispatcher messages, one at a time per chat, by address. */
  readonly #immediate = new Map<string, Promise<void>>();
  readonly #clock: Clock;

  constructor(options: NotifierOptions<Ref>) {
    this.#options = options;
    this.#clock = options.clock ?? systemClock;
  }

  async push(event: FarmEvent): Promise<void> {
    if (isHoldKind(event.kind) && event.hold != null) {
      const message = { kind: event.kind, hold: event.hold, createdAt: event.createdAt };
      await this.#announceNow(event, (link) => holdText(link.language, link.timeZone, message));
      return;
    }
    if (isModeKind(event.kind)) {
      await this.#announceNow(event, (link) =>
        notificationLine(
          link.language,
          event.kind,
          '',
          event.reason ?? null,
          null,
          null,
          event.hold?.by ?? null,
        ),
      );
      return;
    }
    // The app shows it; no chat gets it (notifications design section 4).
    if (event.shelf === 'log') return;
    if (this.#waits(event)) return;
    const links = await this.#options.links.all();
    // It closed while the links were read: there is nothing to tell any more.
    if (this.#closed.has(event.id)) return;
    const { groups, own } = groupsFor(event, links);
    for (const link of links) {
      if (!canReceive(link)) continue;
      if (!addressedTo(event, link) && !groups.includes(link)) continue;
      if (this.#options.skips?.(link, event) === true) continue;
      const delivery = notificationDelivery(link.routing, event);
      if (delivery === 'off') continue;
      // Its shelf waits for the morning report inside the chat's quiet hours (release spec 5.5). A
      // group's report leaves out another location, so danger there goes out now, without a sound.
      if (own || link.chatKind === 'private') {
        if (quietSoundOf(link, event, this.#clock.now()) === 'report') continue;
      }
      // What stands still and what the dispatcher must hear go out at once (section 7.2).
      if (event.shelf === 'now' || event.shelf === 'dispatcher') {
        this.#atOnce(link, event, delivery);
        continue;
      }
      const pending = this.#pending.get(link.address);
      if (pending !== undefined) {
        pending.events.push(event);
        pending.silent &&= delivery === 'silent';
        continue;
      }
      const timer = setTimeout(() => this.#flush(link.address), link.groupS * 1000);
      this.#pending.set(link.address, {
        events: [event],
        timer,
        silent: delivery === 'silent',
      });
    }
  }

  /**
   * Holds a notification until its `deliverAt` (notifications plan R17), then pushes it unless it
   * closed meanwhile. Answers whether it waits.
   */
  #waits(event: FarmEvent): boolean {
    if (event.deliverAt == null) return false;
    const waitMs = Date.parse(event.deliverAt) - this.#clock.now().getTime();
    if (!(waitMs > 0)) return false;
    if (this.#delayed.has(event.id)) return true;
    const timer = setTimeout(() => {
      this.#delayed.delete(event.id);
      if (this.#closed.has(event.id)) return;
      this.push({ ...event, deliverAt: null }).catch((error: unknown) =>
        this.#options.onError?.(error),
      );
    }, waitMs);
    this.#delayed.set(event.id, timer);
    return true;
  }

  /**
   * Sends a Now or Dispatcher notification to one chat at once, outside the grouping window. A Now
   * notification joins a Now message sent to the chat within `NOW_JOIN_S` about the same cause, or
   * about the same printer's failure and its check, by an edit. A Dispatcher message is silent
   * unless its route rings, as for a start that did not begin.
   */
  #atOnce(link: ChannelLink, event: FarmEvent, delivery: ChatDelivery): void {
    const previous = this.#immediate.get(link.address) ?? Promise.resolve();
    const sending = previous
      .then(async () => {
        const told = await this.#toldTo(link, event);
        if (this.#closed.has(event.id)) return;
        const joined =
          event.shelf !== 'now'
            ? undefined
            : link.chatKind === 'group'
              ? this.#groupJoinable(link.address, event)
              : this.#joinable(link.address, event);
        if (joined !== undefined) {
          joined.events.push(told);
          joined.named = true;
          joined.controls = await this.#controlsFor(link, joined.events);
          this.#byMessage.set(`${joined.address}/${joined.messageId}`, joined);
          this.#sent.set(event.id, [...(this.#sent.get(event.id) ?? []), joined]);
          await this.#mark(joined);
          return;
        }
        await this.#deliver(link.address, [told], {
          shelf: event.shelf ?? null,
          silent: delivery === 'silent',
        });
      })
      .catch((error: unknown) => this.#options.onError?.(error));
    this.#immediate.set(link.address, sending);
    this.#sending.add(sending);
    void sending.finally(() => {
      this.#sending.delete(sending);
      if (this.#immediate.get(link.address) === sending) this.#immediate.delete(link.address);
    });
  }

  /** The notification with the location its line names in this chat, if it names one. */
  async #toldTo(link: ChannelLink, event: Told): Promise<Told> {
    if (event.place != null) return event;
    const place = await otherPlace(link, event, this.#options.locationName);
    return place === null ? event : { ...event, place };
  }

  /**
   * The Now message a group chat's notification joins (load test of 30.11, fix 8): the last one
   * sent within `NOW_JOIN_S`, whatever it is about, so a burst of warnings is one message; else one
   * within `GROUP_RETURN_HOLD_S` that told of the same printer, kind and reason, so a warning that
   * cleared and came back is not news again.
   */
  #groupJoinable(address: string, event: FarmEvent): Sent<Ref> | undefined {
    const now = this.#clock.now().getTime();
    const told = (this.#nowMessages.get(address) ?? []).filter(
      (message) => !message.removed && now - message.toldAt < GROUP_RETURN_HOLD_S * 1000,
    );
    this.#nowMessages.set(address, told);
    const last = told.at(-1);
    if (last !== undefined && now - last.toldAt < NOW_JOIN_S * 1000) return last;
    return told.findLast((message) =>
      message.events.some(
        (other) =>
          other.printerId === event.printerId &&
          other.kind === event.kind &&
          (other.reason ?? null) === (event.reason ?? null),
      ),
    );
  }

  /** A Now message sent to the chat within `NOW_JOIN_S` that `event` belongs with, if any. */
  #joinable(address: string, event: FarmEvent): Sent<Ref> | undefined {
    const now = performance.now();
    const seen = new Set<Sent<Ref>>();
    for (const sent of this.#sent.values()) {
      for (const message of sent) {
        if (seen.has(message)) continue;
        seen.add(message);
        if (message.address !== address || message.shelf !== 'now' || message.removed) continue;
        if (now - message.sentAt > NOW_JOIN_S * 1000) continue;
        if (message.events.some((other) => sameCause(other, event))) return message;
      }
    }
    return undefined;
  }

  /**
   * A notification closed: its line leaves every message still collected, and the messages sent
   * with it are marked in the chats that ask for it, and always in a Now message, with the time it
   * closed when `at` is given (plan R16). Closing it again does nothing.
   */
  async close(id: string, reason: string, at?: string): Promise<void> {
    const now = performance.now();
    for (const [closedId, closing] of this.#closed) {
      if (now - closing.at > EDITABLE_MS) this.#closed.delete(closedId);
    }
    if (this.#closed.has(id)) return;
    this.#closed.set(id, { reason, at: now });
    const delayed = this.#delayed.get(id);
    if (delayed !== undefined) {
      clearTimeout(delayed);
      this.#delayed.delete(id);
    }
    for (const [address, pending] of this.#pending) {
      pending.events = pending.events.filter((event) => event.id !== id);
      if (pending.events.length > 0) continue;
      clearTimeout(pending.timer);
      this.#pending.delete(address);
    }
    const sent = this.#sent.get(id) ?? [];
    this.#sent.delete(id);
    await Promise.all(
      sent.map(async (message) => {
        message.closed.set(id, reason);
        if (message.shelf === 'now' && at !== undefined) {
          const link = await this.#options.links.get(message.address).catch(() => null);
          if (link !== null)
            message.closedTimes.set(id, endTime(link.language, link.timeZone, at, at));
        }
        return this.#mark(message);
      }),
    );
  }

  /**
   * Brings the marks of a sent message up to date, in a chat that asks for marks. Edits of one
   * message go one at a time, and a line that closes meanwhile is marked by one more edit, so the
   * last edit carries every mark. Resolves when the message is current.
   */
  #mark(message: Sent<Ref>): Promise<void> {
    message.dirty = true;
    if (message.editing !== null) return message.editing;
    const editing = (async () => {
      try {
        while (message.dirty) {
          message.dirty = false;
          await this.#editOnce(message).catch((error: unknown) => this.#options.onError?.(error));
        }
      } finally {
        message.editing = null;
      }
    })();
    message.editing = editing;
    this.#sending.add(editing);
    void editing.finally(() => this.#sending.delete(editing));
    return editing;
  }

  async #editOnce(message: Sent<Ref>): Promise<void> {
    if (message.removed) return;
    const link = await this.#options.links.get(message.address);
    if (link === null || message.removed) return;
    const remove = this.#options.remove;
    // A channel that cannot delete marks instead, so a message never loses every line.
    const removing = link.closedMessages === 'remove' && remove !== undefined;
    if (removing && remove !== undefined && message.events.every((e) => message.closed.has(e.id))) {
      message.removed = true;
      this.#byMessage.delete(`${message.address}/${message.messageId}`);
      await this.#retrying(() => remove(message.address, message.messageId));
      for (const picture of message.pictures.splice(0)) {
        await this.#retrying(() => remove(message.address, picture));
      }
      this.#options.record?.removed(message.address, message.messageId);
      return;
    }
    // A chat that leaves closed lines alone still loses buttons that no longer do anything; a Now
    // message always says that its state ended (notifications plan R16).
    const marked = message.render(
      link.closedMessages !== 'leave' || message.shelf === 'now' ? message.closed : NO_MARKS,
      message.done,
      removing,
    );
    const rows = this.#rows(message);
    // Telegram refuses an edit that changes nothing, as for a line hidden behind "and N more".
    if (marked === message.text && JSON.stringify(rows) === JSON.stringify(message.rows)) return;
    await this.#retrying(() =>
      this.#options.edit(message.address, message.messageId, marked, rows),
    );
    this.#options.record?.edited(message.address, message.messageId);
    message.text = marked;
    message.rows = rows;
  }

  /**
   * Remembers the messages sent before a restart, as the record kept them, so the closing of a
   * notification in one still marks it and its buttons still work. A message is restored only when
   * every notification it carries is among `events`, which says what it showed; notifications that
   * closed meanwhile are marked with the next edit of their message. Hold announcements are left:
   * their text needs the hold as it was announced.
   */
  async restore(messages: RecordedNotice[], events: FarmEvent[]): Promise<void> {
    const known = new Map(events.map((event) => [event.id, event]));
    for (const recorded of messages) {
      if (recorded.shelf === 'reply' || recorded.notificationIds.length === 0) continue;
      const found = recorded.notificationIds.flatMap((id) => known.get(id) ?? []);
      if (found.length !== recorded.notificationIds.length) continue;
      if (found.some((event) => isHoldKind(event.kind) || isModeKind(event.kind))) continue;
      const link = await this.#options.links.get(recorded.address);
      if (link === null) continue;
      const carried = await Promise.all(found.map((event) => this.#toldTo(link, event)));
      const closedTimes = new Map<string, string>();
      const message: Sent<Ref> = {
        address: recorded.address,
        messageId: this.#options.refOf?.(recorded.ref) ?? (Number(recorded.ref) as Ref),
        // Too old to join: a Now notification after a restart gets a message of its own.
        sentAt: performance.now() - NOW_JOIN_S * 1000,
        toldAt: 0,
        closed: new Map(),
        done: new Map(),
        render: (closed, done, drop) =>
          this.#render(link.language, carried, closed, done, closedTimes, link.timeZone, drop),
        controls: await this.#controlsFor(link, carried),
        named: carried.length > 1,
        language: link.language,
        // What the chat shows is not known, so the next edit always goes out.
        text: '',
        rows: [],
        editing: null,
        dirty: false,
        pictures: [],
        removed: false,
        shelf: recorded.shelf,
        events: carried,
        closedTimes,
      };
      for (const event of carried) {
        if (event.closedAt != null) {
          message.closed.set(event.id, event.closedReason ?? 'closed');
        } else {
          this.#sent.set(event.id, [...(this.#sent.get(event.id) ?? []), message]);
        }
      }
      this.#byMessage.set(`${recorded.address}/${message.messageId}`, message);
    }
  }

  /** The buttons that still do something: those of a notification that is neither closed nor answered. */
  #rows(message: Sent<Ref>): ButtonRow[] {
    return message.controls
      .filter(({ eventId }) => !message.closed.has(eventId) && !message.done.has(eventId))
      .flatMap((control) => controlRows(message.language, control, message.named));
  }

  /**
   * Shows `rows` in place of a plate's buttons, such as the rejects stepper, or the plate's own
   * buttons again for `null`. False when this message is not remembered, such as after a restart.
   */
  async show(
    address: string,
    messageId: MessageRef,
    id: string,
    rows: ButtonRow[] | null,
  ): Promise<boolean> {
    const message = this.#byMessage.get(`${address}/${messageId}`);
    const control = message?.controls.find((candidate) => candidate.id === id);
    if (message === undefined || control === undefined) return false;
    control.open = rows;
    await this.#mark(message);
    return true;
  }

  /**
   * The run "say how many parts were rejected" in this message asks about, while it waits for an
   * answer: null when the message is not remembered, asks about no run or about several.
   */
  detailsRunAt(address: string, messageId: MessageRef): string | null {
    const message = this.#byMessage.get(`${address}/${messageId}`);
    const asking = (message?.controls ?? []).filter(
      (control) =>
        control.kind === 'details' &&
        !message?.closed.has(control.eventId) &&
        !message?.done.has(control.eventId),
    );
    return asking.length === 1 ? (asking[0]?.id ?? null) : null;
  }

  /**
   * What the message is about, for a question asked in reply to it: a print it names, or its one
   * printer; null when it is about several, about none, or is not remembered.
   */
  subjectAt(address: string, messageId: MessageRef): QuestionSubject | null {
    const events = this.#byMessage.get(`${address}/${messageId}`)?.events ?? [];
    const [first] = events;
    if (first?.printerId == null) return null;
    if (events.length === 1 && first.runId != null) return { type: 'print_run', id: first.runId };
    return events.every(({ printerId }) => printerId === first.printerId)
      ? { type: 'printer', id: first.printerId }
      : null;
  }

  /**
   * A person cleared the plate or replaced the spool the buttons named: the buttons go from every
   * copy of the notification, and its line says who did what. False when this message is not
   * remembered, such as after a restart.
   */
  async finish(address: string, messageId: MessageRef, id: string, done: Done): Promise<boolean> {
    const pressed = this.#byMessage.get(`${address}/${messageId}`);
    const kind = pressed?.controls.find((control) => control.id === id)?.kind;
    if (kind === undefined) return false;
    // Only the buttons of the same kind: "print finished" and "say how many parts were rejected"
    // name the same run, and a clear's note must not take the question's buttons.
    const same = (control: Control) => control.id === id && control.kind === kind;
    const copies = [...this.#byMessage.values()].filter((message) => message.controls.some(same));
    await Promise.all(
      copies.map((message) => {
        for (const control of message.controls) {
          if (same(control)) message.done.set(control.eventId, done);
        }
        return this.#mark(message);
      }),
    );
    return true;
  }

  /**
   * Sends the notifications of `events` that are for the chat at `address` and still open, at once
   * and as one message with their buttons, as a channel that held them through its person's quiet
   * hours does when the stretch ends (Google spec 7.7). Hold and mode announcements are left out:
   * they were news only when they happened. Resolves to whether a message went out.
   */
  async digest(address: string, events: FarmEvent[]): Promise<boolean> {
    const link = await this.#options.links.get(address);
    if (!canReceive(link)) return false;
    const open = events.filter(
      (event) =>
        event.closedAt == null &&
        event.shelf !== 'log' &&
        !this.#closed.has(event.id) &&
        !isHoldKind(event.kind) &&
        !isModeKind(event.kind) &&
        addressedTo(event, link) &&
        notificationDelivery(link.routing, event) !== 'off' &&
        // Held through quiet hours: what went out as by day, rang, or waits for the report is not.
        quietSound(
          { inStretch: true, modes: link.quiet.modes, dangerRings: link.quiet.dangerRings },
          { kind: event.kind, reason: event.reason ?? null, shelf: event.shelf ?? null },
        ) === 'silent',
    );
    if (open.length === 0) return false;
    await this.#deliver(address, open);
    return true;
  }

  /** Sends everything still collected and waits for messages in flight. */
  async stop(): Promise<void> {
    for (const timer of this.#delayed.values()) clearTimeout(timer);
    this.#delayed.clear();
    for (const [address, pending] of this.#pending) {
      clearTimeout(pending.timer);
      this.#flush(address);
    }
    await Promise.all(this.#sending);
  }

  #flush(address: string): void {
    const pending = this.#pending.get(address);
    if (pending === undefined) return;
    this.#pending.delete(address);
    const delivery = { ...LEGACY, silent: pending.silent };
    const sending = this.#deliver(address, pending.events, delivery).catch((error: unknown) =>
      this.#options.onError?.(error),
    );
    this.#sending.add(sending);
    void sending.finally(() => this.#sending.delete(sending));
  }

  /** Sends a farm announcement to every chat it is for at once, outside the grouping window. */
  async #announceNow(event: FarmEvent, textFor: (link: ChannelLink) => string): Promise<void> {
    const links = await this.#options.links.all();
    const { groups } = groupsFor(event, links);
    for (const link of links) {
      if (!canReceiveHold(link)) continue;
      if (!addressedTo(event, link) && !groups.includes(link)) continue;
      if (this.#options.skips?.(link, event) === true) continue;
      const text = textFor(link);
      const render = (closed: ReadonlyMap<string, string>) => {
        const reason = closed.get(event.id);
        return reason === undefined ? text : `${text} ${closedSuffix(link.language, reason)}`;
      };
      // Announcements to one chat go out in order: set, then changed, then ended.
      const previous = this.#announcing.get(link.address) ?? Promise.resolve();
      const sending = previous
        .then(() => this.#sendRemembered(link.address, [event], render))
        .catch((error: unknown) => this.#options.onError?.(error));
      this.#announcing.set(link.address, sending);
      this.#sending.add(sending);
      void sending.finally(() => {
        this.#sending.delete(sending);
        if (this.#announcing.get(link.address) === sending) this.#announcing.delete(link.address);
      });
    }
  }

  async #deliver(address: string, events: Told[], delivery: Delivery = LEGACY): Promise<void> {
    const link = await this.#options.links.get(address);
    if (!canReceive(link)) return;
    const controls = await this.#controlsFor(link, events);
    const shown = await Promise.all(events.map((event) => this.#toldTo(link, event)));
    const closedTimes = new Map<string, string>();
    await this.#sendRemembered(
      address,
      shown,
      (closed, done, drop) =>
        this.#render(link.language, shown, closed, done, closedTimes, link.timeZone, drop),
      { controls, named: events.length > 1, language: link.language },
      { ...delivery, closedTimes },
    );
  }

  /**
   * Sends a Now notification once more to the private chats of `privateChatIds` (notifications plan
   * R17): a new message with a sound, marked like the first when it closes.
   */
  async repeat(event: FarmEvent, privateChatIds: readonly string[]): Promise<void> {
    if (this.#closed.has(event.id) || event.closedAt != null) return;
    for (const link of await this.#options.links.all()) {
      if (link.chatKind !== 'private' || !privateChatIds.includes(link.userId)) continue;
      if (!canReceive(link) || !addressedTo({ ...event, privateChatIds: null }, link)) continue;
      if (this.#options.skips?.(link, event) === true) continue;
      const delivery = notificationDelivery(link.routing, event);
      if (delivery === 'off') continue;
      await this.#deliver(link.address, [event], {
        shelf: 'now',
        silent: delivery === 'silent',
      }).catch((error: unknown) => this.#options.onError?.(error));
    }
  }

  /**
   * The buttons for the notifications in a message: clearing under "print finished", "Rejects…"
   * under "say how many parts were rejected", "Spool replaced" under a runout, "Yes" and "No"
   * under "Spool replaced?", "Switch off" under a left-on warning and "Back to auto" under a
   * printer left in manual, and "The bed is empty, print" under a start the camera held. A private chat gets them when its user may operate printers (the
   * repeat when they may start prints too, and the farm does not start the printer's next print
   * itself), "Rejects…" when its user may report rejects, and "Explain" under a stop the farm
   * knows when its user sees printers; a group chat always, since whoever presses is judged on
   * their own permissions.
   */
  async #controlsFor(link: ChannelLink, events: FarmEvent[]): Promise<Control[]> {
    const group = link.chatKind === 'group';
    const operate = group || link.permissions.includes(PRINTERS_OPERATE);
    const reject = group || link.permissions.includes(PRINTS_REJECT);
    const explain =
      this.#options.explains === true && (group || link.permissions.includes(PRINTERS_VIEW));
    if (!operate && !reject && !explain) return [];
    const repeat = group || link.permissions.includes(PRINTS_START);
    const shown = events.slice(0, MAX_LINES);
    let waiting: ReadonlyMap<string, string> = new Map();
    if (operate && shown.some(({ kind }) => kind === 'print_finished')) {
      try {
        waiting = (await this.#options.waitingRuns?.()) ?? waiting;
      } catch (error) {
        this.#options.onError?.(error);
      }
    }
    let farmStarts: ReadonlySet<string> = new Set();
    if (operate && repeat && shown.some(({ kind }) => kind === 'print_finished')) {
      try {
        farmStarts = (await this.#options.farmStartsNext?.()) ?? farmStarts;
      } catch (error) {
        this.#options.onError?.(error);
      }
    }
    const unknownStop = (event: FarmEvent) =>
      event.stopCause == null &&
      event.detail != null &&
      STOP_KINDS.has(event.kind) &&
      // Its detail is what changed while the farm was off, not Klipper's words.
      event.reason !== 'restart';
    let asksAi = false;
    if (explain && (group || link.permissions.includes(QUESTIONS_ASK)) && shown.some(unknownStop)) {
      try {
        asksAi = (await this.#options.asksAi?.()) ?? false;
      } catch (error) {
        this.#options.onError?.(error);
      }
    }
    const controls = new Map<string, Control>();
    for (const event of shown) {
      if (event.printerId === null) continue;
      const explained = `explain:${event.printerId}`;
      // A failed print and its check tell of one stop: one button for the printer, the check's,
      // which stays until the printer is checked.
      if (
        explain &&
        (event.stopCause != null || (asksAi && unknownStop(event))) &&
        (event.kind === 'needs_check' || !controls.has(explained))
      ) {
        controls.set(explained, {
          ...(event.stopCause == null
            ? { kind: 'ask_stop' as const, id: event.printerId }
            : { kind: 'explain' as const, id: event.id }),
          eventId: event.id,
          printerName: event.printerName,
          repeat,
          open: null,
        });
      }
      if (event.kind === 'run_needs_details') {
        // Each run has its own; a notification from before runs were named asks the printer.
        const runId = !reject ? null : (event.runId ?? (await this.#detailsRun(event.printerId)));
        if (runId === null) continue;
        controls.set(`details:${runId}`, {
          kind: 'details',
          id: runId,
          eventId: event.id,
          printerName: event.printerName,
          repeat,
          open: null,
        });
        continue;
      }
      if (!operate) continue;
      const id =
        event.kind === 'print_finished'
          ? waiting.get(event.printerId)
          : (event.kind === 'print_paused' && event.reason === 'runout') ||
              event.kind === 'spool_replaced_question' ||
              event.kind === 'manual_left' ||
              isBedCheck(event) ||
              (event.kind === 'printer_warning' && event.reason === 'left_on')
            ? event.printerId
            : undefined;
      if (id === undefined) continue;
      const kind: Control['kind'] =
        event.kind === 'print_finished'
          ? 'clear'
          : event.kind === 'spool_replaced_question'
            ? event.reason === 'untracked'
              ? 'same_filament'
              : 'spool_question'
            : event.kind === 'manual_left'
              ? 'auto'
              : event.kind === 'needs_check'
                ? 'bed_empty'
                : event.kind === 'printer_warning'
                  ? 'switch_off'
                  : 'spool';
      controls.set(`${kind}:${id}`, {
        kind,
        id,
        eventId: event.id,
        printerName: event.printerName,
        repeat: repeat && !farmStarts.has(event.printerId),
        open: null,
      });
    }
    return [...controls.values()];
  }

  /** The run "say how many parts were rejected" asks about, or null without one. */
  async #detailsRun(printerId: string): Promise<string | null> {
    try {
      return (await this.#options.detailsRun?.(printerId)) ?? null;
    } catch (error) {
      this.#options.onError?.(error);
      return null;
    }
  }

  /** Sends a message about `events` and remembers it under each of them, for marking later. */
  async #sendRemembered(
    address: string,
    events: FarmEvent[],
    render: Sent<Ref>['render'],
    buttons: Pick<Sent<Ref>, 'controls' | 'named' | 'language'> = {
      controls: [],
      named: false,
      language: 'en',
    },
    delivery: Delivery & { closedTimes?: Map<string, string> } = LEGACY,
  ): Promise<void> {
    // The first Now message after a farewell opens with an apology, and keeps it when edited.
    if (delivery.shelf === 'now' && this.#options.apologies?.take(address) === true) {
      const plain = render;
      const sorry = apologyText(buttons.language);
      render = (closed, done, drop) => `${sorry}\n${plain(closed, done, drop)}`;
    }
    const text = render(new Map(), new Map());
    const message: Sent<Ref> = {
      address,
      messageId: 0 as Ref,
      sentAt: 0,
      toldAt: 0,
      closed: new Map(),
      done: new Map(),
      render,
      ...buttons,
      text,
      rows: [],
      editing: null,
      dirty: false,
      pictures: [],
      removed: false,
      shelf: delivery.shelf,
      events,
      closedTimes: delivery.closedTimes ?? new Map(),
    };
    message.rows = this.#rows(message);
    const quiet = await this.#quietSend(address, events);
    const silent = delivery.silent || quiet.silent;
    const { message_id: messageId } = await this.#send(
      address,
      text,
      message.rows,
      quiet.ring && !silent,
      silent,
    );
    const now = performance.now();
    for (const [id, sent] of this.#sent) {
      const fresh = sent.filter((candidate) => now - candidate.sentAt < EDITABLE_MS);
      if (fresh.length === 0) this.#sent.delete(id);
      else this.#sent.set(id, fresh);
    }
    for (const [key, remembered] of this.#byMessage) {
      if (now - remembered.sentAt >= EDITABLE_MS) this.#byMessage.delete(key);
    }
    message.messageId = messageId;
    message.sentAt = now;
    message.toldAt = this.#clock.now().getTime();
    if (delivery.shelf === 'now') {
      const told = this.#nowMessages.get(address) ?? [];
      this.#nowMessages.set(address, [
        ...told.filter((other) => message.toldAt - other.toldAt < GROUP_RETURN_HOLD_S * 1000),
        message,
      ]);
    }
    this.#options.record?.sent(address, messageId, {
      ...aboutOf(events),
      ...(silent ? { rang: false } : {}),
    });
    this.#byMessage.set(`${address}/${messageId}`, message);
    for (const event of events) {
      // It closed while the message was on its way: mark it at once rather than remember it.
      const closing = this.#closed.get(event.id);
      if (closing === undefined) {
        this.#sent.set(event.id, [...(this.#sent.get(event.id) ?? []), message]);
      } else {
        message.closed.set(event.id, closing.reason);
      }
    }
    if (message.closed.size > 0) await this.#mark(message);
    for (const event of events) if (isBedCheck(event)) await this.#sendPicture(message, event);
  }

  /**
   * Sends the picture an event rests on after its message, to a chat that may see printers, as
   * their cameras ask; the message stands without it.
   */
  async #sendPicture(message: Sent<Ref>, event: FarmEvent): Promise<void> {
    const { picture, remove } = this.#options;
    if (picture === undefined || message.closed.has(event.id)) return;
    const { address, messageId } = message;
    try {
      const link = await this.#options.links.get(address);
      if (link === null || !link.permissions.includes(PRINTERS_VIEW)) return;
      const sent = await this.#retrying(() => picture(address, messageId, event));
      if (sent === null) return;
      // The message may have gone from the chat while its picture was on the way.
      if (message.removed) await remove?.(address, sent.message_id);
      else message.pictures.push(sent.message_id);
    } catch (error) {
      this.#options.onError?.(error);
    }
  }

  /** Sends one message, waiting out a rate limit once. */
  #send(
    address: string,
    message: string,
    rows: ButtonRow[],
    ring: boolean,
    silent: boolean,
  ): Promise<{ message_id: Ref }> {
    return this.#retrying(() =>
      silent
        ? this.#options.send(address, message, rows, ring, true)
        : this.#options.send(address, message, rows, ring),
    );
  }

  /**
   * How a message about `events` sounds in the quiet hours of the chat (spec 4.8.3a, release spec
   * 5.5): it rings through them when one of them is danger the chat lets ring or every one goes as
   * by day; otherwise it goes without a sound. Outside quiet hours neither is asked for.
   */
  async #quietSend(
    address: string,
    events: FarmEvent[],
  ): Promise<{ ring: boolean; silent: boolean }> {
    const link = await this.#options.links.get(address).catch(() => null);
    if (link === null) return { ring: false, silent: false };
    // Danger the chat lets ring rings whenever it comes (spec 4.8.3a).
    if (link.quiet.dangerRings && events.some((e) => ringsInQuiet(e.kind, e.reason ?? null))) {
      return { ring: true, silent: false };
    }
    const now = this.#clock.now();
    const sounds = events.map((event) => quietSoundOf(link, event, now));
    if (sounds.length === 0 || sounds.every((sound) => sound === 'day')) {
      const quiet = link.quiet.stretches.some((stretch) => stretch.from <= now && now < stretch.to);
      return { ring: quiet && sounds.length > 0, silent: false };
    }
    if (sounds.includes('ring')) return { ring: true, silent: false };
    return { ring: false, silent: true };
  }

  /** Makes one call to the channel, waiting out a rate limit once. */
  async #retrying<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      const waitS = this.#options.retryAfterS?.(error) ?? null;
      if (waitS === null) throw error;
      await new Promise((resolve) => setTimeout(resolve, waitS * 1000));
      return await call();
    }
  }

  #render(
    language: Language,
    events: Told[],
    closed: ReadonlyMap<string, string> = new Map(),
    done: ReadonlyMap<string, Done> = new Map(),
    closedTimes: ReadonlyMap<string, string> = new Map(),
    _timeZone = 'UTC',
    drop = false,
  ): string {
    const shown = drop ? events.filter((event) => !closed.has(event.id)) : events;
    const lines = shown.slice(0, MAX_LINES).map((event) => {
      const line = atPlace(
        event.place,
        notificationLine(
          language,
          event.kind,
          event.printerName,
          event.reason ?? null,
          event.bed ?? null,
          event.upload ?? null,
          event.hold?.by ?? null,
          event.detail ?? null,
        ),
      );
      // What a person did says more than that the notification closed, so it wins.
      const did = done.get(event.id);
      const reason = closed.get(event.id);
      const marked =
        did !== undefined
          ? `${line} ✓ ${doneNote(language, did.what, did.who, did.count)}`
          : reason === undefined
            ? line
            : `${line} ${closedSuffix(language, reason, closedTimes.get(event.id) ?? null)}`;
      const link = notificationLink(this.#options.webUrl, event);
      return link === null ? marked : `${marked}\n${link}`;
    });
    if (shown.length === 1) return lines[0] ?? '';
    const more = shown.length - MAX_LINES;
    return [
      text(language).group(shown.length),
      ...lines,
      ...(more > 0 ? [text(language).more(more)] : []),
    ].join('\n');
  }
}

/**
 * What a message of notifications is about, for the record: the shelf its notifications carry, or,
 * from a server before routes, the visit shelf for "print finished" and Now for the rest.
 */
function aboutOf(events: FarmEvent[]): About {
  const routed = SHELF_NAMES.find((shelf) => shelf === events[0]?.shelf);
  return {
    shelf: routed ?? (events.every((event) => event.kind === 'print_finished') ? 'visit' : 'now'),
    notificationIds: events.map((event) => event.id),
    printerIds: [
      ...new Set(events.flatMap((event) => (event.printerId === null ? [] : [event.printerId]))),
    ],
  };
}
