import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

/**
 * The greeting of the visit message (notifications design 5.8). The clock of a test app stands at
 * Monday 2026-10-26T03:00:00Z and the farm's zone is UTC. Ann works 08:00 to 18:00 with lunch from
 * 12:00 to 13:00; Bob works 19:00 to 23:00; Tom and Kit work 21:00 to 23:00.
 */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let t: TestApp;
let token: string;
const sims: MoonrakerSim[] = [];
const ids: Record<string, string> = {};
const users: Record<string, string> = {};
const prints: Array<{ id: string; sim: MoonrakerSim; totalS: number; doneS: number }> = [];

interface Greeting {
  head: string;
  whileNobody: Array<{ kind: string; detail: string | null; printers: string[]; at: string }>;
  nothingHappened: boolean;
}

interface Message {
  address: string;
  state: string;
  ring: boolean;
  at: string | null;
  greeting: Greeting | null;
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function addPrinter(name: string): Promise<MoonrakerSim> {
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
  return sim;
}

async function report(print: (typeof prints)[number]): Promise<void> {
  print.sim.setStatus({
    print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: print.doneS },
    virtual_sdcard: { progress: 0.01 },
  });
  const remainingS = print.totalS - print.doneS;
  if (remainingS <= 0) {
    print.sim.setStatus({
      print_stats: {
        state: 'complete',
        filename: 'laser-mouse.gcode',
        print_duration: print.totalS,
      },
      virtual_sdcard: { progress: 1 },
    });
    await waitFor(() => t.farm.view(print.id)?.remainingS === null, 'the print end');
    return;
  }
  await waitFor(() => t.farm.view(print.id)?.remainingS === remainingS, 'the print ETA');
}

async function addPrinting(name: string, remainingS: number): Promise<void> {
  const sim = await addPrinter(name);
  const id = ids[name] as string;
  await t.farm.clearNeedsCheck([id], { userId: null, via: 'web' });
  const print = { id, sim, totalS: remainingS + 60, doneS: 60 };
  sim.setFileMetadata('laser-mouse.gcode', { estimated_time: print.totalS });
  prints.push(print);
  await report(print);
}

/** Moves the clock on, and every print with it. */
async function advance(ms: number): Promise<void> {
  t.clock.advance(ms);
  for (const print of prints) {
    print.doneS += ms / 1000;
    await report(print);
  }
}

async function person(name: string, weekly: object[], breaks: object[], address: string) {
  const user = await t.createUser(name, 'meow-meow-meow', ['operator']);
  users[name] = user.id;
  const farmId = (await t.locations.default()).id;
  await t.schedules.setPersonSchedule(
    user.id,
    farmId,
    weekly as never,
    t.clock.now(),
    breaks as never,
  );
  const session = await t.login(name, 'meow-meow-meow');
  const code = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: session },
    payload: { channel: 'telegram' },
  });
  const redeemed = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${token}` },
    payload: { channel: 'telegram', address, code: code.json().code, chatKind: 'private' },
  });
  expect(redeemed.statusCode).toBe(200);
}

async function feed(address: string): Promise<Message[]> {
  const response = await t.app.inject({
    method: 'GET',
    url: '/api/channel-links/visit-messages?channel=telegram',
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as Message[]).filter((message) => message.address === address);
}

/** Records a visit message sent to the chat, as a channel extension does; returns its id. */
async function sent(address: string, message: Message): Promise<string> {
  const farmId = (await t.locations.default()).id;
  const response = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/telegram/messages',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      address,
      shelf: 'visit',
      state: message.state,
      locationId: farmId,
      printerIds: [],
      rang: message.ring,
      ref: String(Math.random()),
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json().message.id;
}

/** Records a message that is not a visit message, such as a paused print, sent to the chat. */
async function notified(address: string): Promise<void> {
  const response = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/telegram/messages',
    headers: { authorization: `Bearer ${token}` },
    payload: { address, shelf: 'now', printerIds: [], rang: true, ref: String(Math.random()) },
  });
  expect(response.statusCode).toBe(201);
}

async function removed(id: string): Promise<void> {
  const response = await t.app.inject({
    method: 'PATCH',
    url: `/api/channel-links/telegram/messages/${id}`,
    headers: { authorization: `Bearer ${token}` },
    payload: { removed: true },
  });
  expect(response.statusCode).toBe(204);
}

/**
 * Polls the feed `count` times a second apart with nothing else changing, keeping the chat's
 * message as a channel extension does: sent when the feed lists one, removed when it lists none.
 * Returns what each poll listed.
 */
async function polls(address: string, count: number): Promise<Array<Message | null>> {
  let held: string | null = null;
  const seen: Array<Message | null> = [];
  for (let i = 0; i < count; i++) {
    const live = (await feed(address)).find((message) => message.state !== 'done') ?? null;
    seen.push(live);
    if (live !== null && held === null) held = await sent(address, live);
    else if (live === null && held !== null) {
      await removed(held);
      held = null;
    }
    t.clock.advance(1000);
  }
  return seen;
}

async function edited(id: string, state: string): Promise<void> {
  const response = await t.app.inject({
    method: 'PATCH',
    url: `/api/channel-links/telegram/messages/${id}`,
    headers: { authorization: `Bearer ${token}` },
    payload: { edited: true, state },
  });
  expect(response.statusCode).toBe(204);
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('mittens', 'purr-purr', ['admin']);
  const admin = await t.login('mittens', 'purr-purr');
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link', 'notifications.view'] },
  });
  token = created.json().token;
  await person(
    'ann',
    [{ day: 1, from: '08:00', to: '18:00' }],
    [{ days: [1], from: '12:00', to: '13:00' }],
    '4001',
  );
  await person('bob', [{ day: 1, from: '19:00', to: '23:00' }], [], '4002');
  await person('tom', [{ day: 1, from: '21:00', to: '23:00' }], [], '4003');
  await person('kit', [{ day: 1, from: '21:00', to: '23:00' }], [], '4004');
  // 03:00: Whiskers is in service; Luna prints until 17:30.
  await addPrinter('Whiskers');
  await t.farm.clearNeedsCheck([ids.Whiskers as string], { userId: null, via: 'web' });
  await addPrinting('Luna', 14.5 * 3600);
  // 05:50: Whiskers stops with nobody on site, and a pause of 04:10 was resumed at 07:00.
  const raise = (kind: string, createdAt: Date, detail: string | null) =>
    t.notifications.add({
      kind,
      printerId: ids.Whiskers as string,
      printerName: 'Whiskers',
      reason: null,
      createdAt,
      held: true,
      detail,
    });
  const paused = await raise('print_paused', new Date('2026-10-26T04:10:00Z'), null);
  await raise('print_failed', new Date('2026-10-26T05:50:00Z'), 'Lost communication with MCU');
  await t.notifications.close([paused.id], 'resumed', new Date('2026-10-26T07:00:00Z'));
  // 07:30: Mittens needs a check.
  await advance(4 * HOUR + 30 * MINUTE);
  await addPrinter('Mittens');
  await advance(30 * MINUTE);
});

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

describe('the greeting (notifications design 5.8)', () => {
  let call = '';

  it('Ann’s first message at 08:00 is the call, with what happened while nobody was here', async () => {
    const [message] = await feed('4001');
    expect(message).toMatchObject({
      state: 'time_to_go',
      ring: true,
      greeting: {
        head: 'morning',
        nothingHappened: false,
        whileNobody: [
          {
            kind: 'print_failed',
            detail: 'Lost communication with MCU',
            printers: ['Whiskers'],
            at: '2026-10-26T05:50:00.000Z',
          },
        ],
      },
    });
    call = await sent('4001', message as Message);
  });

  it('the greeting stays while that message lasts', async () => {
    await advance(5 * MINUTE);
    const [message] = await feed('4001');
    expect(message?.greeting?.head).toBe('morning');
  });

  it('her next message has no greeting', async () => {
    await t.farm.clearNeedsCheck([ids.Mittens as string], {
      userId: users.ann as string,
      via: 'bot',
    });
    expect(await feed('4001')).toMatchObject([{ state: 'done' }]);
    await edited(call, 'done');
    await advance(20 * MINUTE);
    const messages = await feed('4001');
    expect(messages.at(-1)).toMatchObject({ state: 'planned', greeting: null });
  });

  it('after lunch she is not greeted again', async () => {
    await advance(4 * HOUR + 40 * MINUTE);
    expect(t.clock.now().toISOString()).toBe('2026-10-26T13:05:00.000Z');
    const messages = await feed('4001');
    expect(messages.every((message) => message.greeting === null)).toBe(true);
  });

  it('Bob at 19:00, after an empty farm with nothing open, is greeted in the evening', async () => {
    const [failed] = await t.notifications.heldOpen(t.clock.now());
    await t.notifications.close([failed?.id as string], 'resumed', t.clock.now());
    await advance(5 * HOUR + 55 * MINUTE);
    const messages = await feed('4002');
    expect(messages.at(-1)?.greeting).toEqual({
      head: 'evening',
      whileNobody: [],
      nothingHappened: true,
    });
  });

  it('a message that went to Tom first leaves him without a greeting', async () => {
    await advance(2 * HOUR);
    expect(t.clock.now().toISOString()).toBe('2026-10-26T21:00:00.000Z');
    await notified('4003');
    t.clock.advance(1000);
    const seen = await polls('4003', 3);
    expect(seen.every((message) => message?.greeting == null)).toBe(true);
  });

  it('Kit’s message stays the same from poll to poll', async () => {
    // A notice about the visit came first, as the "no need to go" message once was recorded.
    await sent('4004', {
      address: '4004',
      state: 'on_the_way',
      ring: true,
      at: null,
      greeting: null,
    });
    t.clock.advance(1000);
    const seen = await polls('4004', 6);
    expect(seen[0]).not.toBeNull();
    expect(seen.map((message) => JSON.stringify(message))).toEqual(
      seen.map(() => JSON.stringify(seen[0])),
    );
  });
});
