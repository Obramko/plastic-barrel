import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatEvent, ChatMessage } from './chat-types.ts';
import { EVENTS_PATH } from './config.ts';
import type { Verdict } from './verify.ts';

/** Google waits 30 seconds for an answer (Google spec 1.3); the rest of the work goes on after it. */
const ANSWER_WITHIN_MS = 25_000;
/** Chat's events are small; a bigger body is not one of them. */
const MAX_BODY_BYTES = 1_000_000;

export interface EventServerOptions {
  port: number;
  /** Where to listen; every address by default, as inside the compose network. */
  host?: string;
  verifier: {
    verify(authorization: string | undefined, audience: string | null): Promise<Verdict>;
  };
  /** The events address, which the ID tokens must name as audience; null while unknown. */
  audience: () => Promise<string | null>;
  /**
   * Handles a verified event and resolves to the synchronous answer, or null for none. Work that
   * takes longer than `answerWithinMs` goes on after an empty answer; anything it has to say then
   * goes out through the Chat API.
   */
  handle: (event: ChatEvent) => Promise<ChatMessage | null>;
  /** Called for each request that passed verification, as the bot's sign of life (Google spec 6.5). */
  onVerified?: () => void;
  answerWithinMs?: number;
  log: (line: string, error?: unknown) => void;
}

export interface EventServer {
  /** The port it listens on, which tells the port 0 picked. */
  port: number;
  /** Stops taking requests and waits for the work in flight. */
  stop(): Promise<void>;
}

async function readBody(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseEvent(body: string): ChatEvent | null {
  try {
    const event = JSON.parse(body) as unknown;
    if (typeof event !== 'object' || event === null) return null;
    const type = (event as { type?: unknown }).type;
    return typeof type === 'string' ? (event as ChatEvent) : null;
  } catch {
    return null;
  }
}

/**
 * The HTTP endpoint Google Chat sends the app's events to (Google spec 7.2, 7.3), on
 * `/ext/google-chat/events` with `node:http`. Every request is verified before anything else: a
 * request that fails gets 401 and a log line that says why, never the token. A verified event goes
 * to `handle`, and its answer goes back as the synchronous reply when it comes in time; otherwise
 * the reply is empty and the handler finishes on its own.
 */
export async function startEventServer(options: EventServerOptions): Promise<EventServer> {
  const answerWithinMs = options.answerWithinMs ?? ANSWER_WITHIN_MS;
  const working = new Set<Promise<unknown>>();

  const reply = (response: ServerResponse, status: number, body: unknown = {}) => {
    if (response.headersSent) return;
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(body));
  };

  async function serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (path !== EVENTS_PATH) return reply(response, 404, { error: 'not_found' });
    if (request.method !== 'POST') return reply(response, 405, { error: 'method_not_allowed' });
    let audience: string | null;
    try {
      audience = await options.audience();
    } catch (error) {
      options.log('could not read the farm’s public address', error);
      return reply(response, 503, { error: 'unavailable' });
    }
    const verdict = await options.verifier.verify(request.headers.authorization, audience);
    if (!verdict.ok) {
      options.log(`refused an event: ${verdict.reason}`);
      return reply(response, 401, { error: 'unauthorized' });
    }
    options.onVerified?.();
    const body = await readBody(request);
    const event = body === null ? null : parseEvent(body);
    if (event === null) return reply(response, 400, { error: 'not_an_event' });

    const handled = options.handle(event).catch((error: unknown) => {
      options.log(`could not handle a ${event.type} event`, error);
      return null;
    });
    working.add(handled);
    void handled.finally(() => working.delete(handled));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), answerWithinMs);
    });
    const answer = await Promise.race([handled, late]);
    clearTimeout(timer);
    reply(response, 200, answer === 'late' || answer === null ? {} : answer);
  }

  let stopping: Promise<void> | null = null;
  const server = createServer((request, response) => {
    // Google keeps its connections open: one still being answered when the stop began would hold it
    // up until its idle timeout.
    response.once('finish', () => {
      if (stopping !== null) server.closeIdleConnections();
    });
    serve(request, response).catch((error: unknown) => {
      options.log('could not answer a request', error);
      reply(response, 500, { error: 'internal' });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host ?? '0.0.0.0', () => {
      server.off('error', reject);
      resolve();
    });
  });

  return {
    port: (server.address() as AddressInfo).port,
    stop() {
      stopping ??= (async () => {
        const closed = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeIdleConnections();
        await Promise.all(working);
        await closed;
      })();
      return stopping;
    },
  };
}
