import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

/**
 * Spools that will likely run out in the chats (spool runout warning design). The clock of a test
 * app stands at Monday 2026-10-26T03:00:00Z and the farm's zone is UTC. Ann works Monday 08:00 to
 * 12:00, Bob Tuesday 08:00 to 18:00. At 08:20 Mittens, Socks and Tiger start plates that end at
 * 10:15, 10:16 and 10:19; the spool of Mittens lasts until 08:56 and that of Socks until 09:02.
 */
const MINUTE = 60_000;

let t: TestApp;
let token: string;
let admin: string;
let ann: string;
let farmId: string;
const sims: MoonrakerSim[] = [];
const ids: Record<string, string> = {};
const prints: Array<{ id: string; sim: MoonrakerSim; totalS: number; doneS: number }> = [];
/** The likely runouts by printer, in seconds of printing from the start. */
const likely = new Map<string, number>();

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function report(print: (typeof prints)[number]): Promise<void> {
  const remainingS = print.totalS - print.doneS;
  print.sim.setStatus({
    print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: print.doneS },
    virtual_sdcard: { progress: 0.01 },
  });
  await waitFor(() => t.farm.view(print.id)?.remainingS === remainingS, 'the print ETA');
  const atS = likely.get(print.id);
  await t.farm.noteSpoolRunout(
    print.id,
    atS === undefined
      ? null
      : {
          atPrintS: print.doneS,
          fromS: 0,
          toS: remainingS,
          untilEnd: true,
          tool: null,
          likely: { atS: atS - print.doneS, tool: null },
        },
  );
}

/** Adds a printer whose print began a minute ago and needs `minutes` more. */
async function addPrinting(name: string, minutes: number): Promise<void> {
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
  const print = { id: created.id, sim, totalS: minutes * 60 + 60, doneS: 60 };
  sim.setFileMetadata('laser-mouse.gcode', { estimated_time: print.totalS });
  prints.push(print);
  await report(print);
}

async function advance(minutes: number): Promise<void> {
  t.clock.advance(minutes * MINUTE);
  for (const print of prints) {
    print.doneS += minutes * 60;
    await report(print);
  }
}

/** Says when the spool of a printer likely runs out, in minutes from now; null when it lasts. */
async function runsOut(name: string, minutes: number | null): Promise<void> {
  const print = prints.find((one) => one.id === ids[name]) as (typeof prints)[number];
  if (minutes === null) likely.delete(print.id);
  else likely.set(print.id, print.doneS + minutes * 60);
  await report(print);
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

/** What one chat should show about the visit. */
async function feed(address: string) {
  const response = await t.app.inject({
    method: 'GET',
    url: '/api/channel-links/visit-messages?channel=telegram',
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as Array<{ address: string }>).filter((one) => one.address === address);
}

async function put(session: string, url: string, payload: object) {
  const response = await t.app.inject({
    method: 'PUT',
    url: `/api/settings/${url}`,
    cookies: { pb_session: session },
    payload,
  });
  expect(response.statusCode).toBe(200);
}

/** The plates' visit: two of three plates take 15 s each to clear before the last one ends. */
const PLATES_AT = '2026-10-26T10:18:30.000Z';
const time = (clock: string) => `2026-10-26T${clock}:00.000Z`;
const ofPrinter = (name: string) => ({ id: ids[name], name });
/** The visit that takes the spools, and the one to the plates with a line about them. */
const asVisit = () => ({
  state: 'planned',
  ring: false,
  at: time('09:00'),
  about: true,
  printers: [
    { name: 'Mittens', action: 'spool_change' },
    { name: 'Socks', action: 'spool_change' },
  ],
  runouts: [],
});
const asLine = () => ({
  state: 'planned',
  ring: false,
  at: PLATES_AT,
  about: false,
  printers: [{ name: 'Mittens' }, { name: 'Socks' }, { name: 'Tiger' }],
  runouts: [
    { printer: ofPrinter('Mittens'), at: time('08:55') },
    { printer: ofPrinter('Socks'), at: time('09:00') },
  ],
});

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link', 'notifications.view'] },
  });
  token = created.json().token;
  farmId = (await t.locations.default()).id;
  for (const [name, day, to] of [
    ['ann', 1, '12:00'],
    ['bob', 2, '18:00'],
  ] as const) {
    const user = await t.createUser(name, 'meow-meow-meow', ['operator']);
    await t.schedules.setPersonSchedule(
      user.id,
      farmId,
      [{ day, from: '08:00', to }] as never,
      t.clock.now(),
    );
  }
  ann = await t.login('ann', 'meow-meow-meow');
  await link(ann, '4001', 'private');
  await link(ann, '-4003', 'group');
  t.clock.advance((5 * 60 + 20) * MINUTE);
  await addPrinting('Mittens', 115);
  await addPrinting('Socks', 116);
  await addPrinting('Tiger', 119);
});

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

describe('a spool that will likely run out (spool runout warning design)', () => {
  it('counts as a visit without a sound, once the delay after the last work has passed', async () => {
    await runsOut('Mittens', 36);
    await runsOut('Socks', 42);
    await advance(15);
    expect(await feed('4001')).toMatchObject([asVisit()]);
    expect(await feed('-4003')).toMatchObject([asVisit()]);
    // The plan behind the call and the app stays with the plates.
    const visit = await t.app.inject({
      method: 'GET',
      url: '/api/visit',
      cookies: { pb_session: ann },
    });
    expect(visit.json().locations[0].plan.next.shouldGoAt).toBe(PLATES_AT);
  });

  it('is a line of the visit to the plates where the location or the person chose so', async () => {
    await put(admin, `location/${farmId}`, { spoolRunoutNotice: 'line' });
    expect(await feed('-4003')).toMatchObject([asLine()]);
    expect(await feed('4001')).toMatchObject([asLine()]);
    await put(ann, 'mine', { spoolRunoutNotice: 'visit' });
    expect(await feed('-4003')).toMatchObject([asLine()]);
    expect(await feed('4001')).toMatchObject([asVisit()]);
  });

  it('a spool that outlives its time runs out any moment and holds no visit back', async () => {
    await advance(30);
    const [message] = await feed('4001');
    expect(message).toMatchObject({
      at: PLATES_AT,
      about: false,
      runouts: [
        { printer: ofPrinter('Mittens'), at: null },
        { printer: ofPrinter('Socks'), at: null },
      ],
    });
  });

  it('goes when the spool lasts after all', async () => {
    await runsOut('Mittens', null);
    await runsOut('Socks', null);
    expect(await feed('4001')).toMatchObject([{ at: PLATES_AT, about: false, runouts: [] }]);
  });

  it('is told before the delay after the last work is over when it runs out sooner', async () => {
    await put(admin, `location/${farmId}`, { spoolRunoutNotice: null });
    // Luna's first check is a visit, so the group's planned visit waits again.
    await addPrinting('Luna', 74);
    expect(await feed('-4003')).toEqual([]);
    await runsOut('Tiger', 40);
    expect(await feed('-4003')).toEqual([]);
    await runsOut('Tiger', 10);
    expect(await feed('-4003')).toMatchObject([
      { at: time('09:15'), about: true, printers: [{ name: 'Tiger', action: 'spool_change' }] },
    ]);
  });
});
