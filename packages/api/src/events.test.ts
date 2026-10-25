import { emptySnapshot, type FarmNotification, type PrinterView } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let base: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('tiger', 'roar-roar', ['operator']);
  const address = await t.app.listen({ port: 0, host: '127.0.0.1' });
  base = address.replace('http', 'ws');
});

afterAll(async () => {
  await t?.close();
});

function view(name: string): PrinterView {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name,
    tags: [],
    grid: null,
    mode: 'auto',
    needsCheck: null,
    state: 'idle',
    snapshot: emptySnapshot('online'),
    capabilities: [],
    remainingS: null,
  };
}

const notification: FarmNotification = {
  id: '00000000-0000-4000-8000-000000000002',
  kind: 'print_finished',
  printerId: '00000000-0000-4000-8000-000000000001',
  printerName: 'Mittens',
  createdAt: new Date('2026-10-26T04:00:00Z'),
};

async function open(
  headers: Record<string, string>,
): Promise<{ socket: WebSocket; messages: unknown[] }> {
  const socket = new WebSocket(`${base}/api/events`, { headers });
  const messages: unknown[] = [];
  socket.on('message', (data) => messages.push(JSON.parse(String(data))));
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  return { socket, messages };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

describe('event stream', () => {
  it('refuses an unauthenticated connection', async () => {
    await expect(open({})).rejects.toThrow(/401/);
  });

  it('streams printer updates and notifications to a viewer', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    const { socket, messages } = await open({ cookie: `pb_session=${cookie}` });
    await t.hooks.printerUpdated.promise(view('Mittens'));
    await t.hooks.notification.promise(notification);
    await settle();
    expect(messages).toContainEqual(
      expect.objectContaining({
        type: 'printer',
        printer: expect.objectContaining({ name: 'Mittens' }),
      }),
    );
    expect(messages).toContainEqual(expect.objectContaining({ type: 'notification' }));
    socket.close();
  });

  it('sends no printer updates to a token without printers.view', async () => {
    const cookie = await t.login('tiger', 'roar-roar');
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: cookie },
      payload: { name: 'notifier', permissions: ['notifications.view'] },
    });
    const { socket, messages } = await open({ authorization: `Bearer ${created.json().token}` });
    await t.hooks.printerUpdated.promise(view('Socks'));
    await t.hooks.notification.promise(notification);
    await settle();
    expect(messages.some((m) => (m as { type: string }).type === 'printer')).toBe(false);
    expect(messages).toContainEqual(expect.objectContaining({ type: 'notification' }));
    socket.close();
  });

  it('collapses a burst of updates for one printer into the latest state', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    const { socket, messages } = await open({ cookie: `pb_session=${cookie}` });
    await settle();
    messages.length = 0;
    for (let i = 1; i <= 10; i++) await t.hooks.printerUpdated.promise(view(`Tiger ${i}`));
    await new Promise((resolve) => setTimeout(resolve, 700));
    const printers = messages.filter((m) => (m as { type: string }).type === 'printer') as Array<{
      printer: PrinterView;
    }>;
    expect(printers.length).toBeLessThanOrEqual(2);
    expect(printers.at(-1)?.printer.name).toBe('Tiger 10');
    socket.close();
  });

  it('closes the stream when its token is revoked', async () => {
    const cookie = await t.login('tiger', 'roar-roar');
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: cookie },
      payload: { name: 'board', permissions: ['printers.view'] },
    });
    const { socket } = await open({ authorization: `Bearer ${created.json().token}` });
    const closed = new Promise<number>((resolve) => socket.once('close', (code) => resolve(code)));
    await t.app.inject({
      method: 'DELETE',
      url: `/api/tokens/${created.json().id}`,
      cookies: { pb_session: cookie },
    });
    expect(await closed).toBe(4401);
  });

  it('stops sending printers once the user loses printers.view', async () => {
    const ginger = await t.createUser('ginger', 'mew-mew-mew', ['viewer']);
    const cookie = await t.login('ginger', 'mew-mew-mew');
    const { socket, messages } = await open({ cookie: `pb_session=${cookie}` });
    await t.accounts.setUserRoles(ginger.id, []);
    await settle();
    await t.hooks.printerUpdated.promise(view('Ginger'));
    await settle();
    expect(messages.some((m) => (m as { type: string }).type === 'printer')).toBe(false);
    socket.close();
  });

  it('refuses a browser connection from another site', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    await expect(
      open({ cookie: `pb_session=${cookie}`, origin: 'http://cat-toys.example' }),
    ).rejects.toThrow(/403/);
  });

  it('accepts a browser connection from its own origin', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    const { socket } = await open({
      cookie: `pb_session=${cookie}`,
      origin: base.replace('ws', 'http'),
    });
    socket.close();
  });
});
