import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
});

afterAll(async () => {
  await t?.close();
});

const send = (
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  session: string,
  payload?: Record<string, unknown>,
) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });

describe('customer routes', () => {
  it('creates, renames, archives and deletes customers', async () => {
    const created = await send('POST', '/api/customers', admin, { name: 'Purr parlour' });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toEqual({
      id: expect.any(String),
      name: 'Purr parlour',
      archived: false,
    });
    const id = created.json().id;
    const taken = await send('POST', '/api/customers', admin, { name: 'PURR PARLOUR' });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe('name_taken');
    const changed = await send('PATCH', `/api/customers/${id}`, admin, {
      name: 'Purr Parlour',
      archived: true,
    });
    expect(changed.json()).toEqual({ id, name: 'Purr Parlour', archived: true });
    expect((await send('GET', '/api/customers', operator)).json()).toEqual([changed.json()]);
    expect((await send('POST', '/api/customers', operator, { name: 'Tabby' })).statusCode).toBe(
      403,
    );
    expect((await send('DELETE', `/api/customers/${id}`, admin)).statusCode).toBe(204);
    expect((await send('DELETE', `/api/customers/${id}`, admin)).statusCode).toBe(404);
  });
});
