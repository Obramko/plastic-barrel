import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
const sims: MoonrakerSim[] = [];
const ids: Record<string, string> = {};
let socks: string;
let extensionToken: string;

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Adds a printer behind its own simulator and waits until it needs its first check. */
async function addPrinter(name: string): Promise<void> {
  const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sims.push(sim);
  const created = await t.printers.create({
    adapter: 'moonraker',
    name,
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  ids[name] = created.id;
  await t.farm.reload(created.id);
  await waitFor(() => t.farm.view(created.id)?.needsCheck !== null, `${name} online`);
}

async function link(session: string, address: string, chatKind: 'private' | 'group') {
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: session },
    payload: { channel: 'telegram' },
  });
  const redeemed = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${extensionToken}` },
    payload: { channel: 'telegram', address, code: created.json().code, chatKind },
  });
  expect(redeemed.statusCode).toBe(200);
}

type Reminder = {
  address: string;
  chatKind: string;
  language: string;
  visit: { shouldGoAt: string; printers: Array<{ name: string }> };
};

async function reminders(): Promise<Reminder[]> {
  const response = await t.app.inject({
    method: 'GET',
    url: '/api/channel-links/visit-reminders?channel=telegram',
    headers: { authorization: `Bearer ${extensionToken}` },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as Reminder[]).sort((a, b) => a.address.localeCompare(b.address));
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  // Socks is on shift all Monday (the clock stands on a Monday, the farm's zone is UTC), so their
  // private chat is reminded; the group chat is reminded whoever is on shift.
  const socksUser = await t.createUser('socks', 'meow-meow', ['operator']);
  await t.createUser('stray', 'hiss-hiss', []);
  const farmId = (await t.locations.list())[0]?.id ?? '';
  await t.schedules.setPersonSchedule(
    socksUser.id,
    farmId,
    [{ day: 1, from: '00:00', to: '23:59' }],
    t.clock.now(),
  );
  const admin = await t.login('whiskers', 'purr-purr');
  socks = await t.login('socks', 'meow-meow');
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link', 'notifications.view'] },
  });
  extensionToken = token.json().token;

  // Socks wants to be called at most every 30 minutes and reads Ukrainian; the farm calls at once.
  await t.app.inject({
    method: 'PUT',
    url: '/api/settings/mine',
    cookies: { pb_session: socks },
    payload: { visitIntervalMin: 30, language: 'uk' },
  });
  await link(socks, '3001', 'private');
  await link(socks, '-3002', 'group');
  await link(await t.login('stray', 'hiss-hiss'), '3003', 'private');

  // A check confirmed at 03:00 is the last visit; Tiger needs a check from 03:01.
  await addPrinter('Mittens');
  await t.farm.clearNeedsCheck([ids.Mittens as string], { userId: null, via: 'web' });
  t.clock.advance(60_000);
  await addPrinter('Tiger');
});

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

describe('GET /api/channel-links/visit-reminders', () => {
  it('reminds a group chat with the farm settings once its should-go time has come', async () => {
    expect(await reminders()).toEqual([
      {
        channel: 'telegram',
        address: '-3002',
        chatKind: 'group',
        language: 'en',
        location: { id: expect.any(String), name: 'Farm' },
        severalLocations: false,
        visit: {
          canGoAt: '2026-10-26T03:01:00.000Z',
          shouldGoAt: '2026-10-26T03:01:00.000Z',
          printers: [
            { id: ids.Tiger, name: 'Tiger', action: 'check', readyAt: '2026-10-26T03:01:00.000Z' },
          ],
        },
        onMyWay: null,
        quiet: false,
        repeatedAt: null,
      },
    ]);
  });

  it('reminds a private chat with its user’s settings and language', async () => {
    t.clock.advance(28 * 60_000);
    expect((await reminders()).map((reminder) => reminder.address)).toEqual(['-3002']);
    t.clock.advance(60_000);
    const due = await reminders();
    expect(due.map((reminder) => reminder.address)).toEqual(['-3002', '3001']);
    expect(due[1]).toMatchObject({
      chatKind: 'private',
      language: 'uk',
      visit: { shouldGoAt: '2026-10-26T03:30:00.000Z', printers: [{ name: 'Tiger' }] },
    });
  });

  it('reminds nobody during a clearing hold, and again once it has ended', async () => {
    const user = await t.accounts.findUserByUsername('whiskers');
    const by = { userId: user?.id ?? '', username: 'whiskers' };
    const endsAt = new Date(t.clock.now().getTime() + 30 * 60_000);
    await t.farm.setHold({ note: 'visitors on site', endsAt, by });
    expect(await reminders()).toEqual([]);
    t.clock.set(endsAt);
    expect((await reminders()).map((reminder) => reminder.address)).toEqual(['-3002', '3001']);
  });

  it('leaves out chats whose user cannot see printers', async () => {
    expect((await reminders()).some((reminder) => reminder.address === '3003')).toBe(false);
  });

  it('has nothing to remind of once the printers are seen to', async () => {
    await t.farm.clearNeedsCheck([ids.Tiger as string], { userId: null, via: 'web' });
    expect(await reminders()).toEqual([]);
  });

  it('is only for channel extensions', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links/visit-reminders?channel=telegram',
      cookies: { pb_session: socks },
    });
    expect(response.statusCode).toBe(403);
  });
});
