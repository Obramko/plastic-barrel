import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ChatEvent, ChatMessage } from './chat-types.ts';
import { FakeChat } from './fake-chat.ts';
import { type EventServer, startEventServer } from './server.ts';
import { EventVerifier } from './verify.ts';

const AUDIENCE = 'https://farm.catfarm.example/ext/google-chat/events';

let google: FakeChat;
let server: EventServer | null = null;

beforeAll(async () => {
  google = await FakeChat.start();
});

afterEach(async () => {
  await server?.stop();
  server = null;
});

afterAll(async () => {
  await google?.stop();
});

const message = (text: string): ChatEvent => ({
  type: 'MESSAGE',
  eventTime: '2026-11-17T08:00:00.000Z',
  user: { name: 'users/101', displayName: 'Whiskers', type: 'HUMAN' },
  space: { name: 'spaces/AAAAwhiskers', spaceType: 'DIRECT_MESSAGE', singleUserBotDm: true },
  message: { text, argumentText: text },
});

interface Started {
  url: string;
  logs: string[];
  events: ChatEvent[];
  verified: number;
}

async function start(
  handle: (event: ChatEvent) => Promise<ChatMessage | null>,
  answerWithinMs = 25_000,
): Promise<Started> {
  const started: Started = { url: '', logs: [], events: [], verified: 0 };
  server = await startEventServer({
    port: 0,
    host: '127.0.0.1',
    verifier: new EventVerifier({ certsUrl: google.certsUrl }),
    audience: async () => AUDIENCE,
    handle: (event) => {
      started.events.push(event);
      return handle(event);
    },
    onVerified: () => {
      started.verified++;
    },
    answerWithinMs,
    log: (line, error) =>
      started.logs.push(error instanceof Error ? `${line}: ${error.message}` : line),
  });
  started.url = `http://127.0.0.1:${server.port}/ext/google-chat/events`;
  return started;
}

function post(url: string, token: string | null, body: unknown): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('the events endpoint', () => {
  it('passes a verified event to the handler and answers with its message', async () => {
    const started = await start(async (event) => ({
      text: `Meow, ${event.user?.displayName}`,
    }));
    const answer = await post(
      started.url,
      google.signToken(AUDIENCE, new Date()),
      message('hello'),
    );
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ text: 'Meow, Whiskers' });
    expect(started.events.map((event) => event.message?.text)).toEqual(['hello']);
    expect(started.verified).toBe(1);
  });

  it('answers an empty message when the handler has nothing to say', async () => {
    const { url } = await start(async () => null);
    const answer = await post(url, google.signToken(AUDIENCE, new Date()), message('hello'));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({});
  });

  it('refuses a request Google did not sign, logs why and never the token', async () => {
    const { url, logs, events } = await start(async () => ({ text: 'no' }));
    const forged = google.signToken(AUDIENCE, new Date(), {}, 'stranger');
    const wrong = google.signToken('https://cats.example/ext/google-chat/events', new Date());
    for (const token of [null, forged, wrong]) {
      const answer = await post(url, token, message('hello'));
      expect(answer.status).toBe(401);
    }
    expect(events).toEqual([]);
    expect(logs).toHaveLength(3);
    for (const line of logs) {
      expect(line).toMatch(/refused an event/);
      expect(line).not.toContain(forged);
      expect(line).not.toContain(forged.split('.')[1] ?? '');
      expect(line).not.toContain(wrong.split('.')[2] ?? '');
    }
  });

  it('answers an empty message in time and lets slow work finish afterwards', async () => {
    let finished = false;
    const { url } = await start(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      finished = true;
      return { text: 'too late' };
    }, 20);
    const answer = await post(url, google.signToken(AUDIENCE, new Date()), message('hello'));
    expect(await answer.json()).toEqual({});
    expect(finished).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(finished).toBe(true);
    await server?.stop();
  });

  it('stops with its last answer, though the client keeps the connection open', async () => {
    const asked = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<ChatMessage>();
    const { url } = await start(() => {
      asked.resolve();
      return reply.promise;
    });
    const answer = post(url, google.signToken(AUDIENCE, new Date()), message('hello'));
    await asked.promise;
    const stopped = server?.stop().then(() => 'stopped');
    reply.resolve({ text: 'Meow' });
    expect(await (await answer).json()).toEqual({ text: 'Meow' });
    const late = new Promise((resolve) => setTimeout(() => resolve('still open'), 3_000));
    expect(await Promise.race([stopped, late])).toBe('stopped');
  });

  it('answers 400 to a body that is not an event, and 404 elsewhere', async () => {
    const { url } = await start(async () => null);
    const token = google.signToken(AUDIENCE, new Date());
    expect((await post(url, token, '{not json')).status).toBe(400);
    expect((await post(url, token, { hello: 'cat' })).status).toBe(400);
    expect((await post(url.replace('/events', '/other'), token, message('x'))).status).toBe(404);
    expect((await fetch(url)).status).toBe(405);
  });

  it('logs a handler that fails and still answers', async () => {
    const { url, logs } = await start(async () => {
      throw new Error('the laser mouse ran away');
    });
    const answer = await post(url, google.signToken(AUDIENCE, new Date()), message('hello'));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({});
    expect(logs.join('\n')).toMatch(/the laser mouse ran away/);
  });
});
