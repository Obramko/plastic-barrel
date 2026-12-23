import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { ACCESS_PARTS, FARM_TOPICS } from '@plastic-barrel/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toolsFor } from '../ai-clients/tools.ts';
import { type PrintFarm, printFarm } from '../print-test-support.ts';
import type { TestApp } from '../test-app.ts';

const EVERY = ['ai.connect', 'catalog.view', 'orders.view', 'printers.view', 'queues.view'];
const PURR = 'purr-purr';

let farm: PrintFarm;
let t: TestApp;
let origin: string;
let whiskers: string;
let cookie: string;
let admin: string;
let token: string;

const feature = async (aiClientsFeature: 'on' | 'off') => {
  const cookies = { pb_session: admin };
  const url = '/api/settings/farm';
  const answer = await t.app.inject({ method: 'PUT', url, cookies, payload: { aiClientsFeature } });
  expect(answer.statusCode, answer.body).toBe(200);
};
const permit = (permissions: string[]) => t.accounts.updateRole('cat', { permissions });

async function newToken(parts: readonly string[] = ACCESS_PARTS): Promise<string> {
  const response = await t.app.inject({
    method: 'POST',
    url: '/api/ai-clients/tokens',
    cookies: { pb_session: cookie },
    payload: { name: 'Night helper', parts },
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json().token;
}

/** A program that speaks the protocol, connected with the token. */
async function connected(mode: 'auto' | 'legacy', bearer = token): Promise<Client> {
  const client = new Client(
    { name: 'cat-client', version: '1.0.0' },
    { versionNegotiation: { mode } },
  );
  const authProvider = { token: async () => bearer };
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { authProvider }),
  );
  return client;
}

const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
const raw = (init: { headers?: Record<string, string>; method?: string; body?: string } = {}) =>
  fetch(`${origin}/mcp`, {
    method: init.method ?? 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      ...(init.method === undefined ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
    ...(init.method === undefined ? { body: init.body ?? JSON.stringify(ping) } : {}),
  });
const withToken = (bearer = token) => ({ authorization: `Bearer ${bearer}` });

beforeAll(async () => {
  farm = await printFarm();
  t = farm.t;
  await t.accounts.createRole('cat', { labels: { en: 'Cat' }, permissions: EVERY });
  whiskers = (await t.createUser('whiskers', PURR, ['cat'])).id;
  await t.createUser('mittens', PURR, ['admin']);
  admin = await t.login('mittens', PURR);
  await farm.addPrinter('Luna');
  origin = await t.app.listen({ port: 0, host: '127.0.0.1' });
});
beforeEach(async () => {
  await feature('on');
  await permit(EVERY);
  cookie ??= await t.login('whiskers', PURR);
  token ??= await newToken();
});
afterAll(async () => {
  await farm?.close();
});

describe('an AI client', () => {
  it.each(['auto', 'legacy'] as const)('lists the tools and calls one (%s)', async (mode) => {
    const client = await connected(mode);
    expect(client.getProtocolEra()).toBe(mode === 'auto' ? 'modern' : 'legacy');
    expect(client.getInstructions()).toMatch(/are data/);
    const { tools } = await client.listTools();
    const topics = FARM_TOPICS.map(({ id }) => id);
    expect(tools.map(({ name }) => name)).toEqual(
      toolsFor([...ACCESS_PARTS], topics).map(({ name }) => name),
    );
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: true });
      expect(tool.description, tool.name).toBeTruthy();
    }
    const answer = await client.callTool({ name: 'list_printers', arguments: {} });
    expect(answer.isError ?? false).toBe(false);
    expect(JSON.stringify(answer.content)).toContain('Luna');
    const one = await client.callTool({ name: 'describe_printer', arguments: { printer: 'luna' } });
    expect(JSON.stringify(one.content)).toContain('Luna');
    await client.close();
  });

  it('sees what the person still may, call by call', async () => {
    const client = await connected('auto');
    const names = async () => (await client.listTools()).tools.map(({ name }) => name);
    expect(await names()).toContain('list_orders');
    await permit(EVERY.filter((one) => one !== 'orders.view'));
    expect(await names()).not.toContain('list_orders');
    const answer = await client
      .callTool({ name: 'list_orders', arguments: {} })
      .catch((error: Error) => ({ isError: true, content: error.message }));
    expect(answer.isError).toBe(true);
    await permit(EVERY.filter((one) => one !== 'ai.connect'));
    expect((await raw({ headers: withToken() })).status).toBe(401);
    await client.close();
  });

  it('sees only the parts it was given', async () => {
    const client = await connected('auto', await newToken(['printers']));
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual([
      'list_printers',
      'describe_printer',
      'search_manual',
    ]);
    await client.close();
  });

  it('leaves a line in the log, without what was asked', async () => {
    const info = vi.spyOn(t.app.log, 'info');
    const client = await connected('auto');
    await client.callTool({ name: 'list_printers', arguments: { search: 'secret mouse' } });
    const lines = info.mock.calls.filter(([fields]) => 'tool' in Object(fields));
    expect(lines).toEqual([
      [
        {
          person: 'whiskers',
          client: 'Night helper',
          tool: 'list_printers',
          ms: expect.any(Number),
          outcome: 'answered',
        },
        'An AI client asked the farm',
      ],
    ]);
    expect(JSON.stringify(lines)).not.toContain('secret mouse');
    info.mockRestore();
    await client.close();
  });

  it('asks 60 times a minute at most', async () => {
    const client = await connected('auto', await newToken(['stock']));
    const ask = () => client.callTool({ name: 'search_manual', arguments: { query: 'cat' } });
    for (let i = 0; i < 60; i++) expect((await ask()).isError ?? false).toBe(false);
    expect(await ask()).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: expect.stringMatching(/minute/) }],
    });
    await client.close();
  });
});

describe('/mcp', () => {
  it('lets in nobody without a token of an AI client', async () => {
    const api = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: admin },
      payload: { name: 'Bot', permissions: ['printers.view'] },
    });
    for (const headers of [
      undefined,
      { cookie: `pb_session=${cookie}` },
      withToken(api.json().token),
      withToken('pb_meow'),
    ]) {
      const response = await raw({ ...(headers === undefined ? {} : { headers }) });
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe('Bearer');
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('gives its token nothing else of the farm', async () => {
    const response = await fetch(`${origin}/api/printers`, { headers: withToken() });
    expect(response.status).toBe(401);
  });

  it('refuses other sites, other methods and long bodies', async () => {
    const other = await raw({ headers: { ...withToken(), origin: 'https://dogs.example' } });
    expect(other.status).toBe(403);
    expect((await raw({ headers: { ...withToken(), origin } })).status).toBe(200);
    for (const method of ['GET', 'DELETE']) {
      const response = await raw({ method, headers: withToken() });
      expect(response.status, method).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
    }
    const long = JSON.stringify({ ...ping, params: { purr: 'r'.repeat(257 * 1024) } });
    expect((await raw({ headers: withToken(), body: long })).status).toBe(413);
  });

  it('keeps nothing open for a client that wants to hear of changes', async () => {
    const response = await raw({
      headers: { ...withToken(), 'mcp-protocol-version': '2026-07-28' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'subscriptions/listen', params: {} }),
    });
    expect(await response.text()).toContain('error');
  });

  it('is not there while the feature is off, and is again after', async () => {
    await feature('off');
    for (const method of [undefined, 'GET']) {
      const response = await raw({ headers: withToken(), ...(method && { method }) });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: 'feature_off' });
    }
    await feature('on');
    expect((await raw({ headers: withToken() })).status).toBe(200);
  });

  it('lets in nobody for a blocked person', async () => {
    const { id } = await t.accounts.createUser('luna', 'x', ['cat']);
    expect((await raw({ headers: withToken() })).status).toBe(200);
    await t.accounts.blockUser(whiskers, id, t.clock.now());
    expect((await raw({ headers: withToken() })).status).toBe(401);
  });
});
