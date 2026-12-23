import { createHash } from 'node:crypto';
import {
  Client,
  type OAuthClientProvider,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { ACCESS_PARTS } from '@plastic-barrel/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AiClientAccess } from '../ai-clients/access.ts';
import { ClientDocuments, type FetchDocument } from '../ai-clients/client-document.ts';
import { ClientSignIn } from '../ai-clients/sign-in.ts';
import { SettingsService } from '../settings.ts';
import { createTestApp, type TestApp } from '../test-app.ts';

const CLAUDE = 'https://claude.example/client';
const BACK = 'https://claude.example/back';
const CODE_CAT = 'https://claude.example/code-client';
const LOCAL = 'http://localhost/callback';
const VERIFIER = 'purr'.repeat(12);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const PURR = 'purr-purr';

const fetchClientDocument: FetchDocument = async (url) => {
  const known: Record<string, object> = {
    [CLAUDE]: { client_name: 'Claude', redirect_uris: [BACK] },
    [CODE_CAT]: { client_name: 'Code Cat', redirect_uris: [LOCAL] },
  };
  const found = known[url.href];
  if (found === undefined) throw new Error('No such client');
  return { body: { client_id: url.href, ...found }, maxAgeMs: 0 };
};

let t: TestApp;
const lines: string[] = [];
let origin: string;
let cookie: string;
let admin: string;

const settings = async (payload: object) => {
  const cookies = { pb_session: admin };
  const url = '/api/settings/farm';
  const answer = await t.app.inject({ method: 'PUT', url, cookies, payload });
  expect(answer.statusCode, answer.body).toBe(200);
};
const request = (over: Record<string, string | undefined> = {}) => ({
  response_type: 'code',
  client_id: CLAUDE,
  redirect_uri: BACK,
  code_challenge: CHALLENGE,
  code_challenge_method: 'S256',
  state: 'tail up',
  resource: `${origin}/mcp`,
  ...over,
});
const defined = (fields: Record<string, string | undefined>) =>
  Object.fromEntries(
    Object.entries(fields).filter((one): one is [string, string] => one[1] !== undefined),
  );
const check = async (over: Record<string, string | undefined> = {}) =>
  (
    await t.app.inject({
      method: 'GET',
      url: `/api/ai-clients/request?${new URLSearchParams(defined(request(over)))}`,
      cookies: { pb_session: cookie },
    })
  ).json();
const decide = (parts: readonly string[] | null, over: Record<string, string> = {}) =>
  t.app.inject({
    method: 'POST',
    url: '/api/ai-clients/request',
    cookies: { pb_session: cookie },
    payload: { request: request(over), parts },
  });
/** Allows the client and returns the code it got. */
async function allowed(over: Record<string, string> = {}, parts: readonly string[] = ['printers']) {
  const answer = await decide(parts, over);
  expect(answer.statusCode, answer.body).toBe(200);
  const code = new URL(answer.json().redirectTo).searchParams.get('code');
  expect(code).toBeTruthy();
  return code as string;
}
const post = (body: string | Record<string, string | undefined>) =>
  t.app.inject({
    method: 'POST',
    url: '/oauth/token',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: typeof body === 'string' ? body : new URLSearchParams(defined(body)).toString(),
  });
const trade = (code: string, over: Record<string, string | undefined> = {}) =>
  post({
    grant_type: 'authorization_code',
    client_id: CLAUDE,
    redirect_uri: BACK,
    code,
    code_verifier: VERIFIER,
    ...over,
  });
const refresh = (refresh_token: string, over: Record<string, string> = {}) =>
  post({ grant_type: 'refresh_token', client_id: CLAUDE, refresh_token, ...over });
const connections = async () =>
  (
    await t.app.inject({
      method: 'GET',
      url: '/api/ai-clients',
      cookies: { pb_session: cookie },
    })
  ).json().connections as { name: string; parts: string[]; returnHost: string }[];
const opens = async (token: string) =>
  (
    await t.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json, text/event-stream',
      },
      payload: { jsonrpc: '2.0', id: 1, method: 'ping' },
    })
  ).statusCode;

beforeAll(async () => {
  t = await createTestApp({
    fetchClientDocument,
    logStream: { write: (line) => void lines.push(line) },
  });
  await t.accounts.createRole('cat', {
    labels: { en: 'Cat' },
    permissions: ['ai.connect', 'orders.view', 'printers.view', 'tokens.own'],
  });
  await t.createUser('whiskers', PURR, ['cat']);
  await t.createUser('mittens', PURR, ['admin']);
  await t.createUser('tiger', PURR, ['viewer']);
  admin = await t.login('mittens', PURR);
  cookie = await t.login('whiskers', PURR);
  const customer = await t.customers.create('Duchess Fluffington');
  const part = await t.parts.create('Wand handle');
  const order = await t.app.inject({
    method: 'POST',
    url: '/api/orders',
    cookies: { pb_session: admin },
    payload: {
      name: 'Holiday wands',
      customerId: customer.id,
      deadline: null,
      target: { kind: 'part', partId: part.id, count: 12 },
      parts: [{ partId: part.id, margin: { kind: 'percent', value: 0 }, rules: [] }],
    },
  });
  expect(order.statusCode, order.body).toBe(201);
  origin = await t.app.listen({ port: 0, host: '127.0.0.1' });
});
beforeEach(async () => {
  await settings({ aiClientsFeature: 'on', publicUrl: origin });
  await t.database.db.deleteFrom('ai_client_connections').execute();
});
afterAll(async () => {
  await t?.close();
});

describe('a client that signs in with a button', () => {
  /** What the protocol's own client library needs from the program that uses it. */
  function program(): OAuthClientProvider & { sent: URL | null; saved?: StoredOAuthTokens } {
    let verifier = '';
    let known: StoredOAuthClientInformation | undefined;
    return {
      sent: null,
      clientMetadataUrl: CLAUDE,
      redirectUrl: BACK,
      clientMetadata: { client_name: 'Claude', redirect_uris: [BACK] },
      state: () => 'tail up',
      clientInformation: () => known,
      saveClientInformation(information) {
        known = information;
      },
      tokens() {
        return this.saved;
      },
      saveTokens(tokens) {
        this.saved = tokens;
      },
      saveCodeVerifier(value) {
        verifier = value;
      },
      codeVerifier: () => verifier,
      redirectToAuthorization(url) {
        this.sent = url;
      },
    };
  }

  it('goes the whole way, and sees what the person ticked', async () => {
    const authProvider = program();
    const connect = () => {
      const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
        authProvider,
      });
      const client = new Client({ name: 'cat-client', version: '1.0.0' });
      return { transport, client, done: client.connect(transport) };
    };
    const first = connect();
    await expect(first.done).rejects.toThrow();
    const sent = authProvider.sent as URL;
    expect(`${sent.origin}${sent.pathname}`).toBe(`${origin}/authorize`);
    const params = Object.fromEntries(sent.searchParams);
    expect(params).toMatchObject({ client_id: CLAUDE, resource: `${origin}/mcp` });

    const asked = await t.app.inject({
      method: 'GET',
      url: `/api/ai-clients/request${sent.search}`,
      cookies: { pb_session: cookie },
    });
    expect(asked.json()).toEqual({
      outcome: 'ask',
      client: {
        name: 'Claude',
        host: 'claude.example',
        returnHost: 'claude.example',
        local: false,
      },
      parts: [...ACCESS_PARTS],
      redirectTo: null,
    });
    const answer = await t.app.inject({
      method: 'POST',
      url: '/api/ai-clients/request',
      cookies: { pb_session: cookie },
      payload: { request: params, parts: ['printers', 'orders'] },
    });
    expect(answer.statusCode, answer.body).toBe(200);
    // Nothing is listed until the client has come for its tokens.
    expect(await connections()).toEqual([]);
    const back = new URL(answer.json().redirectTo);
    await first.transport.finishAuth(back.searchParams);

    const { client, done } = connect();
    await done;
    const names = (await client.listTools()).tools.map(({ name }) => name);
    expect(names).toEqual(['list_printers', 'describe_printer', 'list_orders', 'search_manual']);
    const orders = JSON.stringify(await client.callTool({ name: 'list_orders', arguments: {} }));
    expect(orders).toContain('Holiday wands');
    expect(orders).not.toContain('Fluffington');
    await client.close();
    expect(await connections()).toMatchObject([
      { name: 'Claude', returnHost: 'claude.example', parts: ['printers', 'orders'] },
    ]);
  });

  it('is told where to sign in, when the farm has an address for that', async () => {
    const challenge = async () =>
      (await fetch(`${origin}/mcp`, { method: 'POST' })).headers.get('www-authenticate');
    const metadata = `${origin}/.well-known/oauth-protected-resource/mcp`;
    expect(await challenge()).toBe(`Bearer resource_metadata="${metadata}"`);
    for (const url of [metadata, `${origin}/.well-known/oauth-protected-resource`]) {
      expect(await (await fetch(url)).json()).toMatchObject({
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
      });
    }
    const server = `${origin}/.well-known/oauth-authorization-server`;
    expect(await (await fetch(server)).json()).toEqual({
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    await settings({ publicUrl: 'http://farm.example' });
    expect(await challenge()).toBe('Bearer');
    expect((await fetch(metadata)).status).toBe(404);
    expect((await fetch(server)).status).toBe(404);
    await settings({ publicUrl: origin, aiClientsFeature: 'off' });
    expect((await fetch(server)).status).toBe(404);
    expect((await trade('meow')).statusCode).toBe(404);
  });

  it('cannot register itself', async () => {
    const response = await fetch(`${origin}/oauth/register`, { method: 'POST' });
    expect(response.status).toBe(404);
  });
});

describe('the request of a client', () => {
  it('sends nobody anywhere until the client and its address are checked', async () => {
    const nowhere = { client: null, redirectTo: null };
    expect(await check({ client_id: 'https://dogs.example/client' })).toMatchObject({
      outcome: 'client_unreadable',
      ...nowhere,
    });
    for (const redirect_uri of [undefined, 'https://dogs.example/back', `${BACK}?a=1`]) {
      expect(await check({ redirect_uri })).toMatchObject({
        outcome: 'return_mismatch',
        ...nowhere,
      });
    }
    const other = await decide(['printers'], { redirect_uri: 'https://dogs.example/' });
    expect(other.statusCode).toBe(400);
    expect(other.json().code).toBe('client_unchecked');
    const gone = await decide(['printers'], { client_id: 'https://dogs.example/client' });
    expect(gone.json().code).toBe('client_unchecked');
  });

  it.each([
    [{ response_type: 'token' }, 'unsupported_response_type'],
    [{ code_challenge: undefined }, 'invalid_request'],
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge_method: undefined }, 'invalid_request'],
    [{ resource: 'https://dogs.example/mcp' }, 'invalid_target'],
  ])('tells the client what is wrong with %j', async (over, error) => {
    const answer = await check(over);
    expect(answer).toMatchObject({ outcome: 'refused', client: null });
    expect(Object.fromEntries(new URL(answer.redirectTo).searchParams)).toEqual({
      error,
      state: 'tail up',
      iss: origin,
    });
  });

  it('says that a program on this computer asks', async () => {
    const answer = await check({
      client_id: CODE_CAT,
      redirect_uri: 'http://localhost:51234/callback',
    });
    expect(answer.client).toEqual({
      name: 'Code Cat',
      host: 'claude.example',
      returnHost: 'localhost',
      local: true,
    });
  });

  it('is answered with a code or a refusal', async () => {
    const yes = new URL((await decide(['printers'])).json().redirectTo);
    expect(`${yes.origin}${yes.pathname}`).toBe(BACK);
    expect(Object.fromEntries(yes.searchParams)).toEqual({
      code: expect.stringMatching(/^pb_/),
      state: 'tail up',
      iss: origin,
    });
    const no = new URL((await decide(null)).json().redirectTo);
    expect(Object.fromEntries(no.searchParams)).toEqual({
      error: 'access_denied',
      state: 'tail up',
      iss: origin,
    });
  });

  it('gives no part the person does not see', async () => {
    await t.accounts.updateRole('cat', {
      permissions: ['ai.connect', 'printers.view', 'tokens.own'],
    });
    const code = await allowed({}, ['printers', 'orders', 'customers']);
    expect((await trade(code)).statusCode).toBe(200);
    expect((await decide(['orders'])).statusCode).toBe(400);
    await t.accounts.updateRole('cat', {
      permissions: ['ai.connect', 'orders.view', 'printers.view', 'tokens.own'],
    });
    expect((await connections())[0]?.parts).toEqual(['printers']);
  });

  it('is for a signed-in person who may connect clients', async () => {
    const api = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: cookie },
      payload: { name: 'Bot', permissions: ['ai.connect'] },
    });
    const tiger = await t.login('tiger', PURR);
    for (const [who, code] of [
      [{ headers: { authorization: `Bearer ${api.json().token}` } }, 'session_required'],
      [{ cookies: { pb_session: tiger } }, 'missing_permission'],
    ] as const) {
      const url = '/api/ai-clients/request';
      const read = await t.app.inject({ method: 'GET', url, ...who });
      expect(read.json().code).toBe(code);
      const payload = { request: request(), parts: ['printers'] };
      const written = await t.app.inject({ method: 'POST', url, payload, ...who });
      expect(written.json().code).toBe(code);
    }
  });
});

describe('the record', () => {
  const said = (what: string) => lines.filter((line) => line.includes(what));

  it('tells who connected and which connection ended because its key was used twice', async () => {
    const code = await allowed();
    lines.length = 0;
    const first = (await trade(code)).json();
    const made = said('An AI client connected');
    expect(made).toHaveLength(1);
    expect(made[0]).toMatch(/"person":"whiskers"/);
    expect(made[0]).toContain(CLAUDE);
    await trade(code);
    expect(said('used twice')).toHaveLength(1);
    expect(said('used twice')[0]).toMatch(/"person":"whiskers"/);

    const second = (await trade(await allowed())).json();
    await refresh(second.refresh_token);
    t.clock.advance(61_000);
    await refresh(second.refresh_token);
    expect(said('used twice')).toHaveLength(2);
    expect(said('used twice')[1]).toMatch(/"person":"whiskers"/);
    for (const secret of [code, first.access_token, first.refresh_token, second.refresh_token]) {
      expect(lines.join('')).not.toContain(secret);
    }
  });
});

describe('the trade', () => {
  it('gives tokens for a code once; a second use ends the connection', async () => {
    const code = await allowed();
    const first = await trade(code, { resource: `${origin}/mcp` });
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.json()).toEqual({
      access_token: expect.stringMatching(/^pb_/),
      token_type: 'Bearer',
      expires_in: 3600,
      refresh_token: expect.stringMatching(/^pb_/),
    });
    expect(await opens(first.json().access_token)).toBe(200);
    const second = await trade(code);
    expect(second.statusCode).toBe(400);
    expect(second.json()).toEqual({ error: 'invalid_grant' });
    expect(await connections()).toEqual([]);
    expect(await opens(first.json().access_token)).toBe(401);
  });

  it('makes one connection at most when a code is used twice at once', async () => {
    const code = await allowed();
    const both = await Promise.all([trade(code), trade(code)]);
    expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([200, 400]);
    expect(await connections()).toEqual([]);
  });

  it.each([
    [{ code_verifier: 'meow'.repeat(12) }, 'invalid_grant'],
    [{ code_verifier: undefined }, 'invalid_request'],
    [{ redirect_uri: 'https://claude.example/other' }, 'invalid_grant'],
    [{ client_id: CODE_CAT }, 'invalid_grant'],
    [{ client_id: undefined }, 'invalid_request'],
    [{ resource: 'https://dogs.example/mcp' }, 'invalid_target'],
    [{ grant_type: 'password' }, 'unsupported_grant_type'],
    [{ grant_type: undefined }, 'invalid_request'],
  ])('refuses %j', async (over, error) => {
    const answer = await trade(await allowed(), over);
    expect(answer.statusCode).toBe(400);
    expect(answer.json()).toEqual({ error });
    expect(await connections()).toEqual([]);
  });

  it('refuses a form that names a field twice, and what is no form', async () => {
    const code = await allowed();
    const twice = await post(`grant_type=authorization_code&code=${code}&code=${code}`);
    expect(twice.json()).toEqual({ error: 'invalid_request' });
    const json = await t.app.inject({ method: 'POST', url: '/oauth/token', payload: { code } });
    expect(json.statusCode).toBe(415);
  });

  it('forgets a code after a minute, and the farm forgets it when it restarts', async () => {
    const late = await allowed();
    t.clock.advance(61_000);
    expect((await trade(late)).json()).toEqual({ error: 'invalid_grant' });

    const access = new AiClientAccess({
      clients: t.aiClients,
      accounts: t.accounts,
      settings: new SettingsService(t.settings, t.clock),
      routes: t.app.routeTable,
      clock: t.clock,
    });
    const restarted = new ClientSignIn({
      access,
      clients: t.aiClients,
      documents: new ClientDocuments({ clock: t.clock, fetchDocument: fetchClientDocument }),
      clock: t.clock,
      record: () => {},
    });
    const form = {
      grant_type: 'authorization_code',
      client_id: CLAUDE,
      redirect_uri: BACK,
      code: await allowed(),
      code_verifier: VERIFIER,
    };
    expect(await restarted.trade(form)).toEqual({ ok: false, error: 'invalid_grant' });
    expect(await connections()).toEqual([]);
    expect((await trade(await allowed())).statusCode).toBe(200);
  });

  it('gives nothing once the person lost their right to connect clients', async () => {
    const code = await allowed();
    await t.accounts.updateRole('cat', { permissions: ['orders.view', 'printers.view'] });
    expect((await trade(code)).json()).toEqual({ error: 'invalid_grant' });
    await t.accounts.updateRole('cat', {
      permissions: ['ai.connect', 'orders.view', 'printers.view', 'tokens.own'],
    });
    expect(await connections()).toEqual([]);
  });

  it('replaces the connection of a client on the web, and keeps those on computers', async () => {
    const old = (await trade(await allowed({}, ['printers', 'orders']))).json();
    expect((await trade(await allowed())).statusCode).toBe(200);
    expect(await connections()).toMatchObject([{ name: 'Claude', parts: ['printers'] }]);
    expect(await opens(old.access_token)).toBe(401);

    const redirect_uri = 'http://localhost:51234/callback';
    const local = { client_id: CODE_CAT, redirect_uri };
    for (let i = 0; i < 2; i++) {
      t.clock.advance(1000);
      expect((await trade(await allowed(local), local)).statusCode).toBe(200);
    }
    expect((await connections()).map(({ name }) => name)).toEqual([
      'Claude',
      'Code Cat',
      'Code Cat',
    ]);
  });

  it('refreshes, and ends the connection when an old token comes back late', async () => {
    const first = (await trade(await allowed())).json();
    t.clock.advance(3600_000);
    expect(await opens(first.access_token)).toBe(401);
    const second = (await refresh(first.refresh_token)).json();
    expect(await opens(second.access_token)).toBe(200);
    expect((await refresh(first.refresh_token, { client_id: CODE_CAT })).json()).toEqual({
      error: 'invalid_grant',
    });
    const again = (await refresh(first.refresh_token)).json();
    expect(await opens(again.access_token)).toBe(200);
    t.clock.advance(61_000);
    expect((await refresh(first.refresh_token)).json()).toEqual({ error: 'invalid_grant' });
    expect(await opens(second.access_token)).toBe(401);
    expect(await connections()).toEqual([]);
  });
});
