import { FakeClock } from '@plastic-barrel/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccessTokens, ChatApi, ChatApiError } from './chat-api.ts';
import { FakeChat } from './fake-chat.ts';

let chat: FakeChat;

beforeAll(async () => {
  chat = await FakeChat.start();
});

afterAll(async () => {
  await chat?.stop();
});

beforeEach(() => {
  chat.requests.length = 0;
  chat.messages.clear();
});

/** Tokens that count how often they were fetched and invalidated. */
function tokens() {
  let fetched = 0;
  let invalidated = 0;
  return {
    get: async () => `ya29.test-token-${fetched === invalidated ? ++fetched : fetched}`,
    invalidate: () => {
      invalidated++;
    },
    counts: () => ({ fetched, invalidated }),
  };
}

function api(options: Partial<ConstructorParameters<typeof ChatApi>[0]> = {}) {
  return new ChatApi({
    root: chat.url,
    tokens: tokens(),
    gapMs: 0,
    backoffMs: [5, 10, 20],
    ...options,
  });
}

describe('ChatApi', () => {
  it('creates a message with its own client- id, so a retry cannot post twice', async () => {
    const created = await api().create('spaces/AAAAcat', { text: 'Luna finished.' });
    expect(created.name).toMatch(/^spaces\/AAAAcat\/messages\/client-[0-9a-f-]{36}$/);
    expect(created.text).toBe('Luna finished.');
    const [request] = chat.requests;
    expect(request?.method).toBe('POST');
    expect(request?.path).toBe('/v1/spaces/AAAAcat/messages');
    const query = new URLSearchParams(request?.query);
    expect(query.get('messageId')).toBe(created.name.split('/').at(-1));
    expect(query.get('requestId')).toBe(query.get('messageId'));
    expect(request?.token).toBe('ya29.test-token-1');
  });

  it('patches the fields named and deletes', async () => {
    const chatApi = api();
    const created = await chatApi.create('spaces/AAAAcat', { text: 'Mittens ran out.' });
    const patched = await chatApi.patch(created.name, { text: 'Mittens ran out. ✓' }, 'text');
    expect(patched.text).toBe('Mittens ran out. ✓');
    expect(chat.requests.at(-1)?.query).toBe('updateMask=text');
    await chatApi.delete(created.name);
    expect(chat.messages.has(created.name)).toBe(false);
  });

  it('starts a thread by its key and replies in it', async () => {
    const chatApi = api();
    const head = await chatApi.create(
      'spaces/AAAAcat',
      { text: 'Monday', thread: { threadKey: 'pb-day-2026-11-17' } },
      { id: 'client-pb-day-2026-11-17', reply: true },
    );
    expect(head.name).toBe('spaces/AAAAcat/messages/client-pb-day-2026-11-17');
    const query = new URLSearchParams(chat.requests[0]?.query);
    expect(query.get('messageReplyOption')).toBe('REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD');
    const reply = await chatApi.create(
      'spaces/AAAAcat',
      { text: 'Time to go', thread: { threadKey: 'pb-day-2026-11-17' } },
      { reply: true },
    );
    expect(reply.thread?.name).toBe(head.thread?.name);
    const other = await chatApi.create('spaces/AAAAcat', { text: 'Elsewhere' });
    expect(other.thread?.name).not.toBe(head.thread?.name);
  });

  it('reads a message back by its own id, or says it is gone', async () => {
    const chatApi = api();
    await chatApi.create('spaces/AAAAcat', { text: 'Monday' }, { id: 'client-pb-day-2026-11-16' });
    expect((await chatApi.get('spaces/AAAAcat/messages/client-pb-day-2026-11-16'))?.text).toBe(
      'Monday',
    );
    expect(await chatApi.get('spaces/AAAAcat/messages/client-gone')).toBeNull();
  });

  it('finds the direct message with a person, or says there is none', async () => {
    chat.directMessages.set('users/1001', 'spaces/AAAAginger');
    const chatApi = api();
    expect(await chatApi.findDirectMessage('users/1001')).toBe('spaces/AAAAginger');
    expect(await chatApi.findDirectMessage('users/1002')).toBeNull();
    const query = new URLSearchParams(chat.requests[0]?.query);
    expect(chat.requests[0]?.path).toBe('/v1/spaces:findDirectMessage');
    expect(query.get('name')).toBe('users/1001');
  });

  it('sends at most one message a second per space, and spaces do not wait for each other', async () => {
    const chatApi = api({ gapMs: 150 });
    await Promise.all([
      chatApi.create('spaces/AAAAone', { text: '1' }),
      chatApi.create('spaces/AAAAone', { text: '2' }),
      chatApi.create('spaces/AAAAone', { text: '3' }),
      chatApi.create('spaces/AAAAtwo', { text: 'a' }),
    ]);
    const one = chat.requests.filter((request) => request.path.includes('AAAAone'));
    const two = chat.requests.filter((request) => request.path.includes('AAAAtwo'));
    expect(chat.messagesIn('spaces/AAAAone').map((message) => message.text)).toEqual([
      '1',
      '2',
      '3',
    ]);
    for (let i = 1; i < one.length; i++) {
      expect((one[i]?.at ?? 0) - (one[i - 1]?.at ?? 0)).toBeGreaterThanOrEqual(140);
    }
    expect((two[0]?.at ?? 0) - (one[0]?.at ?? 0)).toBeLessThan(100);
  });

  it('retries a 429 and a 5xx with the same ids and posts once', async () => {
    const waits: number[] = [];
    const chatApi = api({
      wait: async (ms) => {
        waits.push(ms);
      },
    });
    chat.failNext(503);
    chat.failNext(429, 1, 2);
    const created = await chatApi.create('spaces/AAAAcat', { text: 'Tiger: hotend' });
    expect(chat.messagesIn('spaces/AAAAcat')).toHaveLength(1);
    const queries = chat.requests.map((request) => request.query);
    expect(queries).toHaveLength(3);
    expect(new Set(queries).size).toBe(1);
    expect(created.name).toContain('client-');
    // Backoff for the 503, then the 2 seconds the 429 asked for.
    expect(waits).toEqual([5, 2000]);
  });

  it('returns the message a lost answer already created instead of a second one', async () => {
    const chatApi = api();
    const first = await chatApi.create('spaces/AAAAcat', { text: 'once' }, { id: 'client-wand' });
    const again = await chatApi.create('spaces/AAAAcat', { text: 'once' }, { id: 'client-wand' });
    expect(again.name).toBe(first.name);
    expect(chat.messagesIn('spaces/AAAAcat')).toHaveLength(1);
  });

  it('gives up after the last backoff, and does not retry a refusal', async () => {
    const chatApi = api({ wait: async () => {} });
    chat.failNext(500, 4);
    await expect(chatApi.create('spaces/AAAAcat', { text: 'x' })).rejects.toMatchObject({
      status: 500,
    });
    expect(chat.requests).toHaveLength(4);
    chat.requests.length = 0;
    chat.failNext(400);
    const refused = await chatApi.create('spaces/AAAAcat', { text: 'x' }).catch((e) => e);
    expect(refused).toBeInstanceOf(ChatApiError);
    expect(chat.requests).toHaveLength(1);
    expect(String(refused.message)).not.toContain('ya29');
  });

  it('fetches a new token once when Chat refuses the one it has', async () => {
    const source = tokens();
    const chatApi = api({ tokens: source });
    chat.failNext(401);
    await chatApi.create('spaces/AAAAcat', { text: 'x' });
    expect(source.counts()).toEqual({ fetched: 2, invalidated: 1 });
    expect(chat.requests.map((request) => request.token)).toEqual([
      'ya29.test-token-1',
      'ya29.test-token-2',
    ]);
  });
});

describe('AccessTokens', () => {
  it('keeps a token until shortly before it expires, and fetches one at a time', async () => {
    const clock = new FakeClock(new Date('2026-11-17T08:00:00.000Z'));
    let calls = 0;
    const access = new AccessTokens(async () => {
      calls++;
      return {
        accessToken: `ya29.cat-${calls}`,
        expiresAt: new Date(clock.now().getTime() + 3_600_000).toISOString(),
      };
    }, clock);
    const [a, b] = await Promise.all([access.get(), access.get()]);
    expect([a, b]).toEqual(['ya29.cat-1', 'ya29.cat-1']);
    clock.advance(58 * 60_000);
    expect(await access.get()).toBe('ya29.cat-1');
    clock.advance(60_000);
    expect(await access.get()).toBe('ya29.cat-2');
    access.invalidate();
    expect(await access.get()).toBe('ya29.cat-3');
  });

  it('forgets a failed fetch, so the next call tries again', async () => {
    const clock = new FakeClock(new Date('2026-11-17T08:00:00.000Z'));
    let calls = 0;
    const access = new AccessTokens(async () => {
      calls++;
      if (calls === 1) throw new Error('core is napping');
      return { accessToken: 'ya29.cat', expiresAt: '2026-11-17T09:00:00.000Z' };
    }, clock);
    await expect(access.get()).rejects.toThrow(/napping/);
    expect(await access.get()).toBe('ya29.cat');
  });
});
