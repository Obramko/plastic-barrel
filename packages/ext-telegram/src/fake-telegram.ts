import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Messages without text that tests can send to the bot. */
export type MediaKind = 'photo' | 'sticker' | 'voice' | 'video' | 'document';

/** Where a queued message comes from; a channel's messages arrive as channel posts. */
export type ChatType = 'private' | 'group' | 'channel';

/** An inline button under a message, as the bot sent it. */
export interface SentButton {
  text: string;
  data: string;
}

interface SentMessage {
  chatId: number;
  messageId: number;
  text: string;
  buttons: SentButton[];
  /** The same buttons, row by row. */
  rows: SentButton[][];
  /** Whether it went out without a sound (`disable_notification`). */
  silent: boolean;
}

interface EditedMessage {
  chatId: number;
  messageId: number;
  text: string;
  buttons: SentButton[];
  rows: SentButton[][];
}

interface CallbackAnswer {
  id: string;
  text: string | null;
  alert: boolean;
}

/** The buttons of an `inline_keyboard` reply markup, row after row. */
function rowsOf(markup: unknown): SentButton[][] {
  const rows = (markup as { inline_keyboard?: unknown[][] } | undefined)?.inline_keyboard ?? [];
  return rows.map((row) =>
    row.map((button) => {
      const { text, callback_data } = button as { text: string; callback_data: string };
      return { text, data: callback_data };
    }),
  );
}

/** The buttons of an `inline_keyboard` reply markup, flat. */
function buttonsOf(markup: unknown): SentButton[] {
  return rowsOf(markup).flat();
}

/**
 * A minimal Telegram Bot API for tests: long polling with queued updates, `sendMessage`,
 * `editMessageText` and `answerCallbackQuery` recorded, button presses, and switches for blocked
 * chats and rate limits. Point grammY at it with `client.apiRoot`.
 */
export class FakeTelegram {
  readonly sent: SentMessage[] = [];
  readonly edits: EditedMessage[] = [];
  readonly answers: CallbackAnswer[] = [];
  /** Messages deleted with `deleteMessage`, in order. */
  readonly deleted: Array<{ chatId: number; messageId: number }> = [];
  /** `setMyCommands` and `deleteMyCommands` calls, in order. */
  readonly menus: Array<{
    method: string;
    scope: unknown;
    languageCode: string | null;
    commands: Array<{ command: string; description: string }>;
  }> = [];
  /** Messages that cannot be edited, by message id, with the Bot API's description of why. */
  readonly uneditable = new Map<number, string>();
  /** Edits refused because the message was in `uneditable`. */
  readonly failedEdits: Array<{ chatId: number; messageId: number }> = [];
  readonly blocked = new Set<number>();
  /** When set, polling answers 409 as if another instance polled with the same token. */
  pollConflict = false;
  #rateLimitOnce = new Set<number>();
  #updates: unknown[] = [];
  #nextUpdate = 1;
  /** The update id of each press, by its callback id. */
  readonly #pressUpdates = new Map<string, number>();
  /** The lowest update id the bot has asked for: it is done with every update below it. */
  #handledBelow = 0;
  readonly #server: Server;

  private constructor(server: Server) {
    this.#server = server;
  }

  static async start(): Promise<FakeTelegram> {
    const server = createServer();
    const fake = new FakeTelegram(server);
    server.on('request', (request, response) => {
      void fake.#handle(request).then((body) => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return fake;
  }

  get apiRoot(): string {
    const { port } = this.#server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  /**
   * Queues a text message from a private chat, or from a group with `chatType`; commands get a
   * bot_command entity like real Telegram.
   */
  say(
    chatId: number,
    text: string,
    languageCode = 'en',
    chatType: 'private' | 'group' = 'private',
  ): void {
    const command = text.startsWith('/') ? (text.split(' ')[0] ?? text) : null;
    this.#push(chatId, languageCode, chatType, {
      text,
      ...(command === null
        ? {}
        : { entities: [{ offset: 0, length: command.length, type: 'bot_command' }] }),
    });
  }

  /** Queues an edit of an earlier text message in a private chat, as an `edited_message` update. */
  editMessage(chatId: number, text: string): void {
    const command = text.startsWith('/') ? (text.split(' ')[0] ?? text) : null;
    this.#push(
      chatId,
      'en',
      'private',
      {
        text,
        edit_date: 1_790_000_060,
        ...(command === null
          ? {}
          : { entities: [{ offset: 0, length: command.length, type: 'bot_command' }] }),
      },
      'edited_message',
    );
  }

  /**
   * Queues a message without text: a photo, sticker, voice note, video or document. A caption that
   * starts with `/` gets a bot_command caption entity, as Telegram sends it. In a `channel` it is a
   * channel post.
   */
  sendMedia(
    chatId: number,
    kind: MediaKind,
    options: { caption?: string; chatType?: ChatType } = {},
  ): void {
    const { caption, chatType = 'private' } = options;
    const file = { file_id: `${kind}-file`, file_unique_id: `${kind}-unique` };
    const media = {
      photo: { photo: [{ ...file, width: 90, height: 90 }] },
      sticker: {
        sticker: {
          ...file,
          type: 'regular',
          width: 512,
          height: 512,
          is_animated: false,
          is_video: false,
        },
      },
      voice: { voice: { ...file, duration: 3 } },
      video: { video: { ...file, width: 640, height: 480, duration: 3 } },
      document: { document: { ...file, file_name: 'scratching-post.gcode' } },
    }[kind];
    const command = caption?.startsWith('/') ? (caption.split(' ')[0] ?? caption) : null;
    this.#push(chatId, 'en', chatType, {
      ...media,
      ...(caption === undefined ? {} : { caption }),
      ...(command === null
        ? {}
        : { caption_entities: [{ offset: 0, length: command.length, type: 'bot_command' }] }),
    });
  }

  #push(
    chatId: number,
    languageCode: string,
    chatType: ChatType,
    content: Record<string, unknown>,
    kind: 'message' | 'edited_message' = 'message',
  ): void {
    const chat = {
      private: { id: chatId, type: 'private' },
      group: { id: chatId, type: 'group', title: 'Cat café' },
      channel: { id: chatId, type: 'channel', title: 'Cat toy news' },
    }[chatType];
    // A channel post has no sender, only the channel it was posted in.
    const sender =
      chatType === 'channel'
        ? { sender_chat: chat }
        : {
            from: {
              id: chatType === 'private' ? chatId : 1,
              is_bot: false,
              first_name: 'Cat',
              language_code: languageCode,
            },
          };
    this.#updates.push({
      update_id: this.#nextUpdate++,
      [chatType === 'channel' ? 'channel_post' : kind]: {
        message_id: this.#nextUpdate,
        date: 1_790_000_000,
        chat,
        ...sender,
        ...content,
      },
    });
  }

  /**
   * Queues a press of an inline button under message `messageId` in a chat. In a group, `fromId` is
   * the person who pressed; in a private chat it is the chat itself. Returns the callback id, which
   * `answers` refers to.
   */
  press(
    chatId: number,
    messageId: number,
    data: string,
    options: {
      chatType?: 'private' | 'group';
      fromId?: number;
      languageCode?: string;
      /** What the message the button is under says; a short stand-in by default. */
      text?: string;
    } = {},
  ): string {
    const {
      chatType = 'private',
      fromId = chatId,
      languageCode = 'en',
      text = 'reminder',
    } = options;
    const id = `callback-${this.#nextUpdate}`;
    this.#pressUpdates.set(id, this.#nextUpdate);
    const chat =
      chatType === 'private'
        ? { id: chatId, type: 'private' }
        : { id: chatId, type: 'group', title: 'Cat café' };
    this.#updates.push({
      update_id: this.#nextUpdate++,
      callback_query: {
        id,
        from: { id: fromId, is_bot: false, first_name: 'Cat', language_code: languageCode },
        message: {
          message_id: messageId,
          date: 1_790_000_000,
          chat,
          text,
          ...this.#markupOf(chatId, messageId),
        },
        chat_instance: `instance-${chatId}`,
        data,
      },
    });
    return id;
  }

  /** The buttons a message shows now, as Telegram sends them back with a press; none when it has none. */
  #markupOf(chatId: number, messageId: number): { reply_markup?: unknown } {
    const shown =
      this.edits.findLast((e) => e.chatId === chatId && e.messageId === messageId) ??
      this.sent.find((m) => m.chatId === chatId && m.messageId === messageId);
    if (shown === undefined || shown.rows.length === 0) return {};
    return {
      reply_markup: {
        inline_keyboard: shown.rows.map((row) =>
          row.map((button) => ({ text: button.text, callback_data: button.data })),
        ),
      },
    };
  }

  /**
   * Whether the bot is done with the press `callbackId` names, edits and all. Polling asks for the
   * updates after a batch only once its handlers have finished, so an offset past the press says so.
   */
  handled(callbackId: string): boolean {
    const update = this.#pressUpdates.get(callbackId);
    return update !== undefined && this.#handledBelow > update;
  }

  rateLimitOnce(chatId: number): void {
    this.#rateLimitOnce.add(chatId);
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  async #handle(request: IncomingMessage): Promise<unknown> {
    const method = (request.url ?? '').split('/').at(-1) ?? '';
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const params = raw === '' ? {} : (JSON.parse(raw) as Record<string, unknown>);
    switch (method) {
      case 'getMe':
        return {
          ok: true,
          result: { id: 1, is_bot: true, first_name: 'Cat bot', username: 'cat_bot' },
        };
      case 'getUpdates': {
        if (this.pollConflict) {
          return {
            ok: false,
            error_code: 409,
            description: 'Conflict: terminated by other getUpdates request',
          };
        }
        const offset = Number(params.offset ?? 0);
        this.#handledBelow = Math.max(this.#handledBelow, offset);
        this.#updates = this.#updates.filter(
          (update) => (update as { update_id: number }).update_id >= offset,
        );
        if (this.#updates.length === 0) await new Promise((resolve) => setTimeout(resolve, 30));
        return { ok: true, result: this.#updates };
      }
      case 'sendMessage': {
        const chatId = Number(params.chat_id);
        if (this.blocked.has(chatId)) {
          return {
            ok: false,
            error_code: 403,
            description: 'Forbidden: bot was blocked by the user',
          };
        }
        if (this.#rateLimitOnce.delete(chatId)) {
          return {
            ok: false,
            error_code: 429,
            description: 'Too Many Requests: retry after 1',
            parameters: { retry_after: 1 },
          };
        }
        const messageId = this.sent.length + 1;
        this.sent.push({
          chatId,
          messageId,
          text: String(params.text),
          buttons: buttonsOf(params.reply_markup),
          rows: rowsOf(params.reply_markup),
          silent: params.disable_notification === true,
        });
        return {
          ok: true,
          result: {
            message_id: messageId,
            date: 1_790_000_000,
            chat: { id: chatId, type: 'private' },
          },
        };
      }
      case 'editMessageText': {
        const chatId = Number(params.chat_id);
        const messageId = Number(params.message_id);
        const refusal = this.uneditable.get(messageId);
        if (refusal !== undefined) {
          this.failedEdits.push({ chatId, messageId });
          return { ok: false, error_code: 400, description: refusal };
        }
        this.edits.push({
          chatId,
          messageId,
          text: String(params.text),
          buttons: buttonsOf(params.reply_markup),
          rows: rowsOf(params.reply_markup),
        });
        return {
          ok: true,
          result: {
            message_id: messageId,
            date: 1_790_000_000,
            chat: { id: chatId, type: 'private' },
            text: String(params.text),
          },
        };
      }
      case 'deleteMessage':
        this.deleted.push({ chatId: Number(params.chat_id), messageId: Number(params.message_id) });
        return { ok: true, result: true };
      case 'setMyCommands':
      case 'deleteMyCommands':
        this.menus.push({
          method,
          scope: params.scope ?? { type: 'default' },
          languageCode: params.language_code === undefined ? null : String(params.language_code),
          commands: (
            (params.commands ?? []) as Array<{ command: string; description: string }>
          ).map(({ command, description }) => ({ command, description })),
        });
        return { ok: true, result: true };
      case 'editMessageReplyMarkup': {
        const chatId = Number(params.chat_id);
        const messageId = Number(params.message_id);
        // Only the buttons change: the text stays what the chat showed last.
        const last =
          this.edits.findLast((e) => e.chatId === chatId && e.messageId === messageId) ??
          this.sent.find((m) => m.chatId === chatId && m.messageId === messageId);
        this.edits.push({
          chatId,
          messageId,
          text: last?.text ?? '',
          buttons: buttonsOf(params.reply_markup),
          rows: rowsOf(params.reply_markup),
        });
        return { ok: true, result: true };
      }
      case 'answerCallbackQuery':
        this.answers.push({
          id: String(params.callback_query_id),
          text: params.text === undefined ? null : String(params.text),
          alert: params.show_alert === true,
        });
        return { ok: true, result: true };
      default:
        return { ok: true, result: true };
    }
  }
}
