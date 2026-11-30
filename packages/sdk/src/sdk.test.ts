import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPlasticBarrelClient, readMany } from './index.ts';

let t: TestApp;
let baseUrl: string;
let token: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['operator']);
  baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  const cookie = await t.login('whiskers', 'purr-purr');
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: cookie },
    payload: { name: 'sdk-test', permissions: ['printers.view', 'notifications.view'] },
  });
  token = created.json().token;
});

afterAll(async () => {
  await t?.close();
});

describe('generated client', () => {
  it('calls the API with a token', async () => {
    const client = createPlasticBarrelClient(baseUrl, { token });
    const me = await client.GET('/api/auth/me');
    expect(me.data?.username).toBe('whiskers');
    const printers = await client.GET('/api/printers');
    expect(printers.response.status).toBe(200);
    expect(printers.data).toEqual([]);
  });

  it('surfaces errors without a token', async () => {
    const client = createPlasticBarrelClient(baseUrl);
    const printers = await client.GET('/api/printers');
    expect(printers.response.status).toBe(401);
  });
});

describe('reading several answers at once', () => {
  it('asks once and answers each read by its name, typed as its GET', async () => {
    const requests: string[] = [];
    const client = createPlasticBarrelClient(baseUrl, {
      token,
      fetch: (input) => {
        requests.push(`${(input as Request).method} ${new URL((input as Request).url).pathname}`);
        return fetch(input);
      },
    });
    const read = await readMany(client, {
      me: { path: '/api/auth/me' },
      printers: { path: '/api/printers' },
      runs: { path: '/api/print-runs', query: { open: true } },
      printer: {
        path: '/api/printers/{id}',
        params: { id: '00000000-0000-4000-8000-000000000000' },
      },
    });
    expect(requests).toEqual(['POST /api/reads']);
    expect(read.me.data?.username).toBe('whiskers');
    expect(read.printers).toEqual({ status: 200, data: [], error: undefined });
    expect(read.runs.data).toEqual(
      (await client.GET('/api/print-runs', { params: { query: { open: true } } })).data,
    );
    expect(read.printer.data).toBeUndefined();
    expect(read.printer.status).toBe(404);
    expect(read.printer.error).toMatchObject({ code: 'printer_not_found' });
  });

  it('types each read by its path', () => {
    const client = createPlasticBarrelClient(baseUrl);
    // Never run: the compiler checks what each read takes.
    void (() => [
      // @ts-expect-error a path with an id needs the id
      readMany(client, { printer: { path: '/api/printers/{id}' } }),
      // @ts-expect-error only paths that answer GET
      readMany(client, { reads: { path: '/api/reads' } }),
    ]);
  });

  it('throws when the request as a whole fails', async () => {
    const client = createPlasticBarrelClient(baseUrl);
    await expect(readMany(client, { me: { path: '/api/auth/me' } })).rejects.toThrow(/401/);
  });
});
