import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let cookie: string;
let other: string;

const ask = (
  method: 'GET' | 'POST' | 'DELETE',
  url: string,
  payload?: object,
  pb_session = cookie,
) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session },
    ...(payload === undefined ? {} : { payload }),
  });
const list = async (who = cookie) => (await ask('GET', '/api/ai-clients', undefined, who)).json();
const settings = async (payload: object) => {
  const answer = await t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: other },
    payload,
  });
  expect(answer.statusCode, answer.body).toBe(200);
};
const create = (payload: object) => ask('POST', '/api/ai-clients/tokens', payload);

beforeAll(async () => {
  t = await createTestApp();
  await t.accounts.createRole('cat', {
    labels: { en: 'Cat' },
    permissions: ['ai.connect', 'printers.view', 'tokens.own'],
  });
  await t.createUser('whiskers', 'purr-purr', ['cat']);
  await t.createUser('mittens', 'purr-purr', ['admin']);
  await t.createUser('tiger', 'purr-purr', ['viewer']);
  cookie = await t.login('whiskers', 'purr-purr');
  other = await t.login('mittens', 'purr-purr');
});
beforeEach(async () => {
  await settings({ aiClientsFeature: 'on', publicUrl: '' });
});
afterAll(async () => {
  await t?.close();
});

describe('AI clients of a person', () => {
  it('are made with a token that is shown once, listed and disconnected', async () => {
    const made = await create({ name: 'Night helper', parts: ['stock', 'printers'] });
    expect(made.statusCode, made.body).toBe(201);
    const { token, ...connection } = made.json();
    expect(token).toMatch(/^pb_/);
    expect(made.headers['cache-control']).toBe('no-store');
    expect(connection).toEqual({
      id: expect.any(String),
      kind: 'token',
      name: 'Night helper',
      returnHost: null,
      parts: ['printers', 'stock'],
      createdAt: t.clock.now().toISOString(),
      lastUsedAt: null,
    });
    const mine = await list();
    expect(mine.parts).toEqual(['printers', 'production', 'people', 'stock']);
    expect(mine.connections).toEqual([connection]);
    expect((await list(other)).connections).toEqual([]);
    const url = `/api/ai-clients/${connection.id}`;
    expect((await ask('DELETE', url, undefined, other)).statusCode).toBe(404);
    expect((await ask('DELETE', url)).statusCode).toBe(204);
    expect((await list()).connections).toEqual([]);
  });

  it('get only parts the person may see, and at least one', async () => {
    expect((await create({ name: 'Cat', parts: [] })).statusCode).toBe(400);
    expect((await create({ name: 'Cat', parts: ['litter'] })).statusCode).toBe(400);
    expect((await create({ name: 'Cat', parts: ['printers', 'orders'] })).statusCode).toBe(400);
    expect((await create({ name: 'Cat', parts: ['customers'] })).statusCode).toBe(400);
  });

  it('are changed from a signed-in session alone', async () => {
    const api = await ask('POST', '/api/tokens', { name: 'Bot', permissions: ['ai.connect'] });
    const headers = { authorization: `Bearer ${api.json().token}` };
    const { id } = (await create({ name: 'Cat', parts: ['printers'] })).json();
    for (const request of [
      {
        method: 'POST',
        url: '/api/ai-clients/tokens',
        payload: { name: 'A', parts: ['printers'] },
      },
      { method: 'DELETE', url: `/api/ai-clients/${id}` },
    ] as const) {
      const response = await t.app.inject({ ...request, headers });
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe('session_required');
    }
    const denied = await ask(
      'GET',
      '/api/ai-clients',
      undefined,
      await t.login('tiger', 'purr-purr'),
    );
    expect(denied.json().code).toBe('missing_permission');
  });

  it.each([
    ['', null, false],
    ['https://farm.example', 'https://farm.example/mcp', true],
    ['https://farm.example/cats', null, false],
    ['http://farm.example', null, false],
    ['http://localhost:5173', 'http://localhost:5173/mcp', false],
  ])('with the farm at "%s" connect to %s', async (publicUrl, address, reachable) => {
    await settings({ publicUrl });
    expect(await list()).toMatchObject({ address, reachable });
  });

  it('are not there while the feature is off', async () => {
    await settings({ aiClientsFeature: 'off' });
    for (const response of [
      await ask('GET', '/api/ai-clients'),
      await create({ name: 'Cat', parts: ['printers'] }),
    ]) {
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('feature_off');
    }
  });
});
