import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newToken } from '../auth/tokens.ts';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let admin: string;
let viewer: string;
let operator: string;
let looker: string;
let printerId: string;

/** Waits, in real time, for something the simulated printer reaches over its socket. */
async function until(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Moves the light timers and the clock, then lets the commands reach the simulator. */
async function advance(ms: number): Promise<void> {
  await t.lightSchedule.advance(ms);
  await new Promise((resolve) => setTimeout(resolve, 50));
}

const pin = () => sim.light('case_light');

beforeAll(async () => {
  t = await createTestApp();
  sim = await MoonrakerSim.start({
    apiKey: 'cat-key',
    lights: { pins: { case_light: { pwm: false } } },
  });
  sim.setWebcams([{ name: 'Whisker cam', stream_url: '/webcam/?action=stream' }]);
  await t.accounts.createRole('looker', {
    labels: { en: 'Looker' },
    permissions: ['printers.view'],
  });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('tiger', 'roar-roar', ['operator']);
  await t.createUser('luna', 'moon-moon', ['looker']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
  operator = await t.login('tiger', 'roar-roar');
  looker = await t.login('luna', 'moon-moon');
  await t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: admin },
    payload: { lightAuto: 'on' },
  });
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/printers',
    cookies: { pb_session: admin },
    payload: { name: 'Mittens', baseUrl: sim.url, apiKey: 'cat-key' },
  });
  printerId = created.json().id;
  await t.lights.setDescriptors('printer', printerId, [
    {
      name: 'Head',
      kind: 'klipper_pin',
      params: { pin: 'case_light' },
      cameras: [],
      disabled: false,
      tuning: {},
    },
  ]);
  await until('the printer and its camera', () => {
    const view = t.farm.view(printerId);
    return view?.snapshot.klippy === 'ready' && view.cameras.length === 1;
  });
  // A settings change makes the lights resolve again, now with the printer's descriptor.
  await t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: admin },
    payload: { lightOffGraceS: 10 },
  });
  await advance(0);
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

const open = (session: string, camera = 'Whisker cam') =>
  t.app.inject({
    method: 'POST',
    url: '/api/camera-leases',
    cookies: { pb_session: session },
    payload: { printerId, camera },
  });
const renew = (session: string, id: string, idleS = 0) =>
  t.app.inject({
    method: 'PUT',
    url: `/api/camera-leases/${id}`,
    cookies: { pb_session: session },
    payload: { idleS },
  });
const release = (session: string, id: string) =>
  t.app.inject({
    method: 'DELETE',
    url: `/api/camera-leases/${id}`,
    cookies: { pb_session: session },
  });

describe('camera leases', () => {
  it('without lights.use: 403', async () => {
    const response = await open(looker);
    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe('missing_permission');
  });

  it('a viewer takes a lease and the light turns on in the simulator', async () => {
    const response = await open(viewer);
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      id: expect.any(String),
      ttlS: 45,
      idleLimitS: 300,
      active: true,
    });
    await until('the light on', () => pin() === 1);
    expect(sim.sentScripts).toEqual(['SET_PIN PIN=case_light VALUE=1']);
    expect((await release(viewer, response.json().id)).statusCode).toBe(204);
    await advance(10_000);
    await until('the light off', () => pin() === 0);
  });

  it('two clients hold leases, one DELETEs, the light stays on', async () => {
    const first = (await open(viewer)).json().id as string;
    const second = (await open(operator)).json().id as string;
    await until('the light on', () => pin() === 1);
    await release(viewer, first);
    await advance(30_000);
    expect(pin()).toBe(1);
    expect((await renew(operator, second)).json()).toEqual({ alive: true, active: true });
    await release(operator, second);
    await advance(10_000);
    await until('the light off', () => pin() === 0);
  });

  it('no PUT for 45 s ends the lease and the light goes off', async () => {
    const id = (await open(viewer)).json().id as string;
    await until('the light on', () => pin() === 1);
    await advance(54_000);
    expect(pin()).toBe(1);
    await advance(1_000);
    await until('the light off', () => pin() === 0);
    expect((await renew(viewer, id)).statusCode).toBe(404);
  });

  it('PUT with idleS past the limit ends the lease', async () => {
    const id = (await open(viewer)).json().id as string;
    expect((await renew(viewer, id, 299)).json()).toEqual({ alive: true, active: true });
    expect((await renew(viewer, id, 300)).json()).toEqual({ alive: false, active: false });
    expect((await renew(viewer, id)).statusCode).toBe(404);
    await advance(10_000);
    await until('the light off', () => pin() === 0);
  });

  it("active is false when the user's auto light setting is off", async () => {
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: operator },
      payload: { lightAuto: 'off' },
    });
    const lease = (await open(operator)).json();
    expect(lease.active).toBe(false);
    await advance(0);
    expect(pin()).toBe(0);
    await release(operator, lease.id);
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: operator },
      payload: { lightAuto: null },
    });
  });

  it('renewals read no settings from the database while nothing changes', async () => {
    const id = (await open(viewer)).json().id as string;
    await renew(viewer, id);
    const reads = [
      vi.spyOn(t.settings, 'farm'),
      vi.spyOn(t.settings, 'user'),
      vi.spyOn(t.settings, 'valuesFor'),
    ];
    try {
      for (let i = 0; i < 20; i++) {
        expect((await renew(viewer, id)).json()).toEqual({ alive: true, active: true });
      }
      expect(reads.map((read) => read.mock.calls.length)).toEqual([0, 0, 0]);
    } finally {
      for (const read of reads) read.mockRestore();
      await release(viewer, id);
    }
    await advance(10_000);
    await until('the light off', () => pin() === 0);
  });

  it('a lit light follows a farm, a printer and an own value at the next renewal', async () => {
    const id = (await open(viewer)).json().id as string;
    await until('the light on', () => pin() === 1);
    expect((await renew(viewer, id)).json()).toEqual({ alive: true, active: true });
    const changes = [
      { url: '/api/settings/farm', session: admin },
      { url: `/api/printers/${printerId}/settings`, session: admin },
      { url: '/api/settings/mine', session: viewer },
    ];
    for (const { url, session } of changes) {
      const off = await t.app.inject({
        method: 'PUT',
        url,
        cookies: { pb_session: session },
        payload: { lightAuto: 'off' },
      });
      expect(off.statusCode).toBe(200);
      expect((await renew(viewer, id)).json()).toEqual({ alive: true, active: false });
      await advance(10_000);
      await until(`the light off after ${url}`, () => pin() === 0);
      await t.app.inject({
        method: 'PUT',
        url,
        cookies: { pb_session: session },
        payload: { lightAuto: url === '/api/settings/farm' ? 'on' : null },
      });
      expect((await renew(viewer, id)).json()).toEqual({ alive: true, active: true });
      await until(`the light on again after ${url}`, () => pin() === 1);
    }
    await release(viewer, id);
    await advance(10_000);
    await until('the light off', () => pin() === 0);
  });

  it("another user's lease id answers 404", async () => {
    const id = (await open(viewer)).json().id as string;
    expect((await renew(operator, id)).statusCode).toBe(404);
    expect((await release(operator, id)).json().code).toBe('lease_not_found');
    expect((await release(viewer, id)).statusCode).toBe(204);
    await advance(10_000);
  });

  it('a camera name the printer lacks answers 404 camera_not_found', async () => {
    const response = await open(viewer, 'Ghost cam');
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('camera_not_found');
  });

  it('a token without lights.use is refused; one with it takes a lease', async () => {
    const narrow = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: operator },
      payload: { name: 'cat-script', permissions: ['printers.view'] },
    });
    expect(narrow.statusCode).toBe(201);
    const refused = await t.app.inject({
      method: 'POST',
      url: '/api/camera-leases',
      headers: { authorization: `Bearer ${narrow.json().token}` },
      payload: { printerId, camera: 'Whisker cam' },
    });
    expect(refused.statusCode).toBe(403);
    const wide = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: operator },
      payload: { name: 'cat-kiosk', permissions: ['printers.view', 'lights.use'] },
    });
    const taken = await t.app.inject({
      method: 'POST',
      url: '/api/camera-leases',
      headers: { authorization: `Bearer ${wide.json().token}` },
      payload: { printerId, camera: 'Whisker cam' },
    });
    expect(taken.statusCode).toBe(201);
    // The session of the token's owner is another holder.
    expect((await renew(operator, taken.json().id)).statusCode).toBe(404);
    const back = await t.app.inject({
      method: 'DELETE',
      url: `/api/camera-leases/${taken.json().id}`,
      headers: { authorization: `Bearer ${wide.json().token}` },
    });
    expect(back.statusCode).toBe(204);
    await advance(10_000);
  });

  it('every command went to the printer log with who held it', async () => {
    const log = await t.printerLog.list(printerId, { limit: 200 });
    const lines = log.filter((entry) => entry.condition === 'light_command').map((e) => e.subject);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.some((line) => line?.startsWith('Head on 100 % (lease; held by user'))).toBe(true);
    expect(lines.some((line) => line?.startsWith('Head off (idle; held by nobody): done'))).toBe(
      true,
    );
  });
});

/** Makes a kiosk and signs a screen in as it, as a pairing would; answers the screen's cookie. */
async function kioskScreen(name: string, kind: 'touch' | 'board', shows: object | null = null) {
  const made = await t.app.inject({
    method: 'POST',
    url: '/api/kiosks',
    cookies: { pb_session: admin },
    payload: { name, kind, shows },
  });
  expect(made.statusCode).toBe(201);
  const session = newToken();
  await t.kiosks.createScreenSession(
    { kioskId: made.json().id, tokenHash: session.hash, name: null, connectedBy: 'whiskers' },
    (n) => `Screen ${n}`,
    t.clock.now(),
    new Date(t.clock.now().getTime() + 14 * 24 * 3600 * 1000),
  );
  return session.value;
}

describe('camera leases on a kiosk screen', () => {
  it('a touch screen takes a lease, the light turns on, and idleness never ends it', async () => {
    const screen = await kioskScreen('Farm screen', 'touch');
    const response = await open(screen);
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      id: expect.any(String),
      ttlS: 45,
      idleLimitS: null,
      active: true,
    });
    await until('the light on', () => pin() === 1);
    const id = response.json().id as string;
    expect((await renew(screen, id, 3 * 3600)).json()).toEqual({ alive: true, active: true });
    expect((await release(screen, id)).statusCode).toBe(204);
    await advance(10_000);
    await until('the light off', () => pin() === 0);
  });

  it('a display board takes a lease too', async () => {
    const board = await kioskScreen('Office board', 'board');
    const response = await open(board);
    expect(response.statusCode).toBe(201);
    await until('the light on', () => pin() === 1);
    expect((await release(board, response.json().id)).statusCode).toBe(204);
    await advance(10_000);
    await until('the light off', () => pin() === 0);
  });

  it('a kiosk that does not show the printer gets 404', async () => {
    const sill = await t.places.create({ name: 'Window sill', kind: 'rack', rows: 1, columns: 1 });
    const screen = await kioskScreen('Sill screen', 'touch', {
      locations: [],
      places: [sill.id],
      printers: [],
    });
    const response = await open(screen);
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('printer_not_found');
    await advance(0);
    expect(pin()).toBe(0);
  });

  it('a kiosk still cannot set a light by hand', async () => {
    const screen = await kioskScreen('Rack screen', 'touch');
    const lights = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${printerId}/lights`,
      cookies: { pb_session: screen },
    });
    const lightId = lights.json()[0].id as string;
    for (const mode of ['on', 'off', 'auto']) {
      const response = await t.app.inject({
        method: 'PUT',
        url: `/api/lights/${lightId}/mode`,
        cookies: { pb_session: screen },
        payload: { mode },
      });
      expect(response.statusCode, mode).toBe(403);
      expect(response.json().code, mode).toBe('kiosk_forbidden');
    }
  });
});
