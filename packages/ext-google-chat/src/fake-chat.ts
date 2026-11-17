import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatMessage } from './chat-types.ts';

/** A message the fake keeps, as the Chat API would answer with it. */
export interface FakeMessage extends ChatMessage {
  name: string;
}

/** One request the fake received, in order. */
export interface FakeRequest {
  method: string;
  path: string;
  /** The query string, without `?`. */
  query: string;
  /** When it arrived, in ms of `performance.now()`. */
  at: number;
  /** The bearer token it carried, or null. */
  token: string | null;
}

/** The claims of an ID token the fake signs; any of them may be overridden or removed. */
export interface IdClaims {
  iss?: string | undefined;
  aud?: string | undefined;
  email?: string | undefined;
  email_verified?: boolean | undefined;
  iat?: number | undefined;
  exp?: number | undefined;
  sub?: string | undefined;
}

/** The address of Google Chat's own events, as the ID tokens of real events name it. */
const CHAT_EMAIL = 'chat@system.gserviceaccount.com';

/** Base64url of a string or bytes. */
function b64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

/**
 * A local stand-in for Google, for tests and local runs; no test reaches Google. It serves:
 *
 * - the Chat REST API's `spaces.messages.create`, `patch` and `delete` under `/v1/`, keeping the
 *   messages and every request, with failures on demand;
 * - signing certificates at `/oauth2/v1/certs`, in the shape `OAuth2Client.verifyIdToken` reads
 *   them (`{ kid: PEM }`), and ID tokens signed with their key, as Google signs the events it sends
 *   to a Chat app.
 */
export class FakeChat {
  readonly #server: Server;
  readonly #kid = randomUUID();
  readonly #keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  /** Another key the certificates do not list, for tokens that must fail. */
  readonly #strangerKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  /** Answers to give before the real ones, as status and an optional Retry-After in seconds. */
  readonly #failures: Array<{ status: number; retryAfterS?: number }> = [];
  /** Message names by request id, so a repeated create returns the message it made. */
  readonly #byRequest = new Map<string, string>();
  readonly messages = new Map<string, FakeMessage>();
  /** The direct message of each person with the app (`users/…` to `spaces/…`). */
  readonly directMessages = new Map<string, string>();
  /** The thread each key started, by `space|key`. */
  readonly #threads = new Map<string, string>();
  readonly requests: FakeRequest[] = [];
  /** How many times the certificates were fetched. */
  certFetches = 0;

  private constructor(server: Server) {
    this.#server = server;
  }

  /** Starts on `port` of the loopback; any free port by default. */
  static async start(port = 0): Promise<FakeChat> {
    let fake: FakeChat | null = null;
    const server = createServer((request, response) => {
      fake?.handle(request, response).catch(() => {
        response.statusCode = 500;
        response.end();
      });
    });
    fake = new FakeChat(server);
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    return fake;
  }

  /** The root of the fake Chat API, in place of `https://chat.googleapis.com`. */
  get url(): string {
    const { port } = this.#server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  /** Where the certificates are, in place of `https://www.googleapis.com/oauth2/v1/certs`. */
  get certsUrl(): string {
    return `${this.url}/oauth2/v1/certs`;
  }

  /** The next `count` Chat API requests fail with `status`. */
  failNext(status: number, count = 1, retryAfterS?: number): void {
    for (let i = 0; i < count; i++) {
      this.#failures.push(retryAfterS === undefined ? { status } : { status, retryAfterS });
    }
  }

  /** The messages created in `space`, oldest first. */
  messagesIn(space: string): FakeMessage[] {
    return [...this.messages.values()].filter((message) => message.name.startsWith(`${space}/`));
  }

  /**
   * An ID token as Google signs it for a Chat app event: issuer `https://accounts.google.com`,
   * email `chat@system.gserviceaccount.com` and verified, valid for an hour from `issuedAt`.
   * `claims` replaces any of them; a claim set to `undefined` is left out. `signer` `stranger` signs
   * with a key the certificates do not list, `none` leaves the token unsigned.
   */
  signToken(
    audience: string,
    issuedAt: Date,
    claims: IdClaims = {},
    signer: 'google' | 'stranger' | 'none' = 'google',
  ): string {
    const now = Math.floor(issuedAt.getTime() / 1000);
    const payload: Record<string, unknown> = {
      iss: 'https://accounts.google.com',
      aud: audience,
      email: CHAT_EMAIL,
      email_verified: true,
      sub: '111111111111111111111',
      iat: now,
      exp: now + 3600,
    };
    for (const [key, value] of Object.entries(claims)) {
      if (value === undefined) delete payload[key];
      else payload[key] = value;
    }
    const header = { alg: signer === 'none' ? 'none' : 'RS256', kid: this.#kid, typ: 'JWT' };
    const signed = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
    if (signer === 'none') return `${signed}.`;
    const key = signer === 'google' ? this.#keys.privateKey : this.#strangerKeys.privateKey;
    const signature = createSign('RSA-SHA256').update(signed).sign(key);
    return `${signed}.${b64url(signature)}`;
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  /**
   * The thread a new message lands in: the one its key or name names when it replies, else a new
   * one, as Chat does in a space with threads.
   */
  #threadOf(space: string, body: ChatMessage, url: URL): { name: string; threadKey?: string } {
    const replies = url.searchParams.get('messageReplyOption') !== null;
    const key = body.thread?.threadKey;
    if (replies && body.thread?.name !== undefined) return { name: body.thread.name };
    if (key !== undefined) {
      const known = this.#threads.get(`${space}|${key}`);
      if (replies && known !== undefined) return { name: known, threadKey: key };
      const name = `${space}/threads/${randomUUID()}`;
      this.#threads.set(`${space}|${key}`, name);
      return { name, threadKey: key };
    }
    return { name: `${space}/threads/${randomUUID()}` };
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://fake');
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...headers });
      response.end(JSON.stringify(body));
    };
    if (url.pathname === '/oauth2/v1/certs') {
      this.certFetches++;
      const pem = this.#keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
      send(200, { [this.#kid]: pem }, { 'cache-control': 'public, max-age=3600' });
      return;
    }
    const authorization = request.headers.authorization ?? '';
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : null;
    this.requests.push({
      method: request.method ?? '',
      path: url.pathname,
      query: url.search.slice(1),
      at: performance.now(),
      token,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString();
    const body = (raw === '' ? {} : JSON.parse(raw)) as ChatMessage;
    if (token === null) {
      send(401, { error: { code: 401, status: 'UNAUTHENTICATED', message: 'No credentials' } });
      return;
    }
    const failure = this.#failures.shift();
    if (failure !== undefined) {
      send(
        failure.status,
        { error: { code: failure.status, status: 'FAILED', message: 'Failing on purpose' } },
        failure.retryAfterS === undefined ? {} : { 'retry-after': String(failure.retryAfterS) },
      );
      return;
    }
    if (url.pathname === '/v1/spaces:findDirectMessage' && request.method === 'GET') {
      const space = this.directMessages.get(url.searchParams.get('name') ?? '');
      if (space === undefined) {
        send(404, { error: { code: 404, status: 'NOT_FOUND', message: 'No direct message' } });
        return;
      }
      send(200, { name: space, spaceType: 'DIRECT_MESSAGE', singleUserBotDm: true });
      return;
    }
    const create = /^\/v1\/(spaces\/[^/]+)\/messages$/.exec(url.pathname);
    if (create !== null && request.method === 'POST') {
      const space = create[1] ?? '';
      const requestId = url.searchParams.get('requestId');
      const known = requestId === null ? undefined : this.#byRequest.get(`${space}|${requestId}`);
      if (known !== undefined) {
        const message = this.messages.get(known);
        if (message === undefined) {
          send(409, { error: { code: 409, status: 'ALREADY_EXISTS', message: 'Exists' } });
        } else {
          send(200, message);
        }
        return;
      }
      const name = `${space}/messages/${url.searchParams.get('messageId') ?? randomUUID()}`;
      if (this.messages.has(name)) {
        send(409, { error: { code: 409, status: 'ALREADY_EXISTS', message: 'Exists' } });
        return;
      }
      const message: FakeMessage = { ...body, name, thread: this.#threadOf(space, body, url) };
      this.messages.set(name, message);
      if (requestId !== null) this.#byRequest.set(`${space}|${requestId}`, name);
      send(200, message);
      return;
    }
    const one = /^\/v1\/(spaces\/[^/]+\/messages\/[^/]+)$/.exec(url.pathname);
    const name = one?.[1];
    if (name !== undefined && request.method === 'GET') {
      const message = this.messages.get(name);
      if (message === undefined) {
        send(404, { error: { code: 404, status: 'NOT_FOUND', message: 'No such message' } });
        return;
      }
      send(200, message);
      return;
    }
    if (name !== undefined && request.method === 'PATCH') {
      const message = this.messages.get(name);
      if (message === undefined) {
        send(404, { error: { code: 404, status: 'NOT_FOUND', message: 'No such message' } });
        return;
      }
      const mask = (url.searchParams.get('updateMask') ?? '').split(',');
      const updated: FakeMessage = { ...message };
      for (const field of mask as Array<keyof ChatMessage>) {
        if (body[field] === undefined) delete updated[field];
        else Object.assign(updated, { [field]: body[field] });
      }
      this.messages.set(name, updated);
      send(200, updated);
      return;
    }
    if (name !== undefined && request.method === 'DELETE') {
      if (!this.messages.delete(name)) {
        send(404, { error: { code: 404, status: 'NOT_FOUND', message: 'No such message' } });
        return;
      }
      send(200, {});
      return;
    }
    send(404, { error: { code: 404, status: 'NOT_FOUND', message: 'Unknown path' } });
  }
}
