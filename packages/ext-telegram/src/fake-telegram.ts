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
  /** Its colour (`style`), when the bot gave one. */
  style?: string;
}

/** What people do with a message besides writing it. */
export interface SaidOptions {
  fromId?: number;
  /** The message it replies to. */
  replyTo?: number;
  /** What that message says, when a person wrote or forwarded it; the bot's own go without. */
  repliedText?: string;
  /** The part of it the person marked to quote. */
  quote?: string;
  /** Whether it was forwarded from somebody else. */
  forwarded?: boolean;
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
  /** The entities that mark the text up, as the bot sent them. */
  entities: unknown[];
  /** The message it replies to (`reply_parameters`), or null. */
  replyTo: number | null;
  /** Whether it asks for a reply (`force_reply`), and only from the people it names (`selective`). */
  forceReply: { selective: boolean } | null;
  /** When it was sent, in Unix seconds. */
  date: number;
  /** The file of a photo (`sendPhoto`), whose caption is then the `text`. */
  photo?: Uint8Array;
}

interface EditedMessage {
  chatId: number;
  messageId: number;
  text: string;
  buttons: SentButton[];
  rows: SentButton[][];
  entities: unknown[];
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
      const { text, callback_data, style } = button as {
        text: string;
        callback_data: string;
        style?: string;
      };
      return { text, data: callback_data, ...(style === undefined ? {} : { style }) };
    }),
  );
}

/** The buttons of an `inline_keyboard` reply markup, flat. */
function buttonsOf(markup: unknown): SentButton[] {
  return rowsOf(markup).flat();
}

/** The fields of a message that say what it replies to and that it was forwarded. */
function besides(chatId: number, options: SaidOptions): Record<string, unknown> {
  const { replyTo, repliedText, quote, forwarded } = options;
  const date = 1_790_000_000;
  const isBot = repliedText === undefined;
  return {
    ...(replyTo === undefined
      ? {}
      : {
          reply_to_message: {
            message_id: replyTo,
            date,
            chat: { id: chatId },
            from: { id: isBot ? 1 : chatId, is_bot: isBot, first_name: 'Cat' },
            ...(repliedText === undefined ? {} : { text: repliedText }),
          },
        }),
    ...(quote === undefined ? {} : { quote: { text: quote, position: 0, is_manual: true } }),
    ...(forwarded === true
      ? { forward_origin: { type: 'hidden_user', sender_user_name: 'A cat', date } }
      : {}),
  };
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
  /** The files people sent, by the path `getFile` gives; a photo's is its id and `.jpg`. */
  readonly files = new Map<string, Uint8Array>();
  /** `setMyCommands` and `deleteMyCommands` calls, in order. */
  readonly menus: Array<{
    method: string;
    scope: unknown;
    languageCode: string | null;
    commands: Array<{ command: string; description: string }>;
  }> = [];
  /** The chats a `sendChatAction` was sent to, in order. */
  readonly actions: Array<{ chatId: number; action: string }> = [];
  /** Messages that cannot be edited, by message id, with the Bot API's description of why. */
  readonly uneditable = new Map<number, string>();
  /** Edits refused because the message was in `uneditable`. */
  readonly failedEdits: Array<{ chatId: number; messageId: number }> = [];
  readonly blocked = new Set<number>();
  /** How many of the next `sendPhoto` calls are refused, as Telegram refuses a file it cannot read. */
  refusePhotos = 0;
  /** `pinChatMessage` and `unpinChatMessage` calls, in order. */
  readonly pins: Array<{ method: string; chatId: number; messageId: number; silent: boolean }> = [];
  /** The message each chat has pinned last, by chat id. */
  readonly pinned = new Map<number, number>();
  /** Chats where the bot may not pin: a pin there is refused as Telegram refuses it. */
  readonly cannotPin = new Set<number>();
  /** The clock of the messages' dates, in ms. */
  now: () => number = () => 1_790_000_000_000;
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
      const path = /^\/file\/bot[^/]+\/(.+)$/.exec(request.url ?? '')?.[1];
      if (path !== undefined) {
        const file = fake.files.get(path);
        response.writeHead(file === undefined ? 404 : 200);
        response.end(file);
        return;
      }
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
   * bot_command entity and mentions of the bot (`@cat_bot`) a mention entity, like real Telegram. In
   * a group `fromId` is who wrote it; `replyTo` is the
   * message it replies to.
   */
  say(
    chatId: number,
    text: string,
    languageCode = 'en',
    chatType: 'private' | 'group' = 'private',
    options: SaidOptions = {},
  ): void {
    const command = text.startsWith('/') ? (text.split(' ')[0] ?? text) : null;
    const mentions = [...text.matchAll(/(?<![\w/])@cat_bot\b/gi)].map(({ index, 0: name }) => ({
      offset: index,
      length: name.length,
      type: 'mention',
    }));
    const entities = [
      ...(command === null ? [] : [{ offset: 0, length: command.length, type: 'bot_command' }]),
      ...mentions,
    ];
    this.#push(
      chatId,
      languageCode,
      chatType,
      {
        text,
        ...(entities.length === 0 ? {} : { entities }),
        ...besides(chatId, options),
      },
      'message',
      options.fromId,
    );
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
    options: {
      caption?: string;
      chatType?: ChatType;
      fromId?: number;
      replyTo?: number;
      forwarded?: boolean;
      /** The album the message is a part of. */
      album?: string;
    } = {},
  ): void {
    const { caption, chatType = 'private', fromId, album } = options;
    const file = { file_id: `${kind}-file`, file_unique_id: `${kind}-unique` };
    const media = {
      photo: {
        photo: [90, 1280, 2560].map((width) => ({
          file_id: `photo-${width}`,
          file_unique_id: `photo-${width}-unique`,
          width,
          height: width * 0.75,
        })),
      },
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
    this.#push(
      chatId,
      'en',
      chatType,
      {
        ...media,
        ...(caption === undefined ? {} : { caption }),
        ...(command === null
          ? {}
          : { caption_entities: [{ offset: 0, length: command.length, type: 'bot_command' }] }),
        ...(album === undefined ? {} : { media_group_id: album }),
        ...besides(chatId, options),
      },
      'message',
      fromId,
    );
  }

  #push(
    chatId: number,
    languageCode: string,
    chatType: ChatType,
    content: Record<string, unknown>,
    kind: 'message' | 'edited_message' = 'message',
    fromId?: number,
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
              id: fromId ?? (chatType === 'private' ? chatId : 1),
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

  /** What a message shows now: its last edit, or as it was sent. */
  #shown(chatId: number, messageId: number): EditedMessage | undefined {
    return (
      this.edits.findLast((e) => e.chatId === chatId && e.messageId === messageId) ??
      this.sent.find((m) => m.chatId === chatId && m.messageId === messageId)
    );
  }

  /** A message the bot sent, as the Bot API returns it: its text, entities and sender. */
  #messageOf(chatId: number, messageId: number): Record<string, unknown> {
    const shown = this.#shown(chatId, messageId);
    const sent = this.sent.find((m) => m.chatId === chatId && m.messageId === messageId);
    return {
      message_id: messageId,
      date: sent?.date ?? Math.floor(this.now() / 1000),
      chat:
        chatId < 0
          ? { id: chatId, type: 'group', title: 'Cat café' }
          : { id: chatId, type: 'private' },
      from: { id: 1, is_bot: true, first_name: 'Cat bot', username: 'cat_bot' },
      text: shown?.text ?? '',
      ...((shown?.entities.length ?? 0) === 0 ? {} : { entities: shown?.entities }),
      ...(sent?.replyTo == null ? {} : { reply_to_message: { message_id: sent.replyTo } }),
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

  /** A photo sent as a file: a form with the file under the name its `photo` field attaches. */
  async #photo(form: FormData): Promise<unknown> {
    const attached = String(form.get('photo')).replace(/^attach:\/\//, '');
    const chatId = Number(form.get('chat_id'));
    const messageId = this.sent.length + 1;
    const under = JSON.parse(String(form.get('reply_parameters') ?? 'null')) as {
      message_id: number;
    } | null;
    this.sent.push({
      chatId,
      messageId,
      text: String(form.get('caption') ?? ''),
      buttons: [],
      rows: [],
      silent: form.get('disable_notification') === 'true',
      entities: [],
      replyTo: under?.message_id ?? null,
      forceReply: null,
      date: Math.floor(this.now() / 1000),
      photo: new Uint8Array(await (form.get(attached) as File).arrayBuffer()),
    });
    return { ok: true, result: this.#messageOf(chatId, messageId) };
  }

  async #handle(request: IncomingMessage): Promise<unknown> {
    const method = (request.url ?? '').split('/').at(-1) ?? '';
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const type = request.headers['content-type'] ?? '';
    if (method === 'sendPhoto') {
      if (this.refusePhotos > 0) {
        this.refusePhotos -= 1;
        return { ok: false, error_code: 400, description: 'Bad Request: IMAGE_PROCESS_FAILED' };
      }
      const form = await new Response(body, { headers: { 'content-type': type } }).formData();
      return this.#photo(form);
    }
    const raw = body.toString('utf8');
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
        const replyTo = (params.reply_parameters as { message_id?: number } | undefined)
          ?.message_id;
        this.sent.push({
          chatId,
          messageId,
          text: String(params.text),
          buttons: buttonsOf(params.reply_markup),
          rows: rowsOf(params.reply_markup),
          silent: params.disable_notification === true,
          entities: (params.entities as unknown[] | undefined) ?? [],
          replyTo: replyTo ?? null,
          forceReply: forceReplyOf(params.reply_markup),
          date: Math.floor(this.now() / 1000),
        });
        return { ok: true, result: this.#messageOf(chatId, messageId) };
      }
      case 'editMessageText': {
        const chatId = Number(params.chat_id);
        const messageId = Number(params.message_id);
        const refusal = this.uneditable.get(messageId);
        if (refusal !== undefined) {
          this.failedEdits.push({ chatId, messageId });
          return { ok: false, error_code: 400, description: refusal };
        }
        const edit = {
          chatId,
          messageId,
          text: String(params.text),
          buttons: buttonsOf(params.reply_markup),
          rows: rowsOf(params.reply_markup),
          entities: (params.entities as unknown[] | undefined) ?? [],
        };
        const shown = this.#shown(chatId, messageId);
        if (
          shown !== undefined &&
          shown.text === edit.text &&
          JSON.stringify(shown.entities) === JSON.stringify(edit.entities) &&
          JSON.stringify(shown.rows) === JSON.stringify(edit.rows)
        ) {
          return {
            ok: false,
            error_code: 400,
            description:
              'Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message',
          };
        }
        this.edits.push(edit);
        return { ok: true, result: this.#messageOf(chatId, messageId) };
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
          entities: last?.entities ?? [],
        });
        return { ok: true, result: true };
      }
      case 'pinChatMessage':
      case 'unpinChatMessage': {
        const chatId = Number(params.chat_id);
        const messageId = Number(params.message_id);
        if (this.cannotPin.has(chatId)) {
          return {
            ok: false,
            error_code: 400,
            description: 'Bad Request: not enough rights to manage pinned messages in the chat',
          };
        }
        this.pins.push({ method, chatId, messageId, silent: params.disable_notification === true });
        if (method === 'pinChatMessage') this.pinned.set(chatId, messageId);
        else if (this.pinned.get(chatId) === messageId) this.pinned.delete(chatId);
        return { ok: true, result: true };
      }
      case 'getChat': {
        const chatId = Number(params.chat_id);
        const pinned = this.pinned.get(chatId);
        return {
          ok: true,
          result: {
            id: chatId,
            type: chatId < 0 ? 'group' : 'private',
            ...(chatId < 0 ? { title: 'Cat café' } : { first_name: 'Cat' }),
            accent_color_id: 0,
            max_reaction_count: 11,
            accepted_gift_types: {},
            ...(pinned === undefined ? {} : { pinned_message: this.#messageOf(chatId, pinned) }),
          },
        };
      }
      case 'getFile': {
        const id = String(params.file_id);
        return {
          ok: true,
          result: { file_id: id, file_unique_id: `${id}-unique`, file_path: `${id}.jpg` },
        };
      }
      case 'sendChatAction':
        this.actions.push({ chatId: Number(params.chat_id), action: String(params.action) });
        return { ok: true, result: true };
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

/** Whether a reply markup asks for a reply, and of whom. */
function forceReplyOf(markup: unknown): { selective: boolean } | null {
  const parsed = (typeof markup === 'string' ? JSON.parse(markup) : markup) as
    | { force_reply?: boolean; selective?: boolean }
    | undefined;
  return parsed?.force_reply === true ? { selective: parsed.selective === true } : null;
}
