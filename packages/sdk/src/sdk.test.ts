import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPlasticBarrelClient } from './index.ts';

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
