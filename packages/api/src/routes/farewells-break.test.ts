import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

/**
 * The farewell at a lunch break (notifications design 5.8, scheduler design 4.1b). The clock of a
 * test app stands at Monday 2026-10-26T03:00:00Z and the farm's zone is UTC. Mittens works Monday
 * 08:00 to 17:00 with a break from 12:40 to 13:40; Whiskers is on site 08:30 to 18:30.
 */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let t: TestApp;
let token: string;
const sims: MoonrakerSim[] = [];

interface Farewell {
  address: string;
  stretchFrom: string;
  waits: unknown[];
  printing: unknown[];
  next: { name: string; at: string } | null;
  staying: string[];
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Adds a printer whose print needs `remainingS` more: a visit, so work at the farm. */
async function addPrinting(name: string, remainingS: number): Promise<void> {
  const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sims.push(sim);
  const created = await t.printers.create({
    adapter: 'moonraker',
    name,
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  await t.farm.reload(created.id);
  await waitFor(() => t.farm.view(created.id)?.needsCheck !== null, `${name} online`);
  await t.farm.clearNeedsCheck([created.id], { userId: null, via: 'web' });
  const totalS = remainingS + 60;
  sim.setFileMetadata('laser-mouse.gcode', { estimated_time: totalS });
  sim.setStatus({
    print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: 60 },
    virtual_sdcard: { progress: 0.01 },
  });
  await waitFor(() => t.farm.view(created.id)?.remainingS === remainingS, `${name} ETA`);
}

async function link(session: string, address: string) {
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

async function person(
  name: string,
  from: string,
  to: string,
  address: string,
  breaks: Array<{ days: number[]; from: string; to: string }> = [],
) {
  const user = await t.createUser(name, 'meow-meow-meow', ['operator']);
  const farmId = (await t.locations.default()).id;
  await t.schedules.setPersonSchedule(
    user.id,
    farmId,
    [{ day: 1, from, to }] as never,
    t.clock.now(),
    breaks as never,
  );
  await link(await t.login(name, 'meow-meow-meow'), address);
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
  await t.createUser('tom', 'purr-purr', ['admin']);
  const admin = await t.login('tom', 'purr-purr');
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link', 'notifications.view'] },
  });
  token = created.json().token;
  await person('mittens', '08:00', '17:00', '5001', [{ days: [1], from: '12:40', to: '13:40' }]);
  await person('whiskers', '08:30', '18:30', '5002');
});

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

describe('GET /api/channel-links/farewells at a lunch break', () => {
  it('Mittens gets no farewell as she goes to lunch at 12:40', async () => {
    // 12:15: Tiger starts a print that runs until 22:15, after everyone has gone.
    t.clock.advance(9 * HOUR + 15 * MINUTE);
    await addPrinting('Tiger', 10 * 3600);
    // 12:30, 12:40, 12:45, 12:55 (her tolerance runs until 13:00), 13:05 in the break.
    for (const minutes of [15, 10, 5, 10, 10]) {
      t.clock.advance(minutes * MINUTE);
      expect((await farewells()).map((farewell) => farewell.address)).not.toContain('5001');
    }
  });

  it('after the afternoon’s last work she gets one, naming Whiskers as staying on', async () => {
    // 16:00: Luna starts a print that runs until 23:00.
    t.clock.advance(2 * HOUR + 55 * MINUTE);
    await addPrinting('Luna', 7 * 3600);
    t.clock.advance(15 * MINUTE);
    const mine = (await farewells()).filter((farewell) => farewell.address === '5001');
    expect(mine).toEqual([
      expect.objectContaining({
        stretchFrom: '2026-10-26T13:40:00.000Z',
        waits: [],
        printing: [],
        next: null,
        staying: ['whiskers'],
      }),
    ]);
  });
});
