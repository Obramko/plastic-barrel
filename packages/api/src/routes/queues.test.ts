import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let viewer: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('socks', 'meow-meow', ['viewer']);
  viewer = await t.login('socks', 'meow-meow');
});

afterAll(async () => {
  await t?.close();
});

describe('queue routes', () => {
  it('lists the one queue Main to anyone signed in', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/queues',
      cookies: { pb_session: viewer },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([{ id: expect.any(String), name: 'Main', priority: 1 }]);
  });
});
