import { SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

const KEY = 'sk-catnip-secret-77';
const PLA = { vendor: 'Whisker Works', material: 'PLA' };

let t: TestApp;
let admin: string;
let operator: string;
let spoolman: SimSpoolmanServer;
/** What the fake provider does with the next request. */
let provider: (url: string, body: unknown) => Response | Promise<Response>;
let calls: string[] = [];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init);
  const text = await request.text();
  calls.push(`${request.method} ${request.url}`);
  return Promise.race([
    Promise.resolve(provider(request.url, text === '' ? null : JSON.parse(text))),
    new Promise<never>((_, reject) => {
      if (request.signal.aborted) reject(request.signal.reason);
      request.signal.addEventListener('abort', () => reject(request.signal.reason));
    }),
  ]);
}) as typeof fetch;

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer({
    filaments: [
      { id: 1, name: 'Whiskers Black', ...PLA, colourHex: '141414' },
      { id: 2, name: 'Midnight Mouse', ...PLA, colourHex: '3a3a8a' },
      { id: 3, name: 'Sunny Tabby', ...PLA, colourHex: '141414' },
      { id: 4, name: 'Mitten', ...PLA, colourHex: '141414' },
    ],
    spools: [],
  }).start();
  t = await createTestApp({ aiFetch: fakeFetch, aiLimitMs: 300 });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  await send('POST', '/api/external-services', admin, {
    type: 'spoolman',
    name: 'Shelf Spoolman',
    url: spoolman.url,
  });
  await send('POST', '/api/named-colours', admin, { name: 'Black', hex: '#000000' });
});

beforeEach(() => {
  calls = [];
  provider = () => json(500, {});
});

afterAll(async () => {
  await t?.close();
  await spoolman?.close();
});

function send(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  session: string,
  payload?: Record<string, unknown>,
) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
}

async function addConnection(name: string) {
  const reply = await send('POST', '/api/settings/ai-connections', admin, {
    name,
    preset: 'openrouter',
    model: 'tabby-1',
    acceptsImages: false,
    key: KEY,
  });
  expect(reply.statusCode).toBe(201);
  return reply.json() as { id: string };
}

describe('AI connection settings', () => {
  it('lists presets and keeps the key out of every answer', async () => {
    const presets = await send('GET', '/api/settings/ai-presets', admin);
    expect(presets.json()).toContainEqual(expect.objectContaining({ id: 'kilo', needsKey: false }));

    const created = await addConnection('Tabby (OpenRouter)');
    expect(created).toMatchObject({
      name: 'Tabby (OpenRouter)',
      kind: 'openai',
      baseUrl: 'https://openrouter.ai/api/v1',
      hasKey: true,
    });
    const list = await send('GET', '/api/settings/ai-connections', admin);
    const patched = await send('PATCH', `/api/settings/ai-connections/${created.id}`, admin, {
      model: 'tabby-2',
    });
    for (const reply of [list, patched]) expect(reply.body).not.toContain(KEY);
    expect(patched.json()).toMatchObject({ model: 'tabby-2', hasKey: true });

    const same = await send('POST', '/api/settings/ai-connections', admin, {
      name: 'Tabby (OpenRouter)',
      preset: 'kilo',
      model: 'x',
      acceptsImages: false,
    });
    expect(same.json().code).toBe('ai_connection_name_taken');
    await send('DELETE', `/api/settings/ai-connections/${created.id}`, admin);
  });

  it('needs an address for a preset that takes one', async () => {
    const reply = await send('POST', '/api/settings/ai-connections', admin, {
      name: 'Home cat',
      preset: 'custom',
      model: 'x',
      acceptsImages: false,
    });
    expect(reply.json().code).toBe('ai_address_required');
  });

  it('is for settings managers only', async () => {
    expect((await send('GET', '/api/settings/ai-connections', operator)).statusCode).toBe(403);
  });

  it('checks a connection and lists models with the stored key', async () => {
    const created = await addConnection('Checked cat');
    provider = (url) =>
      url.endsWith('/models')
        ? json(200, { data: [{ id: 'tabby-1' }] })
        : json(200, { choices: [{ message: { content: 'OK' } }] });
    const check = await send('POST', `/api/settings/ai-connections/${created.id}/check`, admin);
    expect(check.json()).toMatchObject({ ok: true, reason: null });
    const models = await send('POST', '/api/settings/ai-models', admin, {
      preset: 'openrouter',
      connectionId: created.id,
    });
    expect(models.json()).toEqual({ models: [{ id: 'tabby-1', acceptsImages: null }] });
    expect(calls).toEqual([
      'POST https://openrouter.ai/api/v1/chat/completions',
      'GET https://openrouter.ai/api/v1/models',
    ]);

    provider = () => json(401, { error: { message: `bad key ${KEY}` } });
    const refused = await send('POST', `/api/settings/ai-connections/${created.id}/check`, admin);
    expect(refused.json()).toMatchObject({ ok: false, reason: 'key_rejected' });
    expect(refused.body).not.toContain(KEY);
    await send('DELETE', `/api/settings/ai-connections/${created.id}`, admin);
    await vi.waitFor(async () => {
      const notices = (await send('GET', '/api/notifications', admin)).json() as Array<
        Record<string, unknown>
      >;
      expect(notices.find((n) => n.reason === created.id)).toMatchObject({
        kind: 'ai_key_rejected',
        closedReason: 'connection_removed',
      });
    });
  });

  it('keeps the date a key is valid until and drops it with a new key', async () => {
    const created = await addConnection('Dated cat');
    const dated = await send('PATCH', `/api/settings/ai-connections/${created.id}`, admin, {
      key: 'sk-next',
      keyValidUntil: '2027-03-21',
    });
    expect(dated.json()).toMatchObject({ keyValidUntil: '2027-03-21', keyRejectedAt: null });
    const wrong = await send('PATCH', `/api/settings/ai-connections/${created.id}`, admin, {
      keyValidUntil: '2027-02-30',
    });
    expect(wrong.statusCode).toBe(400);
    const undated = await send('PATCH', `/api/settings/ai-connections/${created.id}`, admin, {
      key: 'sk-after',
    });
    expect(undated.json()).toMatchObject({ keyValidUntil: null });
    await send('DELETE', `/api/settings/ai-connections/${created.id}`, admin);
  });

  it('tells the settings managers in the app when a check finds the key rejected', async () => {
    const created = await addConnection('Rejected cat');
    provider = () => json(401, { error: { message: 'no such key' } });
    await send('POST', `/api/settings/ai-connections/${created.id}/check`, admin);
    const listed = await send('GET', '/api/settings/ai-connections', admin);
    expect(listed.json()).toContainEqual(
      expect.objectContaining({ id: created.id, keyRejectedAt: expect.any(String) }),
    );
    const notices = async (session: string) =>
      (
        (await send('GET', '/api/notifications', session)).json() as Array<Record<string, unknown>>
      ).filter((n) => n.kind === 'ai_key_rejected' && n.reason === created.id);
    expect(await notices(admin)).toEqual([
      expect.objectContaining({ reason: created.id, printerName: 'Rejected cat', closedAt: null }),
    ]);
    expect(await notices(operator)).toEqual([]);
    provider = () => json(200, { choices: [{ message: { content: 'OK' } }] });
    await send('POST', `/api/settings/ai-connections/${created.id}/check`, admin);
    expect(await notices(admin)).toEqual([
      expect.objectContaining({ reason: created.id, closedReason: 'key_works' }),
    ]);
    await send('DELETE', `/api/settings/ai-connections/${created.id}`, admin);
  });
});

describe('the AI signal of colour suggestions', () => {
  it('asks nothing while the use has no connection', async () => {
    const uses = await send('GET', '/api/settings/ai-uses', admin);
    expect(uses.json()).toContainEqual({
      use: 'colour_suggestions',
      needs: ['text'],
      connectionId: null,
      extras: [],
      sends: [],
    });
    const reply = await send('POST', '/api/filaments/colour-suggestions', operator, { ai: true });
    expect(reply.json().ai).toEqual({
      state: 'not_used',
      connection: null,
      reason: null,
      serving: null,
      unchecked: 0,
    });
    expect(calls).toEqual([]);
  });

  it('adds the AI picks, and falls back to the built-in rows when the AI fails or hangs', async () => {
    const created = await addConnection('Signal cat');
    expect(
      (
        await send('PUT', '/api/settings/ai-uses/colour_suggestions', admin, {
          connectionId: created.id,
        })
      ).statusCode,
    ).toBe(204);

    provider = () =>
      json(200, {
        choices: [
          {
            message: {
              content: JSON.stringify({
                links: [
                  { id: '1', colour: 'Black', new: false },
                  { id: '2', colour: 'Navy', new: true, hex: '#20206a' },
                ],
              }),
            },
          },
        ],
      });
    const answered = (
      await send('POST', '/api/filaments/colour-suggestions', operator, { ai: true })
    ).json();
    expect(answered.ai).toEqual({
      state: 'answered',
      connection: 'Signal cat',
      reason: null,
      serving: 'Signal cat',
      unchecked: 0,
    });
    expect(answered.newColours).toContainEqual(expect.objectContaining({ name: 'Navy' }));

    provider = () => json(429, { error: { message: 'slow down' } });
    const limited = (
      await send('POST', '/api/filaments/colour-suggestions', operator, { ai: true })
    ).json();
    expect(limited.ai).toMatchObject({
      state: 'failed',
      connection: 'Signal cat',
      reason: 'rate_limited',
    });
    expect(limited.rows.map((row: { filamentId: string }) => row.filamentId)).toContain('1');

    provider = () => new Promise<Response>(() => {});
    const hung = (
      await send('POST', '/api/filaments/colour-suggestions', operator, { ai: true })
    ).json();
    expect(hung.ai).toMatchObject({ state: 'failed', reason: 'timeout' });
    const plain = (
      await send('POST', '/api/filaments/colour-suggestions', operator, { ai: false })
    ).json();
    expect(plain.ai).toEqual({
      state: 'not_used',
      connection: null,
      reason: null,
      serving: 'Signal cat',
      unchecked: 0,
    });

    await send('DELETE', `/api/settings/ai-connections/${created.id}`, admin);
    const after = await send('GET', '/api/settings/ai-uses', admin);
    expect(after.json()[0].connectionId).toBeNull();
  });

  it('records a key the provider rejects, and that it works again, without another request', async () => {
    const created = await addConnection('Suggesting cat');
    await send('PUT', '/api/settings/ai-uses/colour_suggestions', admin, {
      connectionId: created.id,
    });
    const suggest = async () => {
      calls = [];
      const reply = await send('POST', '/api/filaments/colour-suggestions', operator, { ai: true });
      expect(calls).toHaveLength(1);
      return reply.json().ai;
    };
    const connection = async () =>
      (
        (await send('GET', '/api/settings/ai-connections', admin)).json() as Array<
          Record<string, unknown>
        >
      ).find((c) => c.id === created.id);
    const notices = async () =>
      (
        (await send('GET', '/api/notifications', admin)).json() as Array<Record<string, unknown>>
      ).filter((n) => n.kind === 'ai_key_rejected' && n.reason === created.id);

    provider = () => json(429, { error: { message: 'slow down' } });
    await suggest();
    expect(await connection()).toMatchObject({ keyRejectedAt: null, checkedAt: null });

    provider = () => json(401, { error: { message: 'no such key' } });
    expect(await suggest()).toMatchObject({ state: 'failed', reason: 'key_rejected' });
    expect(await connection()).toMatchObject({ keyRejectedAt: expect.any(String) });
    expect(await notices()).toEqual([expect.objectContaining({ closedAt: null })]);

    provider = () => json(200, { choices: [{ message: { content: '{"links":[]}' } }] });
    expect(await suggest()).toMatchObject({ state: 'answered' });
    expect(await connection()).toMatchObject({
      keyRejectedAt: null,
      checkedAt: expect.any(String),
    });
    expect(await notices()).toEqual([expect.objectContaining({ closedReason: 'key_works' })]);
    await send('DELETE', `/api/settings/ai-connections/${created.id}`, admin);
  });

  it('asks for effects too, and says how many coloured filaments it did not check', async () => {
    const created = await addConnection('Effect cat');
    await send('PUT', '/api/settings/ai-uses/colour_suggestions', admin, {
      connectionId: created.id,
    });
    const colours = (await send('GET', '/api/named-colours', admin)).json();
    const black = colours.find((colour: { name: string }) => colour.name === 'Black').id;
    await send('POST', '/api/filaments/colour-links', admin, {
      newColours: [],
      links: [
        { filamentId: '3', colourId: black },
        { filamentId: '4', colourId: black, effectId: null },
      ],
    });
    const asked: string[] = [];
    let failing = false;
    provider = (_url, body) => {
      const { messages } = body as { messages: { content: string }[] };
      const user = messages.at(-1)?.content ?? '';
      asked.push(user);
      if (failing && user.includes('Sunny Tabby')) return json(429, {});
      const links = [{ id: '1', colour: null, effect: 'Photochromic', newEffect: true }];
      return json(200, { choices: [{ message: { content: JSON.stringify({ links }) } }] });
    };
    const ask = async () =>
      (await send('POST', '/api/filaments/colour-suggestions', operator, { ai: true })).json();

    const answered = await ask();
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain('colour known: Black');
    expect(asked.join()).not.toContain('Mitten');
    expect(answered.newEffects).toEqual([{ key: 'photochromic', name: 'Photochromic' }]);
    expect(answered.coloured).toMatchObject([
      { filamentId: '3', effect: { suggestion: { newEffect: 'photochromic' } }, ticked: false },
    ]);
    expect(answered.ai).toMatchObject({ state: 'answered', unchecked: 0 });

    failing = true;
    expect((await ask()).ai).toMatchObject({ state: 'answered', unchecked: 1 });
  });
});
