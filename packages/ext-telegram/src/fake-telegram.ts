import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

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
    this.#updates.push({
      update_id: this.#nextUpdate++,
      message: {
        message_id: this.#nextUpdate,
        date: 1_790_000_000,
        chat:
          chatType === 'private'
            ? { id: chatId, type: 'private' }
            : { id: chatId, type: 'group', title: 'Cat café' },
        from: {
          id: chatType === 'private' ? chatId : 1,
          is_bot: false,
          first_name: 'Cat',
          language_code: languageCode,
        },
        text,
        ...(command === null
          ? {}
          : { entities: [{ offset: 0, length: command.length, type: 'bot_command' }] }),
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
