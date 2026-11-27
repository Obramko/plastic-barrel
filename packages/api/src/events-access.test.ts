import { emptySnapshot, type PrinterView } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { Principal } from './auth/plugin.ts';
import { createTestApp, type TestApp } from './test-app.ts';

// Streams re-check their credentials only once a minute here, so whatever a test sees within a
// second came from the account change itself.
let t: TestApp;
let base: string;
let admin: string;

beforeAll(async () => {
  t = await createTestApp({ eventsRecheckMs: 60_000 });
  await t.createUser('mittens', 'boss-boss', ['admin']);
  admin = await t.login('mittens', 'boss-boss');
  await t.accounts.createRole('kitten', {
    labels: { en: 'Kitten' },
    permissions: ['printers.view', 'tokens.own'],
  });
  base = (await t.app.listen({ port: 0, host: '127.0.0.1' })).replace('http', 'ws');
});

afterAll(async () => {
  await t?.close();
});

async function stream(username: string, password: string) {
  const cookie = await t.login(username, password);
  const socket = new WebSocket(`${base}/api/events`, {
    headers: { cookie: `pb_session=${cookie}` },
  });
  const messages: Array<{ type: string }> = [];
  const closed = new Promise<number>((resolve) => socket.once('close', (code) => resolve(code)));
  socket.on('message', (data) => messages.push(JSON.parse(String(data))));
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  return { socket, messages, closed, cookie };
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
const meChanged = (messages: Array<{ type: string }>) =>
  messages.filter((message) => message.type === 'me_changed').length;

function view(name: string): PrinterView {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name,
    tags: [],
    place: null,
    location: { id: 'farm', name: 'Farm' },
    power: null,
    spool: null,
    profileId: null,
    photo: null,
    hiddenTemperatureSeries: [],
    hiddenCameras: [],
    filesFromPrinterId: null,
    mode: 'auto',
    needsCheck: null,
    state: 'idle',
    snapshot: emptySnapshot('online'),
    capabilities: [],
    cameras: [],
    cameraAccess: 'server',
    remainingS: null,
    endsAt: null,
    waitingSince: null,
    coolingUntil: null,
    coolingS: 0,
    warnings: [],
    bedLevel: {
      enabled: false,
      availability: 'unknown',
      limitMm: 0.5,
      quickLimitMm: 1,
      latest: { quick: null, controlled: null },
      running: null,
      overdueDays: null,
    },
  };
}

describe('event stream access after account changes', () => {
  it('tells a user at once when their roles change, and nobody else', async () => {
    const socks = await t.createUser('socks', 'meow-meow', ['kitten']);
    await t.createUser('luna', 'purr-purr', ['kitten']);
    const mine = await stream('socks', 'meow-meow');
    const other = await stream('luna', 'purr-purr');
    const changed = await t.app.inject({
      method: 'PATCH',
      url: `/api/users/${socks.id}`,
      cookies: { pb_session: admin },
      payload: { roles: ['kitten', 'operator'] },
    });
    expect(changed.statusCode).toBe(200);
    await waitFor(() => meChanged(mine.messages) === 1, 'me_changed on my stream');
    await settle();
    expect(meChanged(other.messages)).toBe(0);
    mine.socket.close();
    other.socket.close();
  });

  it('stops sending printers at once when a role loses printers.view', async () => {
    await t.accounts.updateRole('kitten', {
      labels: { en: 'Kitten' },
      permissions: ['printers.view', 'tokens.own'],
    });
    await t.createUser('tiger', 'roar-roar', ['kitten']);
    const tiger = await stream('tiger', 'roar-roar');
    const changed = await t.app.inject({
      method: 'PUT',
      url: '/api/roles/kitten',
      cookies: { pb_session: admin },
      payload: { permissions: ['tokens.own'] },
    });
    expect(changed.statusCode).toBe(200);
    await waitFor(() => meChanged(tiger.messages) === 1, 'me_changed after the role change');
    tiger.messages.length = 0;
    await t.hooks.printerUpdated.promise(view('Whiskers'));
    await settle();
    expect(tiger.messages.filter((message) => message.type === 'printer')).toEqual([]);
    tiger.socket.close();
  });

  it('closes the streams of a deleted user at once', async () => {
    const oreo = await t.createUser('oreo', 'mrow-mrow', ['kitten']);
    const stream_ = await stream('oreo', 'mrow-mrow');
    await t.app.inject({
      method: 'DELETE',
      url: `/api/users/${oreo.id}`,
      cookies: { pb_session: admin },
    });
    const code = await Promise.race([
      stream_.closed,
      new Promise((resolve) => setTimeout(() => resolve('still open'), 1000)),
    ]);
    expect(code).toBe(4401);
  });

  it('closes the streams of the sessions a password change ends at once, and keeps its own', async () => {
    await t.createUser('biscuit', 'biscuit-tin', ['kitten']);
    const laptop = await stream('biscuit', 'biscuit-tin');
    const phone = await stream('biscuit', 'biscuit-tin');
    const changed = await t.app.inject({
      method: 'POST',
      url: '/api/auth/password',
      cookies: { pb_session: phone.cookie },
      payload: {
        currentPassword: 'biscuit-tin',
        newPassword: 'biscuit-box',
        endOtherSessions: true,
      },
    });
    expect(changed.statusCode).toBe(204);
    const code = await Promise.race([
      laptop.closed,
      new Promise((resolve) => setTimeout(() => resolve('still open'), 1000)),
    ]);
    expect(code).toBe(4401);
    await settle();
    expect(phone.socket.readyState).toBe(WebSocket.OPEN);
    phone.socket.close();
  });

  it('keeps the rights of the latest re-check when an older one finishes after it', async () => {
    await t.accounts.createRole('tabby', {
      labels: { en: 'Tabby' },
      permissions: ['printers.view', 'tokens.own'],
    });
    await t.createUser('ginger', 'hiss-hiss', ['tabby']);
    const ginger = await stream('ginger', 'hiss-hiss');
    // Stream re-checks wait for a release, so the test decides the order they finish in.
    const authenticate = t.app.authenticate;
    const held: Array<{ read: Promise<Principal | null>; release: () => void }> = [];
    t.app.authenticate = (request) => {
      const read = authenticate.call(t.app, request);
      if (request.url !== '/api/events') return read;
      const { promise, resolve } = Promise.withResolvers<void>();
      held.push({ read, release: resolve });
      return promise.then(() => read);
    };
    const putRole = (name: string, permissions: string[]) =>
      t.app.inject({
        method: 'PUT',
        url: `/api/roles/${name}`,
        cookies: { pb_session: admin },
        payload: { labels: { en: name }, permissions },
      });
    try {
      // An unrelated change starts a re-check that reads Ginger's rights while she still has them.
      await t.accounts.createRole('scratcher', { labels: { en: 'Scratcher' } });
      expect((await putRole('scratcher', ['tokens.own'])).statusCode).toBe(200);
      const older = held.splice(0);
      await Promise.all(older.map((check) => check.read));
      // Then her role loses printers.view, and the newer re-check finishes first.
      expect((await putRole('tabby', ['tokens.own'])).statusCode).toBe(200);
      const newer = held.splice(0);
      for (const check of newer) check.release();
      await waitFor(() => meChanged(ginger.messages) === 1, 'me_changed after the role change');
      for (const check of older) check.release();
      await settle();
      expect(meChanged(ginger.messages)).toBe(1);
      ginger.messages.length = 0;
      await t.hooks.printerUpdated.promise(view('Whiskers'));
      await settle();
      expect(ginger.messages.filter((message) => message.type === 'printer')).toEqual([]);
    } finally {
      t.app.authenticate = authenticate;
      for (const check of held) check.release();
      ginger.socket.close();
    }
  });

  it('drops a held-back visit when the stream loses printers.view', async () => {
    await t.accounts.createRole('calico', {
      labels: { en: 'Calico' },
      permissions: ['printers.view', 'tokens.own'],
    });
    await t.createUser('pumpkin', 'mew-mew', ['calico']);
    const pumpkin = await stream('pumpkin', 'mew-mew');
    const session = await t.login('pumpkin', 'mew-mew');
    const visits = () => pumpkin.messages.filter((message) => message.type === 'visit').length;
    await waitFor(() => visits() === 1, 'the visit on connect');
    // A new interval changes the visit within the throttle window, so it waits for the window.
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: session },
      payload: { visitIntervalMin: 60 },
    });
    await t.app.inject({
      method: 'PUT',
      url: '/api/roles/calico',
      cookies: { pb_session: admin },
      payload: { permissions: ['tokens.own'] },
    });
    await waitFor(() => meChanged(pumpkin.messages) === 1, 'me_changed after the role change');
    const seen = pumpkin.messages.length;
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(pumpkin.messages.slice(seen)).toEqual([]);
    pumpkin.socket.close();
  });
});
