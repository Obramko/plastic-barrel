import { SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let spoolman: SimSpoolmanServer;

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer({
    filaments: [{ id: 1, name: 'Cat PLA Black', material: 'PLA', colourHex: '000000' }],
    spools: [
      {
        id: 11,
        filamentId: 1,
        remainingG: 800,
        initialG: 1000,
        registered: '2026-10-01T10:00:00Z',
      },
    ],
  }).start();
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
});

afterAll(async () => {
  await t?.close();
  await spoolman?.close();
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

describe('external service routes', () => {
  let id: string;

  it('lists no service and says Spoolman is unconfigured on a new farm', async () => {
    const listed = await send('GET', '/api/external-services', operator);
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toEqual({
      services: [],
      spoolman: { status: 'unconfigured', readAt: null, filaments: null, spools: null },
      printers: [],
    });
  });

  it('adding a Spoolman needs settings.manage', async () => {
    const refused = await send('POST', '/api/external-services', operator, {
      type: 'spoolman',
      name: 'Shelf Spoolman',
      url: spoolman.url,
    });
    expect(refused.statusCode).toBe(403);
  });

  it('adds the farm’s Spoolman and reads it', async () => {
    const created = await send('POST', '/api/external-services', admin, {
      type: 'spoolman',
      name: 'Shelf Spoolman',
      url: spoolman.url,
    });
    expect(created.statusCode).toBe(201);
    id = created.json().id;
    expect(created.json()).toEqual({
      id,
      type: 'spoolman',
      name: 'Shelf Spoolman',
      url: spoolman.url,
      username: null,
      passwordSet: false,
      insecure: false,
    });
    const listed = (await send('GET', '/api/external-services', operator)).json();
    expect(listed.services).toEqual([created.json()]);
    expect(listed.spoolman).toEqual({
      status: 'available',
      readAt: t.clock.now().toISOString(),
      filaments: 1,
      spools: 1,
    });
  });

  it('a second Spoolman is refused with spoolman_exists', async () => {
    const second = await send('POST', '/api/external-services', admin, {
      type: 'spoolman',
      name: 'Attic Spoolman',
      url: spoolman.url,
    });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({
      code: 'spoolman_exists',
      error:
        'The farm already has a Spoolman. Filament and spool numbers of two Spoolman instances overlap, so the farm works with one.',
    });
  });

  it('tests the connection', async () => {
    const tested = await send('POST', `/api/external-services/${id}/test`, admin);
    expect(tested.json()).toEqual({ ok: true, version: '0.22.1', error: null });
    spoolman.setDown(true);
    const down = await send('POST', `/api/external-services/${id}/test`, admin);
    expect(down.json()).toMatchObject({ ok: false, version: null });
    expect(down.json().error).toMatch(/503/);
    spoolman.setDown(false);
  });

  it('a changed address drops the cache and reads again', async () => {
    const before = spoolman.requests.length;
    await send('GET', '/api/external-services', operator);
    expect(spoolman.requests.length).toBe(before);
    const changed = await send('PATCH', `/api/external-services/${id}`, admin, {
      url: `${spoolman.url}/`,
    });
    expect(changed.json().url).toBe(`${spoolman.url}/`);
    await send('GET', '/api/external-services', operator);
    // The filaments, the spools and the archived ones the grams left are corrected from.
    expect(spoolman.requests.length).toBe(before + 3);
  });

  it('deletes the Spoolman', async () => {
    expect((await send('DELETE', `/api/external-services/${id}`, admin)).statusCode).toBe(204);
    expect((await send('DELETE', `/api/external-services/${id}`, admin)).statusCode).toBe(404);
    expect((await send('GET', '/api/external-services', operator)).json().spoolman.status).toBe(
      'unconfigured',
    );
  });
});

describe('a Spoolman behind HTTP Basic', () => {
  let guarded: SimSpoolmanServer;
  let app: TestApp;
  let session: string;
  let id: string;
  const PASSWORD = 'tuna-treats-42';

  beforeAll(async () => {
    guarded = await new SimSpoolmanServer({
      filaments: [{ id: 1, name: 'Cat PLA Black', material: 'PLA', colourHex: '000000' }],
      spools: [],
      login: { username: 'whiskers', password: PASSWORD },
    }).start();
    app = await createTestApp();
    await app.createUser('whiskers', 'purr-purr', ['admin']);
    session = await app.login('whiskers', 'purr-purr');
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await guarded?.close();
  });

  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
  ) =>
    app.app.inject({
      method,
      url,
      cookies: { pb_session: session },
      ...(payload === undefined ? {} : { payload }),
    });

  it('with the right password the farm reads it, and the API never sends the password back', async () => {
    const created = await call('POST', '/api/external-services', {
      type: 'spoolman',
      name: 'Guarded Spoolman',
      url: guarded.url,
      username: 'whiskers',
      password: PASSWORD,
    });
    expect(created.statusCode).toBe(201);
    id = created.json().id;
    expect(created.json()).toMatchObject({
      username: 'whiskers',
      passwordSet: true,
      insecure: false,
    });
    const listed = await call('GET', '/api/external-services');
    expect(listed.json().spoolman.status).toBe('available');
    expect(listed.body).not.toContain(PASSWORD);
    expect(created.body).not.toContain(PASSWORD);
    const tested = await call('POST', `/api/external-services/${id}/test`);
    expect(tested.json()).toMatchObject({ ok: true, version: '0.22.1' });
  });

  it('an empty password keeps the stored one; a wrong one shows as rejected, not unavailable', async () => {
    await call('PATCH', `/api/external-services/${id}`, { name: 'Guarded', password: '' });
    expect((await call('POST', `/api/external-services/${id}/test`)).json().ok).toBe(true);
    await call('PATCH', `/api/external-services/${id}`, { password: 'kibble' });
    const listed = await call('GET', '/api/external-services');
    expect(listed.json().spoolman.status).toBe('rejected');
    const tested = await call('POST', `/api/external-services/${id}/test`);
    expect(tested.json()).toMatchObject({ ok: false });
    expect(tested.body).not.toContain('kibble');
  });

  it('a new address or login drops the stored password unless a new one comes with it', async () => {
    const moved = await call('PATCH', `/api/external-services/${id}`, { url: `${guarded.url}/` });
    expect(moved.json()).toMatchObject({ passwordSet: false });
    await call('PATCH', `/api/external-services/${id}`, { password: PASSWORD });
    const renamed = await call('PATCH', `/api/external-services/${id}`, { username: 'mittens' });
    expect(renamed.json()).toMatchObject({ passwordSet: false });
    const both = await call('PATCH', `/api/external-services/${id}`, {
      url: guarded.url,
      username: 'whiskers',
      password: PASSWORD,
    });
    expect(both.json()).toMatchObject({ passwordSet: true });
    expect((await call('POST', `/api/external-services/${id}/test`)).json().ok).toBe(true);
  });

  it('clearing the password is its own action', async () => {
    const cleared = await call('DELETE', `/api/external-services/${id}/password`);
    expect(cleared.json()).toMatchObject({ username: 'whiskers', passwordSet: false });
  });

  it('a password in the address is refused with a hint', async () => {
    const changed = await call('PATCH', `/api/external-services/${id}`, {
      url: guarded.url.replace('http://', 'http://whiskers:secret@'),
    });
    expect(changed.statusCode).toBe(400);
    expect(changed.json().code).toBe('spoolman_address_refused');
    expect(changed.json().error).toMatch(/Login and Password fields/);
  });

  it('warns when the password would travel as plain text', async () => {
    const changed = await call('PATCH', `/api/external-services/${id}`, {
      url: 'http://203.0.113.7:7912',
    });
    expect(changed.json().insecure).toBe(true);
  });
});

describe('an address of the farm’s choosing', () => {
  it('is saved outside the private networks too, and only a non-http address is refused', async () => {
    const created = await send('POST', '/api/external-services', admin, {
      type: 'spoolman',
      name: 'Far away',
      url: 'https://203.0.113.7:7912',
    });
    expect(created.statusCode).toBe(201);
    const refused = await send('PATCH', `/api/external-services/${created.json().id}`, admin, {
      url: 'ftp://203.0.113.7',
    });
    expect(refused.statusCode).toBe(400);
    await send('DELETE', `/api/external-services/${created.json().id}`, admin);
  });
});
