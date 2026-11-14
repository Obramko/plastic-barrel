import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let viewer: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
});

afterAll(async () => {
  await t?.close();
});

const language = (session?: string) =>
  t.app.inject({
    method: 'GET',
    url: '/api/settings/language',
    ...(session === undefined ? {} : { cookies: { pb_session: session } }),
  });

describe('GET /api/settings/language', () => {
  it('answers the farm language without sign-in, and nothing else', async () => {
    const response = await language();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ language: 'en' });
  });

  it('follows the farm value', async () => {
    const changed = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: { language: 'uk' },
    });
    expect(changed.statusCode).toBe(200);
    expect((await language()).json()).toEqual({ language: 'uk' });
  });

  it('stays the farm language for a person with their own', async () => {
    const own = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: viewer },
      payload: { language: 'en' },
    });
    expect(own.statusCode).toBe(200);
    expect((await language(viewer)).json()).toEqual({ language: 'uk' });
  });
});
