import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(async () => {
  await t?.close();
});

const PUBLIC = new Set([
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'GET /api/auth/me',
  'GET /api/health',
  'GET /api/openapi.json',
  'GET /api/settings/language',
]);

/** Routes a slicer calls with its endpoint's key instead of a session or a token (M2b spec 2.6). */
const SLICER_KEY = new Set([
  'GET /slicer/:segment/api/version',
  'POST /slicer/:segment/api/files/local',
]);

describe('route table', () => {
  it('requires authentication on every non-public route', async () => {
    const routes = t.app.routeTable.filter((route) => route.method !== 'HEAD');
    expect(routes.length).toBeGreaterThan(15);
    for (const route of routes) {
      const key = `${route.method} ${route.url}`;
      if (PUBLIC.has(key)) {
        expect(route.permission, key).toBeNull();
        continue;
      }
      if (SLICER_KEY.has(key)) {
        expect(route.permission, key).toBeNull();
        const url = route.url.replace(':segment', 'no-such-endpoint');
        const response = await t.app.inject({ method: route.method as 'GET', url, payload: {} });
        expect(response.statusCode, key).toBe(403);
        continue;
      }
      expect(route.permission, key).not.toBeNull();
      const url = route.url
        .replace(':id', '00000000-0000-4000-8000-000000000000')
        .replace(':name', 'cats');
      const response = await t.app.inject({ method: route.method as 'GET', url, payload: {} });
      expect(response.statusCode, key).toBe(401);
    }
  });

  it('does not let an Upgrade header bypass authentication', async () => {
    const routes = t.app.routeTable.filter(
      (route) => route.method !== 'HEAD' && route.permission !== null,
    );
    for (const route of routes) {
      const url = route.url
        .replace(':id', '00000000-0000-4000-8000-000000000000')
        .replace(':name', 'cats');
      for (const headers of [
        { upgrade: 'websocket' },
        { upgrade: 'websocket', connection: 'Upgrade' },
      ]) {
        const response = await t.app.inject({
          method: route.method as 'GET',
          url,
          payload: {},
          headers,
        });
        expect(response.statusCode, `${route.method} ${route.url} ${JSON.stringify(headers)}`).toBe(
          401,
        );
      }
    }
  });
});
