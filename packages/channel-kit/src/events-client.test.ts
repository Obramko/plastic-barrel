import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import type { FarmNotification } from '@plastic-barrel/core';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EventsClient, type FarmEvent, type VisitForecast } from './events-client.ts';

let t: TestApp;
let baseUrl: string;
let token: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  const admin = await t.login('whiskers', 'purr-purr');
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link', 'notifications.view'] },
  });
  token = created.json().token;
  baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
});

afterAll(async () => {
  await t?.close();
});

/** Stores a notification the way the farm does; the caller decides whether the stream sees it. */
async function store(printerName: string): Promise<FarmNotification> {
  t.clock.advance(1000);
  const record = await t.notifications.add({
    kind: 'print_finished',
    printerId: null,
    printerName,
    reason: null,
    createdAt: t.clock.now(),
  });
  return {
    ...record,
    kind: 'print_finished',
    printerId: '',
    reason: null,
    closedReason: null,
    shelf: 'visit',
  };
}

async function until(check: () => boolean): Promise<void> {
  // Up to 10 s: the reconnect and the backfill take a while on a loaded machine.
  for (let i = 0; i < 1000; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('condition never became true');
}

function connect(
  delivered: FarmEvent[],
  pingMs?: number,
  closed: Array<{ id: string; closedReason: string }> = [],
  rememberMs?: number,
): EventsClient {
  return new EventsClient({
    baseUrl,
    token,
    client: createPlasticBarrelClient(baseUrl, { token }),
    onNotification: (event) => delivered.push(event),
    onClosed: (closing) => closed.push(closing),
    ...(rememberMs === undefined ? {} : { rememberMs }),
    backoffInitialMs: 20,
    backoffMaxMs: 80,
    ...(pingMs === undefined ? {} : { pingMs }),
  });
}

describe('EventsClient', () => {
  it('says when someone is on the way or stops being on it, and once on connect', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: await t.login('whiskers', 'purr-purr') },
      payload: { name: 'telegram-printers', permissions: ['notifications.view', 'printers.view'] },
    });
    const viewing = created.json().token as string;
    let heard = 0;
    const events = new EventsClient({
      baseUrl,
      token: viewing,
      client: createPlasticBarrelClient(baseUrl, { token: viewing }),
      onNotification: () => {},
      onOnMyWay: () => {
        heard += 1;
      },
    });
    await events.start();
    await until(() => heard === 1);
    const whiskers = await t.accounts.findUserByUsername('whiskers');
    await t.farm.goOnMyWay({
      by: { userId: whiskers?.id ?? '', username: 'whiskers' },
      forS: 60,
      via: 'web',
    });
    await until(() => heard === 2);
    await t.farm.cancelOnMyWay(whiskers?.id ?? '');
    await until(() => heard === 3);
    await events.stop();
  });

  it('hands over the forecast of the visits on connect', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: await t.login('whiskers', 'purr-purr') },
      payload: { name: 'telegram-visits', permissions: ['notifications.view', 'printers.view'] },
    });
    const viewing = created.json().token as string;
    const forecasts: VisitForecast[] = [];
    const events = new EventsClient({
      baseUrl,
      token: viewing,
      client: createPlasticBarrelClient(baseUrl, { token: viewing }),
      onNotification: () => {},
      onVisits: (forecast) => forecasts.push(forecast),
    });
    await events.start();
    await until(() => forecasts.length === 1);
    expect(forecasts[0]).toMatchObject({ locations: expect.any(Array), advice: {} });
    expect(typeof forecasts[0]?.computedAt).toBe('string');
    await events.stop();
  });

  it('delivers notifications from the event stream', async () => {
    const delivered: FarmEvent[] = [];
    const events = connect(delivered);
    await events.start();
    const stored = await store('Mittens');
    await t.hooks.notification.promise(stored);
    await until(() => delivered.length === 1);
    expect(delivered[0]).toMatchObject({
      id: stored.id,
      kind: 'print_finished',
      printerName: 'Mittens',
    });
    await events.stop();
  });

  it('catches up after a dropped connection without repeating what it sent', async () => {
    const delivered: FarmEvent[] = [];
    const events = connect(delivered);
    await events.start();
    const first = await store('Socks');
    await t.hooks.notification.promise(first);
    await until(() => delivered.length === 1);

    // Stored while the stream is down: the client only learns about it from the backfill.
    const missed = await store('Tiger');
    for (const socket of t.app.websocketServer.clients) socket.terminate();
    await until(() => delivered.length >= 2);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(delivered.map((event) => event.id)).toEqual([first.id, missed.id]);
    await events.stop();
  });

  it('does not deliver notifications that happened before it first connected', async () => {
    await store('Ginger');
    const delivered: FarmEvent[] = [];
    const events = connect(delivered);
    await events.start();
    for (const socket of t.app.websocketServer.clients) socket.terminate();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(delivered).toEqual([]);
    await events.stop();
  });

  it('notices a connection that went silent and catches up after reconnecting', async () => {
    const delivered: FarmEvent[] = [];
    const events = connect(delivered, 50);
    await events.start();
    // Stop reading on the server side: no pongs, no close, like a dead NAT entry.
    const stalled = [...t.app.websocketServer.clients];
    for (const socket of stalled)
      (socket as unknown as { _socket: { pause(): void } })._socket.pause();
    const missed = await store('Pepper');
    await until(() => delivered.some((event) => event.id === missed.id));
    await events.stop();
    for (const socket of stalled) socket.terminate();
  });

  it('hands over a closing from the event stream', async () => {
    const delivered: FarmEvent[] = [];
    const closed: Array<{ id: string; closedReason: string }> = [];
    const events = connect(delivered, undefined, closed);
    await events.start();
    const stored = await store('Whiskers');
    await t.hooks.notification.promise(stored);
    await until(() => delivered.length === 1);
    await t.hooks.notificationClosed.promise({
      ...stored,
      closedAt: t.clock.now(),
      closedReason: 'plate_cleared',
    });
    await until(() => closed.length === 1);
    expect(closed).toEqual([
      { id: stored.id, closedReason: 'plate_cleared', closedAt: expect.any(String) },
    ]);
    await events.stop();
  });

  it('catches up on closings missed while the stream was down, once each', async () => {
    const delivered: FarmEvent[] = [];
    const closed: Array<{ id: string; closedReason: string }> = [];
    const events = connect(delivered, undefined, closed);
    await events.start();
    const seen = await store('Whiskers');
    await t.hooks.notification.promise(seen);
    await until(() => delivered.length === 1);
    // Both close while the stream is down; the second was never delivered.
    const unseen = await store('Socks');
    await t.notifications.close([seen.id, unseen.id], 'plate_cleared', t.clock.now());
    for (const socket of t.app.websocketServer.clients) socket.terminate();
    await until(() => closed.length === 1);
    for (const socket of t.app.websocketServer.clients) socket.terminate();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(closed).toEqual([
      { id: seen.id, closedReason: 'plate_cleared', closedAt: expect.any(String) },
    ]);
    expect(delivered.map((event) => event.printerName)).toEqual(['Whiskers']);
    await events.stop();
  });

  it('hands over a closing long after the notification was delivered', async () => {
    const delivered: FarmEvent[] = [];
    const closed: Array<{ id: string; closedReason: string }> = [];
    // Repeats are remembered only briefly here; closings must outlive that.
    const events = connect(delivered, undefined, closed, 50);
    await events.start();
    const whiskers = await store('Whiskers');
    await t.hooks.notification.promise(whiskers);
    await until(() => delivered.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const socks = await store('Socks');
    await t.hooks.notification.promise(socks);
    await until(() => delivered.length === 2);
    await t.hooks.notificationClosed.promise({
      ...whiskers,
      closedAt: t.clock.now(),
      closedReason: 'plate_cleared',
    });
    await until(() => closed.length === 1);
    expect(closed).toEqual([
      { id: whiskers.id, closedReason: 'plate_cleared', closedAt: expect.any(String) },
    ]);
    await events.stop();
  });
});
