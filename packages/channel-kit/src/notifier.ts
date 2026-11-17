import { ringsInQuiet } from '@plastic-barrel/core';
import {
  type ButtonRow,
  type Control,
  type ControlHost,
  controlRows,
  type Done,
} from './controls.ts';
import type { FarmEvent } from './events-client.ts';
import type { ChannelLink, LinkCache } from './links.ts';
import {
  closedSuffix,
  doneNote,
  holdText,
  isHoldKind,
  isModeKind,
  type Language,
  notificationLine,
  notificationLink,
  text,
} from './messages.ts';
import type { About, ChannelRecord, MessageRef } from './record.ts';

/**
 * `Ref` is how the channel knows a message: a number in Telegram, a name in Google Chat.
 */
export interface NotifierOptions<Ref extends MessageRef = number> {
  links: LinkCache;
  /**
   * Sends one message to a chat and returns it; throws the channel's error on failure. `rows` are
   * the buttons under it, none when empty or left out. `ring` true means it rings even in quiet
   * hours.
   */
  send: (
    address: string,
    text: string,
    rows?: ButtonRow[],
    ring?: boolean,
  ) => Promise<{ message_id: Ref }>;
  /**
   * Replaces the text of a message the bot sent and its buttons, which are gone when `rows` is
   * empty or left out; throws the channel's error on failure.
   */
  edit: (address: string, messageId: Ref, text: string, rows?: ButtonRow[]) => Promise<unknown>;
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
   * The address people open the app at, such as `https://farm.example.cat`. A repeat that did not
   * start links to the printer's page there; without it, there is no link.
   */
  webUrl?: string;
  /** Where each message sent and edited is reported (notifications plan R2). */
  record?: ChannelRecord;
  /**
   * Whether the channel tells the chat about the notification in its own way, or not at all, such
   * as a Google Chat space with a day thread (Google spec 8.4): the chat gets nothing from here.
   */
  skips?: (link: ChannelLink, event: FarmEvent) => boolean;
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
const PRINTS_START = 'prints.start';
/** How long a sent message is remembered for marking: the time Telegram lets a bot edit it. */
const EDITABLE_MS = 48 * 3_600_000;

interface Pending {
  events: FarmEvent[];
  timer: ReturnType<typeof setTimeout>;
}

/** A message the bot sent, kept so its lines can be marked once their notifications close. */
interface Sent<Ref extends MessageRef> {
  address: string;
  messageId: Ref;
  sentAt: number;
  /** The reasons of the notifications in it that closed, by notification id. */
  closed: Map<string, string>;
  /** What a person did with the buttons of a notification in it, by notification id. */
  done: Map<string, Done>;
  /** Writes the message again with the closed lines marked and what people did noted. */
  render: (closed: ReadonlyMap<string, string>, done: ReadonlyMap<string, Done>) => string;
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
}

/** Whether the chat gets notifications: its user may see them and the chat has them on. */
function canReceive(link: ChannelLink | null): link is ChannelLink {
  return link?.notify === true && link.permissions.includes(NOTIFICATIONS_VIEW);
}

/**
 * Whether the notification is for this chat (H10): a private chat of one of its recipients, or of
 * anyone when it names nobody, unless it stays out of private chats or its user was not on shift
 * when it was created (spec 4.8.9); a group chat when it goes to the group chats.
 */
function addressedTo(event: FarmEvent, link: ChannelLink): boolean {
  if (link.chatKind === 'group') return event.toGroupChats ?? true;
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
 * line ending in "✓" and why. Sent messages are remembered in memory for the 48 hours Telegram lets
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

  constructor(options: NotifierOptions<Ref>) {
    this.#options = options;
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
    const links = await this.#options.links.all();
    // It closed while the links were read: there is nothing to tell any more.
    if (this.#closed.has(event.id)) return;
    for (const link of links) {
      if (!canReceive(link) || !addressedTo(event, link)) continue;
      if (this.#options.skips?.(link, event) === true) continue;
      const pending = this.#pending.get(link.address);
      if (pending !== undefined) {
        pending.events.push(event);
        continue;
      }
      const timer = setTimeout(() => this.#flush(link.address), link.groupS * 1000);
      this.#pending.set(link.address, { events: [event], timer });
    }
  }

  /**
   * A notification closed: its line leaves every message still collected, and the messages sent
   * with it are marked in the chats that ask for it. Closing it again does nothing.
   */
  async close(id: string, reason: string): Promise<void> {
    const now = performance.now();
    for (const [closedId, closing] of this.#closed) {
      if (now - closing.at > EDITABLE_MS) this.#closed.delete(closedId);
    }
    if (this.#closed.has(id)) return;
    this.#closed.set(id, { reason, at: now });
    for (const [address, pending] of this.#pending) {
      pending.events = pending.events.filter((event) => event.id !== id);
      if (pending.events.length > 0) continue;
      clearTimeout(pending.timer);
      this.#pending.delete(address);
    }
    const sent = this.#sent.get(id) ?? [];
    this.#sent.delete(id);
    await Promise.all(
      sent.map((message) => {
        message.closed.set(id, reason);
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
    const link = await this.#options.links.get(message.address);
    if (link === null) return;
    // A chat that leaves closed lines alone still loses buttons that no longer do anything.
    const marked = message.render(
      link.closedMessages === 'mark' ? message.closed : NO_MARKS,
      message.done,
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
      const carried = recorded.notificationIds.flatMap((id) => known.get(id) ?? []);
      if (carried.length !== recorded.notificationIds.length) continue;
      if (carried.some((event) => isHoldKind(event.kind) || isModeKind(event.kind))) continue;
      const link = await this.#options.links.get(recorded.address);
      if (link === null) continue;
      const message: Sent<Ref> = {
        address: recorded.address,
        messageId: this.#options.refOf?.(recorded.ref) ?? (Number(recorded.ref) as Ref),
        sentAt: performance.now(),
        closed: new Map(),
        done: new Map(),
        render: (closed, done) => this.#render(link.language, carried, closed, done),
        controls: await this.#controlsFor(link, carried),
        named: carried.length > 1,
        language: link.language,
        // What the chat shows is not known, so the next edit always goes out.
        text: '',
        rows: [],
        editing: null,
        dirty: false,
      };
      for (const event of carried) {
        if (event.closedAt != null) {
          message.closed.set(event.id, event.closedReason ?? 'closed');
        } else {
          this.#sent.set(event.id, [...(this.#sent.get(event.id) ?? []), message]);
        }
      }
      if (message.controls.length > 0) {
        this.#byMessage.set(`${recorded.address}/${message.messageId}`, message);
      }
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
   * A person cleared the plate or replaced the spool the buttons named: the buttons go from every
   * copy of the notification, and its line says who did what. False when this message is not
   * remembered, such as after a restart.
   */
  async finish(address: string, messageId: MessageRef, id: string, done: Done): Promise<boolean> {
    const pressed = this.#byMessage.get(`${address}/${messageId}`);
    if (pressed?.controls.some((control) => control.id === id) !== true) return false;
    const copies = [...this.#byMessage.values()].filter((message) =>
      message.controls.some((control) => control.id === id),
    );
    await Promise.all(
      copies.map((message) => {
        for (const control of message.controls) {
          if (control.id === id) message.done.set(control.eventId, done);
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
        !this.#closed.has(event.id) &&
        !isHoldKind(event.kind) &&
        !isModeKind(event.kind) &&
        addressedTo(event, link),
    );
    if (open.length === 0) return false;
    await this.#deliver(address, open);
    return true;
  }

  /** Sends everything still collected and waits for messages in flight. */
  async stop(): Promise<void> {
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
    const sending = this.#deliver(address, pending.events).catch((error: unknown) =>
      this.#options.onError?.(error),
    );
    this.#sending.add(sending);
    void sending.finally(() => this.#sending.delete(sending));
  }

  /** Sends a farm announcement to every chat it is for at once, outside the grouping window. */
  async #announceNow(event: FarmEvent, textFor: (link: ChannelLink) => string): Promise<void> {
    for (const link of await this.#options.links.all()) {
      if (!canReceiveHold(link) || !addressedTo(event, link)) continue;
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

  async #deliver(address: string, events: FarmEvent[]): Promise<void> {
    const link = await this.#options.links.get(address);
    if (!canReceive(link)) return;
    const controls = await this.#controlsFor(link, events);
    await this.#sendRemembered(
      address,
      events,
      (closed, done) => this.#render(link.language, events, closed, done),
      { controls, named: events.length > 1, language: link.language },
    );
  }

  /**
   * The buttons for the notifications in a message: clearing under "print finished", "Spool
   * replaced" under a runout, "Yes" and "No" under "Spool replaced?", "Switch off" under a left-on
   * warning and "Back to auto" under a printer left in manual. A private chat gets them when its user may operate printers (the
   * repeat when they may start prints too); a group chat always, since whoever presses is judged
   * on their own permissions.
   */
  async #controlsFor(link: ChannelLink, events: FarmEvent[]): Promise<Control[]> {
    const group = link.chatKind === 'group';
    if (!group && !link.permissions.includes(PRINTERS_OPERATE)) return [];
    const repeat = group || link.permissions.includes(PRINTS_START);
    const shown = events.slice(0, MAX_LINES);
    let waiting: ReadonlyMap<string, string> = new Map();
    if (shown.some(({ kind }) => kind === 'print_finished')) {
      try {
        waiting = (await this.#options.waitingRuns?.()) ?? waiting;
      } catch (error) {
        this.#options.onError?.(error);
      }
    }
    const controls = new Map<string, Control>();
    for (const event of shown) {
      if (event.printerId === null) continue;
      const id =
        event.kind === 'print_finished'
          ? waiting.get(event.printerId)
          : (event.kind === 'print_paused' && event.reason === 'runout') ||
              event.kind === 'spool_replaced_question' ||
              event.kind === 'manual_left' ||
              (event.kind === 'printer_warning' && event.reason === 'left_on')
            ? event.printerId
            : undefined;
      if (id === undefined) continue;
      const kind: Control['kind'] =
        event.kind === 'print_finished'
          ? 'clear'
          : event.kind === 'spool_replaced_question'
            ? 'spool_question'
            : event.kind === 'manual_left'
              ? 'auto'
              : event.kind === 'printer_warning'
                ? 'switch_off'
                : 'spool';
      controls.set(`${kind}:${id}`, {
        kind,
        id,
        eventId: event.id,
        printerName: event.printerName,
        repeat,
        open: null,
      });
    }
    return [...controls.values()];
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
  ): Promise<void> {
    const text = render(new Map(), new Map());
    const message: Sent<Ref> = {
      address,
      messageId: 0 as Ref,
      sentAt: 0,
      closed: new Map(),
      done: new Map(),
      render,
      ...buttons,
      text,
      rows: [],
      editing: null,
      dirty: false,
    };
    message.rows = this.#rows(message);
    const { message_id: messageId } = await this.#send(
      address,
      text,
      message.rows,
      await this.#ringsInQuiet(address, events),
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
    this.#options.record?.sent(address, messageId, aboutOf(events));
    if (message.controls.length > 0) this.#byMessage.set(`${address}/${messageId}`, message);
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
  }

  /** Sends one message, waiting out a rate limit once. */
  #send(
    address: string,
    message: string,
    rows: ButtonRow[],
    ring: boolean,
  ): Promise<{ message_id: Ref }> {
    return this.#retrying(() => this.#options.send(address, message, rows, ring));
  }

  /**
   * Whether a message about `events` rings through the quiet hours of the chat's user: it warns of
   * danger to the hardware and the person lets that ring (spec 4.8.3a).
   */
  async #ringsInQuiet(address: string, events: FarmEvent[]): Promise<boolean> {
    if (!events.some((event) => ringsInQuiet(event.kind, event.reason ?? null))) return false;
    const link = await this.#options.links.get(address).catch(() => null);
    return link?.chatKind === 'private' && link.quiet.dangerRings;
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
    events: FarmEvent[],
    closed: ReadonlyMap<string, string> = new Map(),
    done: ReadonlyMap<string, Done> = new Map(),
  ): string {
    const lines = events.slice(0, MAX_LINES).map((event) => {
      const line = notificationLine(
        language,
        event.kind,
        event.printerName,
        event.reason ?? null,
        event.bed ?? null,
        event.upload ?? null,
        event.hold?.by ?? null,
      );
      // What a person did says more than that the notification closed, so it wins.
      const did = done.get(event.id);
      const reason = closed.get(event.id);
      const marked =
        did !== undefined
          ? `${line} ✓ ${doneNote(language, did.what, did.who, did.count)}`
          : reason === undefined
            ? line
            : `${line} ${closedSuffix(language, reason)}`;
      const link = notificationLink(this.#options.webUrl, event);
      return link === null ? marked : `${marked}\n${link}`;
    });
    if (events.length === 1) return lines[0] ?? '';
    const more = events.length - MAX_LINES;
    return [
      text(language).group(events.length),
      ...lines,
      ...(more > 0 ? [text(language).more(more)] : []),
    ].join('\n');
  }
}

/**
 * What a message of notifications is about, for the record. Until the routes of every kind land
 * (notifications plan Phase 2), "print finished" is on the visit shelf and the rest on Now.
 */
function aboutOf(events: FarmEvent[]): About {
  return {
    shelf: events.every((event) => event.kind === 'print_finished') ? 'visit' : 'now',
    notificationIds: events.map((event) => event.id),
    printerIds: [
      ...new Set(events.flatMap((event) => (event.printerId === null ? [] : [event.printerId]))),
    ],
  };
}
