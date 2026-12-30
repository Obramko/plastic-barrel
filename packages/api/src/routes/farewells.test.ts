import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

/**
 * The farewell (notifications design 5.8). The clock of a test app stands at Monday
 * 2026-10-26T03:00:00Z and the farm's zone is UTC. Ann works Monday 08:00 to 22:00, Bob Tuesday
 * 08:00 to 18:00.
 */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let t: TestApp;
let token: string;
const sims: MoonrakerSim[] = [];
const ids: Record<string, string> = {};
const users: Record<string, string> = {};
const prints: Array<{ id: string; sim: MoonrakerSim; totalS: number; doneS: number }> = [];

interface Farewell {
  address: string;
  stretchFrom: string;
  waits: Array<{ name: string; readyAt: string; until: string | null }>;
  printing: Array<{ name: string; endsAt: string }>;
  next: { name: string; at: string } | null;
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function report(print: (typeof prints)[number]): Promise<void> {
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
  print.sim.setStatus({
    print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: print.doneS },
    virtual_sdcard: { progress: 0.01 },
  });
  await waitFor(() => t.farm.view(print.id)?.remainingS === remainingS, 'the print ETA');
}

/** Adds a printer with a print that needs `remainingS` more. */
async function addPrinting(name: string, remainingS: number): Promise<void> {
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
  await t.farm.clearNeedsCheck([created.id], { userId: null, via: 'web' });
  const print = { id: created.id, sim, totalS: remainingS + 60, doneS: 60 };
  sim.setFileMetadata('laser-mouse.gcode', { estimated_time: print.totalS });
  prints.push(print);
  await report(print);
}

/** Moves the clock on, and every print with it. */
async function advance(ms: number): Promise<void> {
  t.clock.advance(ms);
  for (const print of prints) {
    if (print.doneS >= print.totalS) continue;
    print.doneS += ms / 1000;
    await report(print);
  }
}

async function link(session: string, address: string, chatKind: 'private' | 'group') {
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
    payload: { channel: 'telegram', address, code: code.json().code, chatKind },
  });
  expect(redeemed.statusCode).toBe(200);
}

async function person(name: string, day: number, from: string, to: string, address: string) {
  const user = await t.createUser(name, 'meow-meow-meow', ['operator']);
  users[name] = user.id;
  const farmId = (await t.locations.default()).id;
  await t.schedules.setPersonSchedule(user.id, farmId, [{ day, from, to }] as never, t.clock.now());
  const session = await t.login(name, 'meow-meow-meow');
  await link(session, address, 'private');
  return session;
}

async function farewells(): Promise<Farewell[]> {
  const response = await t.app.inject({
    method: 'GET',
    url: '/api/channel-links/farewells?channel=telegram',
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.statusCode).toBe(200);
  return response.json() as Farewell[];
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
  const ann = await person('ann', 1, '08:00', '22:00', '4001');
  await link(ann, '-4003', 'group');
  await person('bob', 2, '08:00', '18:00', '4002');
  // 20:05: Ginger prints until 21:00, Mittens until 01:30 and Luna until 09:40 on Tuesday.
  t.clock.advance(17 * HOUR + 5 * MINUTE);
  await addPrinting('Ginger', 55 * 60);
  await addPrinting('Mittens', 5 * 3600 + 25 * 60);
  await addPrinting('Luna', 13 * 3600 + 35 * 60);
});

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

describe('GET /api/channel-links/farewells (notifications design 5.8)', () => {
  it('a visit at 21:00 inside Ann’s shift brings no farewell', async () => {
    await advance(15 * MINUTE);
    expect(await farewells()).toEqual([]);
  });

  it('nor while that visit calls her', async () => {
    await advance(40 * MINUTE);
    expect(await farewells()).toEqual([]);
  });

  it('once she clears Ginger at 21:05 and the next visit is at 01:30, it comes at 21:20', async () => {
    await advance(5 * MINUTE);
    await t.farm.clearPlates([ids.Ginger as string], { userId: users.ann as string, via: 'bot' });
    await advance(14 * MINUTE);
    expect(await farewells()).toEqual([]);
    await advance(MINUTE);
    expect(await farewells()).toEqual([
      expect.objectContaining({
        address: '4001',
        stretchFrom: '2026-10-26T08:00:00.000Z',
        until: '2026-10-26T22:20:00.000Z',
        waits: [
          expect.objectContaining({
            name: 'Mittens',
            readyAt: '2026-10-27T01:30:00.000Z',
            until: '2026-10-27T08:00:00.000Z',
          }),
        ],
        printing: [expect.objectContaining({ name: 'Luna', endsAt: '2026-10-27T09:40:00.000Z' })],
        next: { name: 'bob', at: '2026-10-27T08:00:00.000Z' },
      }),
    ]);
  });
  it('names a spool that will likely run out before Bob comes, and waits for one in her shift', async () => {
    const luna = prints.find((print) => print.id === ids.Luna) as (typeof prints)[number];
    const runsOut = (minutes: number) =>
      t.farm.noteSpoolRunout(luna.id, {
        atPrintS: luna.doneS,
        fromS: 0,
        toS: 12 * 3600,
        untilEnd: false,
        tool: null,
        likely: { atS: minutes * 60, tool: null },
      });
    // 21:20 now: her spool lasts until about 00:41.
    await runsOut(201);
    const runout = { name: 'Luna', runout: true, until: '2026-10-27T08:00:00.000Z' };
    expect(await farewells()).toMatchObject([
      {
        waits: [
          { ...runout, readyAt: '2026-10-27T00:40:00.000Z', anyMoment: false },
          { name: 'Mittens', runout: false },
        ],
        printing: [],
      },
    ]);
    await runsOut(20);
    expect(await farewells()).toEqual([]);
    // It outlived its time: she need not wait for it.
    await runsOut(-1);
    expect(await farewells()).toMatchObject([
      { waits: [{ ...runout, anyMoment: true }, { name: 'Mittens' }] },
    ]);
  });
});
