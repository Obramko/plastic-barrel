import { randomUUID } from 'node:crypto';
import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { ChatMessage } from './chat-types.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** A short-lived token for the Chat API, as `POST /api/channel-credentials/{channel}` gives it. */
export interface AccessToken {
  accessToken: string;
  expiresAt: string;
}

/**
 * Asks the core for a Chat API token (Google spec 6.4); the service account key stays in the core.
 * The error of a refusal names the status and the code, never a token.
 */
export function credentialsOf(client: Client): () => Promise<AccessToken> {
  return async () => {
    const { data, error, response } = await client.POST('/api/channel-credentials/{channel}', {
      params: { path: { channel: 'google-chat' } },
    });
    if (data !== undefined) return data;
    throw new Error(
      `the server gave no Google Chat token (${response.status}${
        error?.code === undefined ? '' : ` ${error.code}`
      })`,
    );
  };
}

/**
 * The current Chat API token, fetched when needed and kept until `marginMs` before it expires.
 * Callers that ask at the same time share one fetch.
 */
export class AccessTokens {
  readonly #fetch: () => Promise<AccessToken>;
  readonly #clock: Clock;
  readonly #marginMs: number;
  #current: { token: string; renewAt: number } | null = null;
  #fetching: Promise<string> | null = null;

  constructor(fetch: () => Promise<AccessToken>, clock: Clock, marginMs = 60_000) {
    this.#fetch = fetch;
    this.#clock = clock;
    this.#marginMs = marginMs;
  }

  get(): Promise<string> {
    const current = this.#current;
    if (current !== null && this.#clock.now().getTime() < current.renewAt) {
      return Promise.resolve(current.token);
    }
    this.#fetching ??= (async () => {
      try {
        const { accessToken, expiresAt } = await this.#fetch();
        this.#current = {
          token: accessToken,
          renewAt: Date.parse(expiresAt) - this.#marginMs,
        };
        return accessToken;
      } finally {
        this.#fetching = null;
      }
    })();
    return this.#fetching;
  }

  /** Chat refused the token: the next call fetches another. */
  invalidate(): void {
    this.#current = null;
  }
}

/** Chat refused a request or kept failing. It never carries the token. */
export class ChatApiError extends Error {
  readonly status: number;
  /** Google's status name, such as `NOT_FOUND`; empty when the answer had none. */
  readonly reason: string;

  constructor(what: string, status: number, reason: string) {
    super(`Google Chat answered ${status}${reason === '' ? '' : ` ${reason}`} to ${what}`);
    this.status = status;
    this.reason = reason;
  }
}

export interface ChatApiOptions {
  /** The Chat API's root, `https://chat.googleapis.com` or a fake. */
  root: string;
  tokens: { get(): Promise<string>; invalidate(): void };
  /** The least time between two writes in one space; Chat allows one message a second (spec 1.5). */
  gapMs?: number;
  /** The waits before each retry of a 429, a 5xx or a network failure. */
  backoffMs?: readonly number[];
  /** Tests replace the timer. */
  wait?: (ms: number) => Promise<void>;
}

const GAP_MS = 1_000;
const BACKOFF_MS = [1_000, 2_000, 4_000];

/** Whether a failed answer is worth another try: Google asks to slow down, or failed itself. */
function retriable(status: number): boolean {
  return status === 429 || status >= 500;
}

/** The space a message or a space name belongs to: `spaces/{id}`. */
function spaceOf(name: string): string {
  return name.split('/').slice(0, 2).join('/');
}

/**
 * The Chat REST API (`spaces.messages.create`, `patch`, `delete`) through `fetch`, as the app
 * (`chat.bot`). Writes to one space wait in a queue that keeps Chat's limit of one message a second
 * in a space (Google spec 7.9); spaces do not wait for each other. A 429, a 5xx or a network failure
 * is retried with backoff, longer when Google says how long; a 401 fetches a new token once. A new
 * message gets the bot's own `client-…` id, also sent as the request id, so a retry of a create that
 * went through returns that message instead of posting again.
 */
export class ChatApi {
  readonly #options: ChatApiOptions;
  readonly #wait: (ms: number) => Promise<void>;
  /** The last write in each space, so the next one queues behind it. */
  readonly #queues = new Map<string, { tail: Promise<unknown>; lastAt: number }>();

  constructor(options: ChatApiOptions) {
    this.#options = options;
    this.#wait =
      options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  }

  /**
   * Posts a message to `space` (`spaces/{id}`). `id` is the message's own id (`client-…`, at most 63
   * lowercase letters, digits and hyphens, unique in the space); a new one by default. Chat takes
   * `spaces/{id}/messages/{that id}` in place of the message's own name for later edits. With
   * `reply`, a message whose `thread` names a key or a thread replies in that thread, or starts it
   * when there is none yet (`REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD`); without it, every message
   * starts a thread of its own.
   */
  create(
    space: string,
    message: ChatMessage,
    options: { id?: string; reply?: boolean } = {},
  ): Promise<ChatMessage & { name: string }> {
    const id = options.id ?? `client-${randomUUID()}`;
    const query = new URLSearchParams({ messageId: id, requestId: id });
    if (options.reply === true) {
      query.set('messageReplyOption', 'REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD');
    }
    return this.#queued(space, () =>
      this.#call<ChatMessage & { name: string }>(
        'create a message',
        'POST',
        `/v1/${space}/messages?${query}`,
        message,
      ),
    );
  }

  /**
   * The direct message between the app and the person `user` (`users/{id}`), or null when they
   * have none: the app cannot open one (Google spec 1.7).
   */
  async findDirectMessage(user: string): Promise<string | null> {
    const query = new URLSearchParams({ name: user });
    try {
      const space = await this.#call<{ name: string }>(
        'find a direct message',
        'GET',
        `/v1/spaces:findDirectMessage?${query}`,
      );
      return space.name;
    } catch (error) {
      if (error instanceof ChatApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** A message the app sent, by its name or its own `client-…` id; null when it is gone. */
  async get(name: string): Promise<ChatMessage | null> {
    try {
      return await this.#call<ChatMessage>('read a message', 'GET', `/v1/${name}`);
    } catch (error) {
      if (error instanceof ChatApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** Changes the fields `updateMask` names (such as `text,cardsV2`) of a message the app sent. */
  patch(name: string, message: ChatMessage, updateMask: string): Promise<ChatMessage> {
    const query = new URLSearchParams({ updateMask });
    return this.#queued(spaceOf(name), () =>
      this.#call<ChatMessage>('edit a message', 'PATCH', `/v1/${name}?${query}`, message),
    );
  }

  /** Deletes a message the app sent. */
  async delete(name: string): Promise<void> {
    await this.#queued(spaceOf(name), () =>
      this.#call<unknown>('delete a message', 'DELETE', `/v1/${name}`),
    );
  }

  /** Runs `write` after the writes queued before it in the space, at least `gapMs` after the last. */
  #queued<T>(space: string, write: () => Promise<T>): Promise<T> {
    const gapMs = this.#options.gapMs ?? GAP_MS;
    const queue = this.#queues.get(space) ?? {
      tail: Promise.resolve(),
      lastAt: Number.NEGATIVE_INFINITY,
    };
    const run = queue.tail.then(async () => {
      const since = performance.now() - queue.lastAt;
      if (since < gapMs) await this.#wait(gapMs - since);
      try {
        return await write();
      } finally {
        queue.lastAt = performance.now();
      }
    });
    queue.tail = run.catch(() => undefined);
    this.#queues.set(space, queue);
    return run;
  }

  async #call<T>(what: string, method: string, path: string, body?: unknown): Promise<T> {
    const backoff = this.#options.backoffMs ?? BACKOFF_MS;
    let renewed = false;
    for (let attempt = 0; ; attempt++) {
      const token = await this.#options.tokens.get();
      let response: Response | null = null;
      try {
        response = await fetch(`${this.#options.root}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            ...(body === undefined ? {} : { 'content-type': 'application/json; charset=utf-8' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch (error) {
        // A network failure: retried like a 5xx.
        const delay = backoff[attempt];
        if (delay === undefined) {
          throw new Error(`Google Chat could not be reached to ${what}`, { cause: error });
        }
        await this.#wait(delay);
        continue;
      }
      if (response.ok) return (await response.json()) as T;
      const reason = await response
        .json()
        .then((answer: unknown) => (answer as { error?: { status?: string } }).error?.status ?? '')
        .catch(() => '');
      if (response.status === 401 && !renewed) {
        renewed = true;
        this.#options.tokens.invalidate();
        attempt--;
        continue;
      }
      const delay = backoff[attempt];
      if (!retriable(response.status) || delay === undefined) {
        throw new ChatApiError(what, response.status, reason);
      }
      const asked = Number(response.headers.get('retry-after') ?? '');
      await this.#wait(Number.isFinite(asked) && asked > 0 ? Math.max(delay, asked * 1000) : delay);
    }
  }
}
