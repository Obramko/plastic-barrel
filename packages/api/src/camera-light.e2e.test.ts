import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createWledDriver } from '@plastic-barrel/adapter-wled';
import { withCameraLight } from '@plastic-barrel/core';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let admin: string;
let viewer: string;
let operator: string;
const sims: MoonrakerSim[] = [];

/** A WLED controller on the loopback that can be told to fail. */
let wled: Server;
let wledFailing = false;
let wledState = { on: false, bri: 255 };
const wledRequests: string[] = [];

/** Waits, in real time, for something the simulated devices reach over their sockets. */
async function until(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Moves the light timers and the clock in steps, letting the commands reach the devices. */
async function advance(ms: number, step = 5_000): Promise<void> {
  for (let left = ms; left > 0; left -= step) {
    await t.lightSchedule.advance(Math.min(step, left));
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (ms === 0) {
    await t.lightSchedule.advance(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const put = (session: string, url: string, payload: object) =>
  t.app.inject({ method: 'PUT', url, cookies: { pb_session: session }, payload });

async function addPrinter(name: string, sim: MoonrakerSim): Promise<string> {
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/printers',
    cookies: { pb_session: admin },
    payload: { name, baseUrl: sim.url, apiKey: 'cat-key' },
  });
  const id = created.json().id as string;
  await until(`${name} online with a camera`, () => {
    const view = t.farm.view(id);
    return view?.snapshot.klippy === 'ready' && view.cameras.length === 1;
  });
  return id;
}

async function simWithPin(): Promise<MoonrakerSim> {
  const sim = await MoonrakerSim.start({
    apiKey: 'cat-key',
    lights: { pins: { case_light: { pwm: false } }, devices: { table_lamp: { type: 'gpio' } } },
  });
  sim.setWebcams([{ name: 'Whisker cam', stream_url: '/webcam/?action=stream' }]);
  sims.push(sim);
  return sim;
}

/** Makes the lights resolve again after descriptors were stored directly. */
async function reloadLights(): Promise<void> {
  await t.lightService.reload();
  await advance(0);
}

const open = (session: string, printerId: string) =>
  t.app.inject({
    method: 'POST',
    url: '/api/camera-leases',
    cookies: { pb_session: session },
    payload: { printerId, camera: 'Whisker cam' },
  });
const release = (session: string, id: string) =>
  t.app.inject({
    method: 'DELETE',
    url: `/api/camera-leases/${id}`,
    cookies: { pb_session: session },
  });

const head = (pin = 'case_light') => ({
  name: 'Head',
  kind: 'klipper_pin' as const,
  params: { pin },
  cameras: [],
  disabled: false,
  tuning: {},
});

beforeAll(async () => {
  // The real WLED driver, with the address limit lifted so it reaches the controller on the loopback.
  t = await createTestApp({
    allowPublicLightAddresses: true,
    wledDriver: (address) => createWledDriver(address, { allowPublicAddresses: true }),
  });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('tiger', 'roar-roar', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
  operator = await t.login('tiger', 'roar-roar');
  await put(admin, '/api/settings/farm', { lightAuto: 'on' });
  wled = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      wledRequests.push(`${req.method} ${req.url} ${body}`);
      if (wledFailing) {
        res.writeHead(500);
        res.end();
        return;
      }
      if (req.method === 'POST') wledState = { ...wledState, ...JSON.parse(body) };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(wledState));
    });
  });
  await new Promise<void>((resolve) => wled.listen(0, '127.0.0.1', resolve));
});

afterAll(async () => {
  await t?.close();
  for (const sim of sims) await sim.stop();
  await new Promise<void>((resolve) => wled?.close(() => resolve()));
});

describe('the camera light end to end on the simulator', () => {
  it('a lease turns the pin on, and losing the heartbeat turns it off after 45 s and the grace', async () => {
    const sim = await simWithPin();
    const mittens = await addPrinter('Mittens', sim);
    await t.lights.setDescriptors('printer', mittens, [head()]);
    await reloadLights();
    expect((await open(viewer, mittens)).statusCode).toBe(201);
    await until('the pin on', () => sim.light('case_light') === 1);
    await advance(50_000);
    expect(sim.light('case_light')).toBe(1);
    await advance(5_000);
    await until('the pin off', () => sim.light('case_light') === 0);
    expect(sim.sentScripts).toEqual([
      'SET_PIN PIN=case_light VALUE=1',
      'SET_PIN PIN=case_light VALUE=0',
    ]);
  });

  it('restart with the pin on: it is off when the printer connects', async () => {
    const sim = await simWithPin();
    sim.setPin('case_light', 1);
    const luna = await addPrinter('Luna', sim);
    await t.lights.setDescriptors('printer', luna, [head()]);
    await reloadLights();
    // The light service learns of a printer when it connects; a new descriptor on a connected
    // printer is checked at once.
    await until('the pin off', () => sim.light('case_light') === 0);
    expect(sim.sentScripts).toEqual(['SET_PIN PIN=case_light VALUE=0']);
  });

  it("a together printer's own light stays on after a lease", async () => {
    const sim = await simWithPin();
    const ginger = await addPrinter('Ginger', sim);
    expect(
      (await put(admin, `/api/printers/${ginger}/settings`, { lightControl: 'together' }))
        .statusCode,
    ).toBe(200);
    sim.setPin('case_light', 1);
    await t.lights.setDescriptors('printer', ginger, [head()]);
    await reloadLights();
    const lease = (await open(viewer, ginger)).json().id as string;
    await advance(0);
    await release(viewer, lease);
    await advance(30_000);
    expect(sim.light('case_light')).toBe(1);
    expect(sim.sentScripts).toEqual([]);
  });

  it('two printers sharing one light: it goes off only after both are unwatched', async () => {
    const tigerSim = await simWithPin();
    const whiskersSim = await simWithPin();
    const tiger = await addPrinter('Tiger', tigerSim);
    const whiskers = await addPrinter('Whiskers', whiskersSim);
    await t.lights.createShared({
      name: 'Table lamp',
      kind: 'moonraker_power',
      params: { device: 'table_lamp' },
      cameras: [],
      tuning: {},
      printerIds: [tiger, whiskers],
      drivingPrinterId: tiger,
    });
    await reloadLights();
    const first = (await open(viewer, tiger)).json().id as string;
    const second = (await open(operator, whiskers)).json().id as string;
    await until('the lamp on', () => tigerSim.light('table_lamp') === 'on');
    await release(viewer, first);
    await advance(30_000);
    expect(tigerSim.light('table_lamp')).toBe('on');
    await release(operator, second);
    await advance(10_000);
    await until('the lamp off', () => tigerSim.light('table_lamp') === 'off');
    const posts = tigerSim.received.filter((r) => r.method === 'machine.device_power.post_device');
    expect(posts.map((r) => r.params)).toEqual([
      { device: 'table_lamp', action: 'on' },
      { device: 'table_lamp', action: 'off' },
    ]);
    expect(whiskersSim.received.map((r) => r.method)).not.toContain(
      'machine.device_power.post_device',
    );
  });

  it('an unreachable WLED: off is retried until it works, with the warning after 3 minutes', async () => {
    const sim = await simWithPin();
    const socks = await addPrinter('Socks', sim);
    const { port } = wled.address() as AddressInfo;
    await t.lights.createShared({
      name: 'Rack strip',
      kind: 'wled_http',
      params: { address: `127.0.0.1:${port}` },
      cameras: [],
      tuning: {},
      printerIds: [socks],
      drivingPrinterId: null,
    });
    await reloadLights();
    const lease = (await open(viewer, socks)).json().id as string;
    await until('the strip on', () => wledState.on);
    wledFailing = true;
    await release(viewer, lease);
    await advance(10_000 + 170_000);
    const warned = () =>
      t.farm.view(socks)?.warnings.some((warning) => warning.condition === 'light_stuck_on');
    expect(warned()).toBe(false);
    await advance(15_000);
    await until('the stuck warning', () => warned() === true);
    const notifications = await t.app.inject({
      method: 'GET',
      url: '/api/notifications',
      cookies: { pb_session: admin },
    });
    expect(notifications.body).toContain('light_stuck_on');
    wledFailing = false;
    await advance(60_000);
    await until('the strip off and the warning gone', () => !wledState.on && warned() === false);
    expect(wledRequests.every((line) => line.includes(' /json/state'))).toBe(true);
  });

  describe('a light whose pin the printer lacks', () => {
    let cleo: string;
    let lightId: string;
    const lightsAs = async (session: string) =>
      t.app.inject({
        method: 'GET',
        url: `/api/printers/${cleo}/lights`,
        cookies: { pb_session: session },
      });

    beforeAll(async () => {
      const sim = await simWithPin();
      cleo = await addPrinter('Cleo', sim);
      await t.lights.setDescriptors('printer', cleo, [head('whisker_lamp')]);
      await reloadLights();
      lightId = (await lightsAs(admin)).json()[0].id as string;
      expect((await open(viewer, cleo)).statusCode).toBe(201);
      await advance(0);
      await until('the light not responding', () => {
        return t.lightService.light(lightId)?.health === 'not_responding';
      });
    });

    it('says why, and only an admin sees the name', async () => {
      const forAdmin = await lightsAs(admin);
      expect(forAdmin.json()[0]).toMatchObject({
        health: 'not_responding',
        reason: { code: 'not_found', detail: 'whisker_lamp' },
      });
      for (const session of [viewer, operator]) {
        const response = await lightsAs(session);
        expect(response.json()[0]).toMatchObject({
          health: 'not_responding',
          reason: { code: 'not_found', detail: null },
        });
        expect(response.body).not.toContain('whisker_lamp');
        const all = await t.app.inject({
          method: 'GET',
          url: '/api/lights',
          cookies: { pb_session: session },
        });
        expect(all.body).not.toContain('whisker_lamp');
      }
    });

    it('a mode change answers with the reason, without the name for an operator', async () => {
      const response = await put(operator, `/api/lights/${lightId}/mode`, { mode: 'on' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        mode: 'on',
        health: 'not_responding',
        reason: { code: 'not_found', detail: null },
      });
      expect(response.body).not.toContain('whisker_lamp');
      await put(operator, `/api/lights/${lightId}/mode`, { mode: 'auto' });
    });
  });

  it('a server picture waits for the delay and then runs', async () => {
    const sim = await simWithPin();
    const nala = await addPrinter('Nala', sim);
    await t.lights.setDescriptors('printer', nala, [head()]);
    await reloadLights();
    let seen: unknown = 'not yet';
    const picture = withCameraLight(
      t.lightService.cameraLightDeps(),
      { printerId: nala, camera: 'Whisker cam', purpose: 'print_end_picture' },
      async () => {
        seen = sim.light('case_light');
        return 'picture';
      },
    );
    // The simulator has the pin on before the printer answers; the turn-on delay counts from the
    // answer, so the clock moves only once the farm knows the light is on.
    const [light] = (
      await t.app.inject({
        method: 'GET',
        url: `/api/printers/${nala}/lights`,
        cookies: { pb_session: admin },
      })
    ).json();
    await until(
      'the farm to know the pin is on',
      () => t.lightService.light(light.id)?.on === true,
    );
    expect(sim.light('case_light')).toBe(1);
    await advance(1_000, 1_000);
    expect(seen).toBe('not yet');
    await advance(1_000, 1_000);
    await expect(picture).resolves.toEqual({ result: 'picture', lightFailed: false });
    expect(seen).toBe(1);
    await advance(10_000);
    await until('the pin off', () => sim.light('case_light') === 0);
  });
});
