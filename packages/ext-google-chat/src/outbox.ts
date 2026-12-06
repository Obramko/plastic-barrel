import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  NotifierOptions,
  ShiftEndQuestionsOptions,
  VisitMessagesOptions,
} from '@plastic-barrel/channel-kit';
import { EDIT_MASK, messageOf } from './cards.ts';
import { type ChatApi, ChatApiError } from './chat-api.ts';
import type { ChatMessage } from './chat-types.ts';

/**
 * A message held back because its person is in a quiet stretch (Google spec 7.7): Chat cannot send
 * a direct message without a sound, so it is not sent at all. Not a failure; what is still open
 * goes out when the stretch ends.
 */
export class HeldInQuietHours extends Error {
  constructor(address: string) {
    super(`held a message to ${address} through quiet hours`);
    this.name = 'HeldInQuietHours';
  }
}

/**
 * A message a space with a day thread does not take (Google spec 8.4): its settings leave that
 * kind of reply out. Not a failure.
 */
export class LeftOut extends Error {
  constructor(address: string) {
    super(`left a message to ${address} out of its day thread`);
    this.name = 'LeftOut';
  }
}

/** A press being answered: edits of its message go into the synchronous answer. */
interface Press {
  address: string;
  /** The message the button was under. */
  message: string;
  /** What the message becomes; the last edit wins. */
  update: ChatMessage | null;
  /** Set once the answer went out or will not wait: edits go through the API again. */
  closed: boolean;
}

export interface ChatOutboxOptions {
  chat: Pick<ChatApi, 'create' | 'patch'>;
  /**
   * Whether ordinary messages to the chat at `address` are held now, because its person is in a
   * quiet stretch; never without it.
   */
  holds?: (address: string) => Promise<boolean>;
  /**
   * The key of the thread new messages to the chat at `address` reply in, such as a space's day
   * thread; null for a message of its own.
   */
  threadOf?: (address: string) => string | null;
}

/**
 * How the extension sends and edits its messages. New messages go through the Chat API, held
 * through quiet hours unless they must ring. An edit of the message whose button is being answered
 * becomes that answer's `UPDATE_MESSAGE` instead of a call (Google spec 7.5); every other edit is a
 * call to the API.
 */
export class ChatOutbox {
  readonly #options: ChatOutboxOptions;
  readonly #presses = new AsyncLocalStorage<Press>();

  constructor(options: ChatOutboxOptions) {
    this.#options = options;
  }

  /**
   * Posts a message and returns its name. Unless `ring`, a message to someone in a quiet stretch
   * is held: it throws `HeldInQuietHours`.
   */
  async send(address: string, message: ChatMessage, ring = false): Promise<string> {
    if (!ring && (await this.#options.holds?.(address)) === true) {
      throw new HeldInQuietHours(address);
    }
    const threadKey = this.#options.threadOf?.(address) ?? null;
    if (threadKey === null) return (await this.#options.chat.create(address, message)).name;
    const reply = { ...message, thread: { threadKey } };
    return (await this.#options.chat.create(address, reply, { reply: true })).name;
  }

  /**
   * Posts a message that answers the person, never held: they asked for it. One that names a thread
   * replies in it.
   */
  async reply(address: string, message: ChatMessage): Promise<string> {
    const reply = message.thread !== undefined;
    return (await this.#options.chat.create(address, message, { reply })).name;
  }

  /** Changes the text and the buttons of a message the bot sent. */
  async edit(address: string, name: string, message: ChatMessage): Promise<void> {
    const press = this.#presses.getStore();
    if (
      press !== undefined &&
      !press.closed &&
      press.address === address &&
      press.message === name
    ) {
      press.update = { ...(press.update ?? {}), ...message };
      return;
    }
    await this.#options.chat.patch(name, message, EDIT_MASK);
  }

  /**
   * Runs `work`, the answer to a press of a button under `message`, so that edits of that message
   * become its update. Resolves to what `work` answers and the update, if the message changed.
   * When `work` takes longer than `withinMs`, the update so far and every later edit go through
   * the API, and the update comes back null, so nothing is lost to an answer Google stopped
   * waiting for.
   */
  async pressed<T>(
    address: string,
    message: string | null,
    work: () => Promise<T>,
    withinMs = 20_000,
  ): Promise<{ result: T | null; update: ChatMessage | null }> {
    if (message === null) return { result: await work(), update: null };
    const press: Press = { address, message, update: null, closed: false };
    const running = this.#presses.run(press, work);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), withinMs);
    });
    const first = await Promise.race([running, late]);
    clearTimeout(timer);
    if (first === 'late') {
      press.closed = true;
      if (press.update !== null) await this.#options.chat.patch(message, press.update, EDIT_MASK);
      // The rest finishes on its own; its edits go through the API.
      void running.catch(() => undefined);
      return { result: null, update: null };
    }
    press.closed = true;
    return { result: first, update: press.update };
  }

  /**
   * Runs `work` for a dialog's button: nothing goes into a synchronous answer, which closes the
   * dialog, so every edit is a call to the API.
   */
  inDialog<T>(work: () => Promise<T>): Promise<T> {
    return this.#presses.exit(work);
  }
}

/** Whether Chat refused an edit because the message is gone for good. */
export function cannotEdit(error: unknown): boolean {
  return error instanceof ChatApiError && (error.status === 404 || error.status === 403);
}

/**
 * `send`, `edit` and, given `chat`, `remove` of the notifier: the buttons as a card, danger rings
 * through quiet hours.
 */
export function notifierOutbox(
  outbox: ChatOutbox,
  chat?: Pick<ChatApi, 'delete'>,
): Pick<NotifierOptions<string>, 'send' | 'edit' | 'remove' | 'refOf'> {
  return {
    send: async (address, text, rows, ring) => ({
      message_id: await outbox.send(address, messageOf(text, rows ?? []), ring === true),
    }),
    edit: (address, name, text, rows) => outbox.edit(address, name, messageOf(text, rows ?? [])),
    ...(chat === undefined
      ? {}
      : { remove: (_address: string, name: string) => chat.delete(name) }),
    refOf: (recorded) => recorded,
  };
}

/**
 * `send`, `edit` and `remove` of the visit messages, with their buttons as a card. Chat cannot
 * send a new message without a sound (Google spec 1.6), so no chat gets one that need not ring:
 * the planned visit stays in the day thread's head, and a chat sees the visit once it is called
 * (notifications plan R30).
 */
export function visitOutbox(
  outbox: ChatOutbox,
  chat: Pick<ChatApi, 'delete'>,
): Pick<
  VisitMessagesOptions<string>,
  'send' | 'edit' | 'remove' | 'cannotEdit' | 'refOf' | 'sendsSilently'
> {
  return {
    send: (address, text, rows) => outbox.send(address, messageOf(text, rows)),
    edit: (address, name, text, rows) => outbox.edit(address, name, messageOf(text, rows)),
    remove: (_address, name) => chat.delete(name),
    cannotEdit,
    refOf: (recorded) => recorded,
    sendsSilently: () => false,
  };
}

/** `send` and `edit` of the questions until when, with their rows of buttons. */
export function rowsOutbox(
  outbox: ChatOutbox,
): Pick<ShiftEndQuestionsOptions<string>, 'send' | 'edit'> {
  return {
    send: (address, text, rows) => outbox.send(address, messageOf(text, rows)),
    edit: (address, name, text, rows) => outbox.edit(address, name, messageOf(text, rows)),
  };
}
