import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

// Seeing production needs a permission of its own, and the permission that changes a page shows it
// too (spec 6.2c). The lists the rest of the farm reads as a dictionary stay open.

let t: TestApp;
let farmId: string;
let ownerId: string;
const sessions: Record<string, string> = {};

/** A user who holds one role with exactly these permissions. */
async function holder(name: string, permissions: string[]): Promise<void> {
  await t.accounts.createRole(name, { labels: { en: name }, permissions });
  const user = await t.createUser(name, 'purr-purr-purr', [name]);
  if (name === 'owner') ownerId = user.id;
  sessions[name] = await t.login(name, 'purr-purr-purr');
}

beforeAll(async () => {
  t = await createTestApp();
  farmId = (await t.locations.list())[0]?.id ?? '';
  await holder('outsider', ['printers.view']);
  await holder('owner', ['printers.view']);
  for (const view of [
    'orders.view',
    'queues.view',
    'catalog.view',
    'stock.view',
    'rejects.view',
    'presence.view',
  ]) {
    await holder(view.replace('.', '_'), [view]);
  }
  await holder('order_maker', ['orders.manage']);
  await holder('writer', [
    'orders.manage',
    'catalog.manage',
    'stock.adjust',
    'prints.reject',
    'presence.manage',
    'tokens.own',
  ]);
});

afterAll(async () => {
  await t?.close();
});

const send = (method: 'GET' | 'POST', url: string, who: string, payload?: object) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: sessions[who] ?? '' },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });

const missing = randomUUID();

/** The url with its placeholders filled in. */
const fill = (url: string) =>
  url.replace(':id', missing).replace(':location', farmId).replace(':user', ownerId);

/** Each closed read, with the holder of its view; an unknown id answers 404 once the read is allowed. */
const CLOSED: Array<{ url: string; view: string; method?: 'POST'; payload?: object }> = [
  { url: '/api/orders', view: 'orders_view' },
  { url: '/api/orders/:id', view: 'orders_view' },
  { url: '/api/orders/:id/settings', view: 'orders_view' },
  { url: '/api/stock', view: 'stock_view' },
  { url: '/api/stock/lots', view: 'stock_view' },
  { url: '/api/stock/movements', view: 'stock_view' },
  { url: '/api/parts/:id', view: 'catalog_view' },
  { url: '/api/products/:id', view: 'catalog_view' },
  { url: '/api/plates/:id', view: 'catalog_view' },
  { url: '/api/plate-versions/:id/files', view: 'catalog_view' },
  {
    url: '/api/colour-rules/preview',
    view: 'catalog_view',
    method: 'POST',
    payload: { values: [] },
  },
  { url: '/api/print-runs?details=any', view: 'rejects_view' },
  { url: '/api/print-runs/details-count', view: 'rejects_view' },
  {
    url: '/api/schedules/week?locationId=:location&from=2026-11-09',
    view: 'presence_view',
  },
  { url: '/api/schedules/users/:user/:location', view: 'presence_view' },
];

describe('production view permissions', () => {
  it.each(CLOSED)('$url is refused without its view', async ({ url, method, payload }) => {
    const answer = await send(method ?? 'GET', fill(url), 'outsider', payload);
    expect(answer.statusCode).toBe(403);
    expect(answer.json().code).toBe('missing_permission');
  });

  it.each(CLOSED)('$url is allowed with its view', async ({ url, view, method, payload }) => {
    const answer = await send(method ?? 'GET', fill(url), view, payload);
    expect(answer.statusCode).not.toBe(403);
    expect(answer.statusCode).toBeLessThan(500);
  });

  it.each(CLOSED)(
    '$url is allowed with the permission that changes it',
    async ({ url, method, payload }) => {
      const answer = await send(method ?? 'GET', fill(url), 'writer', payload);
      expect(answer.statusCode).not.toBe(403);
      expect(answer.statusCode).toBeLessThan(500);
    },
  );

  it.each([
    '/api/parts',
    '/api/products',
    '/api/plates',
    '/api/named-colours',
    '/api/filament-profiles',
    '/api/customers',
    '/api/queues',
    '/api/print-runs',
    '/api/print-runs?open=true',
  ])('%s stays open as a dictionary', async (url) => {
    expect((await send('GET', url, 'outsider')).statusCode).toBe(200);
  });

  it('presence.view lists everyone’s date exceptions', async () => {
    const added = await send('POST', '/api/schedules/exceptions', 'writer', {
      locationId: farmId,
      userId: ownerId,
      date: '2026-11-10',
      kind: 'off',
    });
    expect(added.statusCode).toBe(201);
    const answer = await send(
      'GET',
      fill('/api/schedules/exceptions?locationId=:location&from=2026-11-09&to=2026-11-15'),
      'presence_view',
    );
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject([{ userId: ownerId, date: '2026-11-10' }]);
  });

  it('the order form previews colour rules with orders.manage', async () => {
    const answer = await send('POST', '/api/colour-rules/preview', 'order_maker', {
      values: [],
    });
    expect(answer.statusCode).not.toBe(403);
  });

  it('a token keeps a view its write permission includes', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: sessions.writer ?? '' },
      payload: { name: 'order bot', permissions: ['orders.manage'] },
    });
    expect(created.statusCode).toBe(201);
    const answer = await t.app.inject({
      method: 'GET',
      url: '/api/orders',
      headers: { authorization: `Bearer ${created.json().token}` },
    });
    expect(answer.statusCode).toBe(200);
  });

  it('/api/auth/me reports the views a held permission includes', async () => {
    const me = await send('GET', '/api/auth/me', 'writer');
    expect(me.json().permissions).toEqual(
      expect.arrayContaining(['orders.view', 'catalog.view', 'stock.view', 'rejects.view']),
    );
  });
});
