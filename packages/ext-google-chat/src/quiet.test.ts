import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { type FarmEvent, inQuietStretch, LinkCache, Notifier } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChatApi } from './chat-api.ts';
import { FakeChat } from './fake-chat.ts';
import { ChatOutbox, HeldInQuietHours, notifierOutbox } from './outbox.ts';
import { QuietDigest } from './quiet.ts';

let t: TestApp;
let fake: FakeChat;
let client: ReturnType<typeof createPlasticBarrelClient>;
let links: LinkCache;
let notifier: Notifier<string>;
const errors: unknown[] = [];
const held: unknown[] = [];
const ids: Record<string, string> = {};

// Whiskers is quiet now and lets danger ring; Ginger is quiet and does not; Tabby is never quiet;
// Pumpkin is quiet and nothing is for Pumpkin.
const WHISKERS = 'spaces/AAAAwhiskers';
const GINGER = 'spaces/AAAAginger';
const TABBY = 'spaces/AAAAtabby';
const PUMPKIN = 'spaces/AAAApumpkin';

const texts = (space: string) => fake.messagesIn(space).map((message) => message.text);

async function put(cookie: string, url: string, payload: object) {
  const response = await t.app.inject({
    method: 'PUT',
    url,
    cookies: { pb_session: cookie },
    payload,
  });
  expect(response.statusCode).toBe(200);
}

async function link(cookie: string, space: string, actor: string, token: string) {
  const code = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: cookie },
    payload: { channel: 'google-chat' },
  });
  const redeemed = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      channel: 'google-chat',
      address: space,
      code: code.json().code,
      chatKind: 'private',
      actor,
    },
  });
  expect(redeemed.statusCode).toBe(200);
}

/** Stores a notification for Whiskers and Ginger as the farm does, raised now. */
async function store(printerName: string, kind: string, reason: string | null = null) {
  t.clock.advance(60_000);
  return t.notifications.add({
    kind,
    printerId: null,
    printerName,
    reason,
    createdAt: t.clock.now(),
    recipientIds: [ids.whiskers ?? '', ids.ginger ?? ''],
  });
}

function event(kind: string, printerName: string, reason?: string): FarmEvent {
  return {
    id: crypto.randomUUID(),
    kind,
    printerId: null,
    printerName,
    ...(reason === undefined ? {} : { reason }),
    createdAt: t.clock.now().toISOString(),
  };
}

beforeAll(async () => {
  t = await createTestApp();
  // The clock stands at Monday 2026-10-26T03:00:00Z; everyone reads time in UTC.
  await t.createUser('tabby', 'purr-purr', ['admin']);
  ids.whiskers = (await t.createUser('whiskers', 'meow-meow', ['operator'])).id;
  ids.ginger = (await t.createUser('ginger', 'meow-meow', ['operator'])).id;
  await t.createUser('pumpkin', 'meow-meow', ['operator']);
  const admin = await t.login('tabby', 'purr-purr');
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'google-chat', permissions: ['channels.link', 'notifications.view'] },
  });
  const token = created.json().token as string;
  const night = [{ day: 1, from: '02:00', to: '07:00' }];
  const whiskers = await t.login('whiskers', 'meow-meow');
  const ginger = await t.login('ginger', 'meow-meow');
  const pumpkin = await t.login('pumpkin', 'meow-meow');
  await put(whiskers, '/api/me/quiet-hours', { weekly: night, dangerRings: true });
  await put(ginger, '/api/me/quiet-hours', { weekly: night, dangerRings: false });
  await put(pumpkin, '/api/me/quiet-hours', { weekly: night, dangerRings: false });
  await link(whiskers, WHISKERS, 'users/2001', token);
  await link(ginger, GINGER, 'users/2002', token);
  await link(admin, TABBY, 'users/2003', token);
  await link(pumpkin, PUMPKIN, 'users/2004', token);
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  client = createPlasticBarrelClient(baseUrl, { token });
  fake = await FakeChat.start();
  links = new LinkCache(client, 0, 'google-chat');
  const outbox = new ChatOutbox({
    chat: new ChatApi({
      root: fake.url,
      tokens: { get: async () => 'ya29.test', invalidate: () => {} },
      gapMs: 0,
    }),
    holds: async (address) => inQuietStretch(await links.get(address), t.clock.now()),
  });
  notifier = new Notifier<string>({
    links,
    ...notifierOutbox(outbox),
    onError: (error) => (error instanceof HeldInQuietHours ? held : errors).push(error),
  });
}, 30_000);

afterAll(async () => {
  await fake?.stop();
  await t?.close();
});

const digest = () =>
  new QuietDigest({
    client,
    links,
    digest: (address, events) => notifier.digest(address, events),
    clock: t.clock,
    onError: (error) => errors.push(error),
  });

describe('quiet hours in Google Chat', () => {
  it('holds ordinary messages, lets danger ring for whoever kept it, and sends what is open at the end', async () => {
    const watching = digest();
    await watching.tick();

    // Something ordinary in the night: held for the quiet, sent to Tabby.
    await notifier.push(event('print_finished', 'Luna'));
    await notifier.stop();
    expect(texts(WHISKERS)).toEqual([]);
    expect(texts(GINGER)).toEqual([]);
    expect(texts(TABBY)).toEqual(['Luna: print finished']);
    expect(held.length).toBeGreaterThan(0);

    // Danger rings at once for Whiskers, who kept it ringing, and waits for Ginger.
    await notifier.push(event('printer_warning', 'Tiger', 'driver_overheating'));
    await notifier.stop();
    expect(texts(WHISKERS)).toHaveLength(1);
    expect(texts(GINGER)).toEqual([]);

    // What the core holds for them: Luna finished, Mittens ran out, Biscuit closed in the night,
    // Tiger's danger.
    await store('Luna', 'print_finished');
    await store('Mittens', 'print_paused', 'runout');
    const closed = await store('Biscuit', 'print_finished');
    await store('Tiger', 'printer_warning', 'driver_overheating');
    await t.notifications.close([closed.id], 'plate_cleared', t.clock.now());

    // A restart in the night: a new watcher that remembers nothing loses nothing.
    const restarted = digest();
    await restarted.tick();
    t.clock.set(new Date('2026-10-26T07:01:00Z'));
    links.invalidate();
    await restarted.tick();

    const whiskers = texts(WHISKERS);
    expect(whiskers).toHaveLength(2);
    expect(whiskers[1]).toBe(
      '2 notifications:\nLuna: print finished\nMittens: print paused, out of filament',
    );
    const ginger = texts(GINGER);
    expect(ginger).toHaveLength(1);
    expect(ginger[0]).toMatch(/^3 notifications:\nLuna: print finished\nMittens: .*\nTiger: /);
    // Nothing was open for Pumpkin, so nothing was sent; Tabby was never quiet.
    expect(texts(PUMPKIN)).toEqual([]);
    expect(texts(TABBY)).toEqual([
      'Luna: print finished',
      'Tiger: a stepper driver is overheating',
    ]);

    // The next look sends nothing more.
    await restarted.tick();
    expect(texts(WHISKERS)).toHaveLength(2);
    expect(errors).toEqual([]);
    await watching.stop();
  });
});
