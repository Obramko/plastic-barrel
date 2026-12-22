import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
const sims: MoonrakerSim[] = [];
const ids: Record<string, string> = {};
const users: Record<string, string> = {};
const sessions: Record<string, string> = {};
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

interface Message {
  address: string;
  state: string;
  ring: boolean;
  noNeedToGo: boolean;
  you: boolean;
  buttons: string[];
  printers: Array<{ name: string; action: string }>;
  cleared: number;
}

/** The feed by chat address: Ann's chat is 4001, Bob's 4002, the group -4003. */
async function feed(): Promise<Record<string, Message[]>> {
  const response = await t.app.inject({
    method: 'GET',
    url: '/api/channel-links/visit-messages?channel=telegram',
    headers: { authorization: `Bearer ${extensionToken}` },
  });
  expect(response.statusCode).toBe(200);
  const byChat: Record<string, Message[]> = {};
  for (const message of response.json() as Message[]) {
    byChat[message.address] = [...(byChat[message.address] ?? []), message];
  }
  return byChat;
}

async function answer(address: string, what: 'decline' | 'postpone' | 'going-now') {
  return t.app.inject({
    method: 'POST',
    url: `/api/channel-links/telegram/${address}/visit/${what}`,
    headers: { authorization: `Bearer ${extensionToken}` },
  });
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  const farmId = (await t.locations.list())[0]?.id ?? '';
  // Ann and Bob are on shift all Monday; the clock stands on a Monday and the farm's zone is UTC.
  for (const name of ['ann', 'bob']) {
    const user = await t.createUser(name, 'meow-meow-meow', ['operator']);
    users[name] = user.id;
    await t.schedules.setPersonSchedule(
      user.id,
      farmId,
      [{ day: 1, from: '00:00', to: '23:59' }],
      t.clock.now(),
    );
    sessions[name] = await t.login(name, 'meow-meow-meow');
  }
  const admin = await t.login('whiskers', 'purr-purr');
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link', 'notifications.view'] },
  });
  extensionToken = token.json().token;
  await link(sessions.ann as string, '4001', 'private');
  await link(sessions.bob as string, '4002', 'private');
  await link(sessions.ann as string, '-4003', 'group');

  // Ann checks Ginger at 03:00: the last visit, and Ann acted today. Mittens and Tiger need a check
  // from 03:01.
  await addPrinter('Ginger');
  await t.farm.clearNeedsCheck([ids.Ginger as string], { userId: users.ann as string, via: 'bot' });
  t.clock.advance(60_000);
  await addPrinter('Mittens');
  await addPrinter('Tiger');
  t.clock.advance(60_000);
});

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

describe('GET /api/channel-links/visit-messages (notifications design 5)', () => {
  it('the call rings Ann’s chat and the group, and Bob sees it without a sound', async () => {
    const chats = await feed();
    expect(chats['4001']).toMatchObject([
      {
        state: 'time_to_go',
        ring: true,
        buttons: ['going', 'decline'],
        printers: [
          { name: 'Mittens', action: 'check' },
          { name: 'Tiger', action: 'check' },
        ],
      },
    ]);
    expect(chats['4002']).toMatchObject([{ state: 'time_to_go', ring: false }]);
    expect(chats['-4003']).toMatchObject([{ state: 'time_to_go', ring: true, buttons: ['going'] }]);
  });

  it('a group that follows another location hears nothing of this visit', async () => {
    const elsewhere = (await t.locations.create({ name: 'Workshop', timeZone: null })).id;
    const [farm] = await t.locations.list();
    await t.channels.setSettings('telegram', '-4003', { locationId: elsewhere });
    expect((await feed())['-4003']).toBeUndefined();
    await t.channels.setSettings('telegram', '-4003', { locationId: farm?.id });
    expect((await feed())['-4003']).toMatchObject([{ state: 'time_to_go' }]);
    await t.channels.setSettings('telegram', '-4003', {});
  });

  it('Ann’s Not going calls Bob at once', async () => {
    expect((await answer('4001', 'decline')).statusCode).toBe(204);
    const chats = await feed();
    expect(chats['4001']).toMatchObject([{ ring: false, buttons: ['going'] }]);
    expect(chats['4002']).toMatchObject([{ state: 'time_to_go', ring: true }]);
  });

  it('postponing is refused without a printer that follows soon', async () => {
    const refused = await answer('4002', 'postpone');
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('cannot_postpone');
  });

  it('Bob’s I’m going shows the clearing buttons to Bob and who goes to the others', async () => {
    const going = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/telegram/4002/on-my-way',
      headers: { authorization: `Bearer ${extensionToken}` },
    });
    expect(going.statusCode).toBe(200);
    const chats = await feed();
    expect(chats['4002']).toMatchObject([
      { state: 'on_the_way', you: true, buttons: ['clear', 'not_going'] },
    ]);
    // Ann declined, so she gets no "no need to go".
    expect(chats['4001']).toMatchObject([{ state: 'on_the_way', you: false, noNeedToGo: false }]);
  });

  it('the visit is done when every printer of it was checked', async () => {
    t.clock.advance(5 * 60_000);
    await t.farm.clearNeedsCheck([ids.Mittens as string, ids.Tiger as string], {
      userId: users.bob as string,
      via: 'bot',
    });
    const chats = await feed();
    expect(chats['4002']).toMatchObject([
      { state: 'done', cleared: 0, checked: 2, spoolsReplaced: 0, resumed: 0 },
    ]);
  });
});
