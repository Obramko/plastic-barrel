import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let admin: string;
let viewer: string;
let operator: string;

beforeAll(async () => {
  t = await createTestApp();
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('tiger', 'roar-roar', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
  operator = await t.login('tiger', 'roar-roar');
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

async function waitForOnline(id: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (t.farm.view(id)?.snapshot.klippy === 'ready') return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('printer never came online');
}

describe('printer routes', () => {
  let id: string;

  it('creates a printer without ever echoing its key', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: {
        name: 'Mittens',
        baseUrl: sim.url,
        apiKey: 'cat-key',
        tags: ['small'],
        grid: { x: 0, y: 1 },
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.body).not.toContain('cat-key');
    id = created.json().id;
    await waitForOnline(id);
    const list = await t.app.inject({
      method: 'GET',
      url: '/api/printers',
      cookies: { pb_session: viewer },
    });
    expect(list.body).not.toContain('cat-key');
    expect(list.json()[0]).toMatchObject({
      name: 'Mittens',
      tags: ['small'],
      grid: { x: 0, y: 1 },
    });
    expect(list.json()[0].snapshot.klippy).toBe('ready');
  });

  it('lets a viewer look but not change modes', async () => {
    const response = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${id}/mode`,
      cookies: { pb_session: viewer },
      payload: { mode: 'manual' },
    });
    expect(response.statusCode).toBe(403);
  });

  it('changes modes and clears checks for an operator', async () => {
    const mode = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${id}/mode`,
      cookies: { pb_session: operator },
      payload: { mode: 'manual' },
    });
    expect(mode.json().mode).toBe('manual');
    const cleared = await t.app.inject({
      method: 'POST',
      url: '/api/printers/needs-check/clear',
      cookies: { pb_session: operator },
      payload: { ids: [id] },
    });
    expect(cleared.json()[0].needsCheck).toBeNull();
    expect((await t.printers.get(id))?.needsCheck).toBeNull();
  });

  it('records a first-connection notification', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/notifications',
      cookies: { pb_session: viewer },
    });
    expect(response.json().map((n: { kind: string }) => n.kind)).toContain('needs_check');
    const ids = response.json().map((n: { id: string }) => n.id);
    await t.app.inject({
      method: 'POST',
      url: '/api/notifications/read',
      cookies: { pb_session: viewer },
      payload: { ids },
    });
    const unread = await t.app.inject({
      method: 'GET',
      url: '/api/notifications?unread=true',
      cookies: { pb_session: viewer },
    });
    expect(unread.json()).toEqual([]);
  });

  it('stores no API key when the request gives an empty one or null', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: { name: 'Pumpkin', baseUrl: sim.url, apiKey: null },
    });
    const pumpkin = created.json().id;
    expect(await t.printers.getSecret(pumpkin)).toBeNull();

    for (const apiKey of ['cat-key', null, 'cat-key', '']) {
      await t.app.inject({
        method: 'PATCH',
        url: `/api/printers/${pumpkin}`,
        cookies: { pb_session: admin },
        payload: { apiKey },
      });
      expect(await t.printers.getSecret(pumpkin)).toBe(apiKey === '' ? null : apiKey);
    }
    await t.app.inject({
      method: 'DELETE',
      url: `/api/printers/${pumpkin}`,
      cookies: { pb_session: admin },
    });
  });

  it('shows a manager where the printer connects, never its key', async () => {
    const shown = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}/connection`,
      cookies: { pb_session: admin },
    });
    expect(shown.statusCode).toBe(200);
    expect(shown.json()).toEqual({ adapter: 'moonraker', baseUrl: sim.url, hasApiKey: true });
    expect(shown.body).not.toContain('cat-key');

    for (const session of [viewer, operator]) {
      const refused = await t.app.inject({
        method: 'GET',
        url: `/api/printers/${id}/connection`,
        cookies: { pb_session: session },
      });
      expect(refused.statusCode).toBe(403);
    }

    await t.app.inject({
      method: 'PATCH',
      url: `/api/printers/${id}`,
      cookies: { pb_session: admin },
      payload: { apiKey: null },
    });
    const withoutKey = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}/connection`,
      cookies: { pb_session: admin },
    });
    expect(withoutKey.json().hasApiKey).toBe(false);

    const unknown = await t.app.inject({
      method: 'GET',
      url: '/api/printers/00000000-0000-4000-8000-000000000000/connection',
      cookies: { pb_session: admin },
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('updates and deletes a printer', async () => {
    const updated = await t.app.inject({
      method: 'PATCH',
      url: `/api/printers/${id}`,
      cookies: { pb_session: admin },
      payload: { name: 'Mittens II' },
    });
    expect(updated.json().name).toBe('Mittens II');
    const removed = await t.app.inject({
      method: 'DELETE',
      url: `/api/printers/${id}`,
      cookies: { pb_session: admin },
    });
    expect(removed.statusCode).toBe(204);
    expect(t.farm.view(id)).toBeNull();
    const missing = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}`,
      cookies: { pb_session: admin },
    });
    expect(missing.statusCode).toBe(404);
  });
});
