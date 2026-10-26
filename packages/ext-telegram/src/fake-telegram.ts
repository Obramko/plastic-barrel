import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Messages without text that tests can send to the bot. */
export type MediaKind = 'photo' | 'sticker' | 'voice' | 'video' | 'document';

/** Where a queued message comes from; a channel's messages arrive as channel posts. */
export type ChatType = 'private' | 'group' | 'channel';

interface SentMessage {
  chatId: number;
  text: string;
}

/**
 * A minimal Telegram Bot API for tests: long polling with queued updates, `sendMessage` recorded,
 * and switches for blocked chats and rate limits. Point grammY at it with `client.apiRoot`.
 */
export class FakeTelegram {
  readonly sent: SentMessage[] = [];
  readonly blocked = new Set<number>();
  /** When set, polling answers 409 as if another instance polled with the same token. */
  pollConflict = false;
  #rateLimitOnce = new Set<number>();
  #updates: unknown[] = [];
  #nextUpdate = 1;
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
        this.sent.push({ chatId, text: String(params.text) });
        return {
          ok: true,
          result: {
            message_id: this.sent.length,
            date: 1_790_000_000,
            chat: { id: chatId, type: 'private' },
          },
        };
      }
      default:
        return { ok: true, result: true };
    }
  }
}
