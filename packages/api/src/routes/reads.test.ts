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

const read = (session: string | null, reads: unknown) =>
  t.app.inject({
    method: 'POST',
    url: '/api/reads',
    ...(session === null ? {} : { cookies: { pb_session: session } }),
    payload: { reads },
  });

const get = (url: string) => t.app.inject({ method: 'GET', url, cookies: { pb_session: viewer } });

describe('reading several things in one request', () => {
  it('answers each read as its own GET would, in the order asked', async () => {
    const paths = ['/api/locations', '/api/printers', '/api/print-runs?open=true', '/api/visit'];
    const response = await read(viewer, paths);
    expect(response.statusCode).toBe(200);
    const results = response.json().results as { status: number; body: unknown }[];
    expect(results).toHaveLength(paths.length);
    for (const [i, path] of paths.entries()) {
      const alone = await get(path);
      expect(results[i], path).toEqual({ status: alone.statusCode, body: alone.json() });
    }
    expect(results.map((result) => result.status)).toEqual([200, 200, 200, 200]);
  });

  it("keeps each read's own answer when one fails: missing, forbidden or invalid", async () => {
    const response = await read(viewer, [
      '/api/locations',
      '/api/printers/00000000-0000-4000-8000-000000000000',
      '/api/users',
      '/api/printers/not-a-cat',
      '/api/no-such-toy',
    ]);
    expect(response.statusCode).toBe(200);
    const results = response.json().results as { status: number; body: { code?: string } }[];
    expect(results.map((result) => [result.status, result.body.code ?? null])).toEqual([
      [200, null],
      [404, 'printer_not_found'],
      [403, 'missing_permission'],
      [400, 'invalid_request'],
      [404, 'not_found'],
    ]);
  });

  it('refuses to read a picture, a file or a camera stream, without running it', async () => {
    const response = await read(viewer, [
      `/api/images/${'a'.repeat(64)}`,
      '/api/printers/00000000-0000-4000-8000-000000000000/cameras/front/stream',
      '/api/events',
    ]);
    expect(response.statusCode).toBe(200);
    const results = response.json().results as { status: number; body: { code?: string } }[];
    expect(results.map((result) => [result.status, result.body.code])).toEqual([
      [400, 'not_read_in_batch'],
      [400, 'not_read_in_batch'],
      [400, 'not_read_in_batch'],
    ]);
  });

  it('needs a sign-in, an API path and at most 20 reads', async () => {
    expect((await read(null, ['/api/locations'])).statusCode).toBe(401);
    expect((await read(viewer, ['https://example.com/api/locations'])).statusCode).toBe(400);
    expect((await read(viewer, ['/health'])).statusCode).toBe(400);
    expect((await read(viewer, [])).statusCode).toBe(400);
    expect((await read(viewer, Array(21).fill('/api/locations'))).statusCode).toBe(400);
  });
});

describe('the routes a read of several refuses', () => {
  it('is every GET whose answer the API document does not give as JSON', async () => {
    const document = (await t.app.inject({ method: 'GET', url: '/api/openapi.json' })).json() as {
      paths: Record<string, { get?: { responses?: Record<string, { content?: object }> } }>;
    };
    const notJson = Object.entries(document.paths).flatMap(([path, item]) => {
      const content = (item.get?.responses?.['200']?.content ?? {}) as Record<
        string,
        { schema?: { format?: string } }
      >;
      if (item.get === undefined) return [];
      const json = content['application/json'];
      return json !== undefined && json.schema?.format !== 'binary' ? [] : [path];
    });
    expect(notJson).toContain('/api/images/{id}');
    const urls = notJson.map((path) => path.replaceAll(/\{[^}]+\}/g, 'cat'));
    for (let i = 0; i < urls.length; i += 20) {
      const response = await read(viewer, urls.slice(i, i + 20));
      const results = response.json().results as { body: { code?: string } }[];
      expect(
        results.map((result) => result.body.code),
        urls.slice(i, i + 20).join(', '),
      ).toEqual(urls.slice(i, i + 20).map(() => 'not_read_in_batch'));
    }
  });
});
