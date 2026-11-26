import { rectangleBed } from '@plastic-barrel/core';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let admin: string;
let viewer: string;
let operator: string;
let blind: string;
let printerId: string;
let wsBase: string;

const HEAD = () => `${printerId}:Head`;
const FRAME = () => `${printerId}:Frame strip`;

const head = {
  name: 'Head',
  kind: 'klipper_pin' as const,
  params: { pin: 'case_light' },
  cameras: [],
  disabled: false,
  tuning: {},
};
/** Named with a space on purpose, and for a camera the printer lacks so leases never light it. */
const frame = {
  name: 'Frame strip',
  kind: 'klipper_pin' as const,
  params: { pin: 'frame_light' },
  cameras: ['Ghost cam'],
  disabled: false,
  tuning: {},
};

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

const as = (session: string) => ({ pb_session: session });

const setMode = (session: string, lightId: string, body: object) =>
  t.app.inject({
    method: 'PUT',
    url: `/api/lights/${encodeURIComponent(lightId)}/mode`,
    cookies: as(session),
    payload: body,
  });
const open = (session: string) =>
  t.app.inject({
    method: 'POST',
    url: '/api/camera-leases',
    cookies: as(session),
    payload: { printerId, camera: 'Whisker cam' },
  });
const renew = (session: string, id: string) =>
  t.app.inject({
    method: 'PUT',
    url: `/api/camera-leases/${id}`,
    cookies: as(session),
    payload: { idleS: 0 },
  });
const release = (session: string, id: string) =>
  t.app.inject({ method: 'DELETE', url: `/api/camera-leases/${id}`, cookies: as(session) });
const put = (session: string, url: string, payload: unknown) =>
  t.app.inject({ method: 'PUT', url, cookies: as(session), payload: payload as object });
const get = (session: string, url: string) =>
  t.app.inject({ method: 'GET', url, cookies: as(session) });

const wled = {
  name: 'Rack strip',
  kind: 'wled_http',
  params: { address: '192.168.1.20' },
  cameras: [],
  tuning: {},
  printerIds: [] as string[],
  drivingPrinterId: null,
};

beforeAll(async () => {
  t = await createTestApp();
  sim = await MoonrakerSim.start({
    apiKey: 'cat-key',
    lights: {
      pins: { case_light: { pwm: false }, frame_light: { pwm: false } },
      leds: { chamber: { section: 'led', channels: 'white' }, rack: { section: 'neopixel' } },
    },
  });
  sim.setWebcams([{ name: 'Whisker cam', stream_url: '/webcam/?action=stream' }]);
  await t.accounts.createRole('blind', {
    labels: { en: 'Blind' },
    permissions: ['lights.use'],
  });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('tiger', 'roar-roar', ['operator']);
  await t.createUser('luna', 'moon-moon', ['blind']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
  operator = await t.login('tiger', 'roar-roar');
  blind = await t.login('luna', 'moon-moon');
  await put(admin, '/api/settings/farm', { lightAuto: 'on' });
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/printers',
    cookies: as(admin),
    payload: { name: 'Mittens', baseUrl: sim.url, apiKey: 'cat-key' },
  });
  printerId = created.json().id;
  wled.printerIds = [printerId];
  await t.lights.setDescriptors('printer', printerId, [head, frame]);
  await until('the printer and its camera', () => {
    const view = t.farm.view(printerId);
    return view?.snapshot.klippy === 'ready' && view.cameras.length === 1;
  });
  // A settings change makes the lights resolve again, now with the printer's descriptors.
  await put(admin, '/api/settings/farm', { lightOffGraceS: 10 });
  await advance(0);
  wsBase = (await t.app.listen({ port: 0, host: '127.0.0.1' })).replace('http', 'ws');
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

describe('light modes', () => {
  it('a viewer cannot set a mode (403)', async () => {
    const response = await setMode(viewer, HEAD(), { mode: 'on' });
    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe('missing_permission');
  });

  it('an operator sets on and the pin is on, a lease no longer changes it', async () => {
    const response = await setMode(operator, HEAD(), { mode: 'on' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ id: HEAD(), name: 'Head', mode: 'on', shared: false });
    await until('the pin on', () => pin() === 1);
    const lease = (await open(viewer)).json();
    expect(lease.active).toBe(false);
    await release(viewer, lease.id);
    // Off by hand: the lease takes nothing back.
    expect((await setMode(operator, HEAD(), { mode: 'off' })).json().mode).toBe('off');
    await until('the pin off', () => pin() === 0);
    const again = (await open(viewer)).json();
    expect(again.active).toBe(false);
    await advance(0);
    expect(pin()).toBe(0);
    await release(viewer, again.id);
  });

  it('setting auto again returns to leases', async () => {
    const lease = (await open(viewer)).json();
    expect((await setMode(operator, HEAD(), { mode: 'auto' })).json().mode).toBe('auto');
    expect((await renew(viewer, lease.id)).json()).toEqual({ alive: true, active: true });
    await until('the pin on', () => pin() === 1);
    await release(viewer, lease.id);
    await advance(10_000);
    await until('the pin off', () => pin() === 0);
  });

  it('a mode on a name with a space works', async () => {
    const response = await setMode(operator, FRAME(), {
      mode: 'on',
      level: { brightnessPct: 60, colour: null },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      id: FRAME(),
      name: 'Frame strip',
      mode: 'on',
      level: { brightnessPct: 60, colour: null },
      actualLevel: { brightnessPct: 60, colour: null },
    });
    await until('the frame pin on', () => sim.light('frame_light') === 1);
    await setMode(operator, FRAME(), { mode: 'auto' });
    await advance(10_000);
    await until('the frame pin off', () => sim.light('frame_light') === 0);
  });

  it('refuses a level out of range and an unknown mode (400)', async () => {
    const level = await setMode(operator, HEAD(), {
      mode: 'on',
      level: { brightnessPct: 0, colour: null },
    });
    expect(level.statusCode).toBe(400);
    const mode = await setMode(operator, HEAD(), { mode: 'blink' });
    expect(mode.statusCode).toBe(400);
    expect(mode.json().code).toBe('invalid_request');
  });

  it('an unknown light answers 404 light_not_found', async () => {
    const response = await setMode(operator, '00000000-0000-4000-8000-000000000009', {
      mode: 'on',
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('light_not_found');
  });
});

describe('reading lights', () => {
  it('a viewer lists the lights with their state and no addresses', async () => {
    const response = await get(viewer, '/api/lights');
    expect(response.statusCode).toBe(200);
    const lights = response.json() as Array<Record<string, unknown>>;
    expect(lights.map((light) => light.name).sort()).toEqual(['Frame strip', 'Head']);
    expect(lights.find((light) => light.name === 'Head')).toEqual({
      id: HEAD(),
      name: 'Head',
      kind: 'klipper_pin',
      shared: false,
      printerIds: [printerId],
      cameras: [],
      mode: 'auto',
      level: null,
      actualLevel: null,
      on: expect.toSatisfy((on) => on === null || typeof on === 'boolean'),
      health: 'ok',
      reason: null,
      note: null,
      supportsBrightness: true,
      supportsColour: false,
    });
    expect(lights.find((light) => light.name === 'Frame strip')?.note).toBe('no_matching_camera');
    expect(response.body).not.toContain('case_light');
  });

  it("a printer's lights, and 404 for an unknown printer", async () => {
    const response = await get(viewer, `/api/printers/${printerId}/lights`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toHaveLength(2);
    const missing = await get(viewer, '/api/printers/00000000-0000-4000-8000-000000000009/lights');
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('printer_not_found');
  });

  it('without printers.view: 403', async () => {
    expect((await get(blind, '/api/lights')).statusCode).toBe(403);
  });
});

describe('shared lights', () => {
  it('an operator cannot create a shared light (403)', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/shared-lights',
      cookies: as(operator),
      payload: wled,
    });
    expect(response.statusCode).toBe(403);
    expect((await get(operator, '/api/shared-lights')).statusCode).toBe(403);
  });

  it('an admin creates a shared light with a private WLED address, changes and deletes it', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/shared-lights',
      cookies: as(admin),
      payload: wled,
    });
    expect(created.statusCode).toBe(201);
    const light = created.json();
    expect(light).toMatchObject({
      name: 'Rack strip',
      kind: 'wled_http',
      params: { address: '192.168.1.20' },
      printerIds: [printerId],
      drivingPrinterId: null,
    });
    // It is a light of the printer now, and `GET /api/lights` hides its address.
    const listed = await get(viewer, `/api/printers/${printerId}/lights`);
    expect(listed.json().map((l: { id: string }) => l.id)).toContain(light.id);
    expect(listed.body).not.toContain('192.168.1.20');
    expect((await get(admin, '/api/shared-lights')).json()).toEqual([light]);

    const changed = await put(admin, `/api/shared-lights/${light.id}`, {
      ...wled,
      name: 'Rack lamp',
      params: { address: '192.168.1.21' },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({ id: light.id, name: 'Rack lamp' });

    const taken = await t.app.inject({
      method: 'POST',
      url: '/api/shared-lights',
      cookies: as(admin),
      payload: { ...wled, params: { address: '192.168.1.22' }, name: 'Rack lamp' },
    });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe('light_name_taken');

    const removed = await t.app.inject({
      method: 'DELETE',
      url: `/api/shared-lights/${light.id}`,
      cookies: as(admin),
    });
    expect(removed.statusCode).toBe(204);
    const again = await t.app.inject({
      method: 'DELETE',
      url: `/api/shared-lights/${light.id}`,
      cookies: as(admin),
    });
    expect(again.statusCode).toBe(404);
    expect(again.json().code).toBe('light_not_found');
    expect((await put(admin, `/api/shared-lights/${light.id}`, wled)).statusCode).toBe(404);
  });

  it('a Klipper shared light needs a driving printer among its printers', async () => {
    const pinLight = {
      name: 'Table lamp',
      kind: 'klipper_pin',
      params: { pin: 'case_light' },
      cameras: [],
      tuning: {},
      printerIds: [printerId],
      drivingPrinterId: null,
    };
    const missing = await t.app.inject({
      method: 'POST',
      url: '/api/shared-lights',
      cookies: as(admin),
      payload: pinLight,
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().code).toBe('invalid_request');
    const strangers = await t.app.inject({
      method: 'POST',
      url: '/api/shared-lights',
      cookies: as(admin),
      payload: { ...pinLight, drivingPrinterId: '00000000-0000-4000-8000-000000000009' },
    });
    expect(strangers.statusCode).toBe(400);
    const wledDriven = await t.app.inject({
      method: 'POST',
      url: '/api/shared-lights',
      cookies: as(admin),
      payload: { ...wled, drivingPrinterId: printerId },
    });
    expect(wledDriven.statusCode).toBe(400);
  });

  it('a printer that does not exist answers 404 printer_not_found', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/shared-lights',
      cookies: as(admin),
      payload: { ...wled, printerIds: ['00000000-0000-4000-8000-000000000009'] },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('printer_not_found');
  });

  it('a public address answers light_address_refused', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/shared-lights',
      cookies: as(admin),
      payload: { ...wled, name: 'Cloud strip', params: { address: '8.8.8.8' } },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('light_address_refused');
    const descriptor = await put(admin, `/api/printers/${printerId}/light-descriptors`, [
      { ...head, name: 'Cloud', kind: 'wled_http', params: { address: '8.8.8.8' } },
    ]);
    expect(descriptor.statusCode).toBe(400);
    expect(descriptor.json().code).toBe('light_address_refused');
  });
});

describe('descriptors', () => {
  it('a descriptor with an unknown kind answers 400', async () => {
    const response = await put(admin, `/api/printers/${printerId}/light-descriptors`, [
      { ...head, kind: 'smart_plug' },
    ]);
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_request');
  });

  it('params must be exactly those of the kind', async () => {
    const wrong = await put(admin, `/api/printers/${printerId}/light-descriptors`, [
      { ...head, params: { led: 'case_light' } },
    ]);
    expect(wrong.statusCode).toBe(400);
    const extra = await put(admin, `/api/printers/${printerId}/light-descriptors`, [
      { ...head, params: { pin: 'case_light', led: 'x' } },
    ]);
    expect(extra.statusCode).toBe(400);
    const badName = await put(admin, `/api/printers/${printerId}/light-descriptors`, [
      { ...head, params: { pin: 'case light; M112' } },
    ]);
    expect(badName.statusCode).toBe(400);
    const colon = await put(admin, `/api/printers/${printerId}/light-descriptors`, [
      { ...head, name: 'Head:2' },
    ]);
    expect(colon.statusCode).toBe(400);
    // The write guard takes letters, digits and underscores only, so a Klipper name with a dash
    // or a dot would save and then never switch.
    for (const pin of ['case-light', 'case.light']) {
      const dashed = await put(admin, `/api/printers/${printerId}/light-descriptors`, [
        { ...head, params: { pin } },
      ]);
      expect(dashed.statusCode).toBe(400);
    }
  });

  it('two descriptors with one name in a list answer 400', async () => {
    const response = await put(admin, `/api/printers/${printerId}/light-descriptors`, [head, head]);
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_request');
  });

  it('an operator cannot read or set descriptors (403)', async () => {
    expect((await get(operator, `/api/printers/${printerId}/light-descriptors`)).statusCode).toBe(
      403,
    );
    expect(
      (await put(operator, `/api/printers/${printerId}/light-descriptors`, [head])).statusCode,
    ).toBe(403);
  });

  it('an unknown owner answers 404', async () => {
    const unknown = '00000000-0000-4000-8000-000000000009';
    const model = await put(admin, `/api/printer-models/${unknown}/light-descriptors`, []);
    expect(model.json().code).toBe('model_not_found');
    expect(
      (await get(admin, `/api/printer-profiles/${unknown}/light-descriptors`)).json().code,
    ).toBe('profile_not_found');
    expect((await get(admin, `/api/printers/${unknown}/light-descriptors`)).json().code).toBe(
      'printer_not_found',
    );
  });

  it("descriptors round-trip on a model, a profile and a printer and the printer's lights follow", async () => {
    const modelResponse = await t.app.inject({
      method: 'POST',
      url: '/api/printer-models',
      cookies: as(admin),
      payload: {
        vendor: 'Whiskers Works',
        name: 'Mittens 220',
        bed: { polygon: rectangleBed(220, 215), maxHeight: 250 },
      },
    });
    const modelId = modelResponse.json().id as string;
    const profileResponse = await t.app.inject({
      method: 'POST',
      url: '/api/printer-profiles',
      cookies: as(admin),
      payload: { modelId, name: 'Stock' },
    });
    const profileId = profileResponse.json().id as string;
    await t.app.inject({
      method: 'PATCH',
      url: `/api/printers/${printerId}`,
      cookies: as(admin),
      payload: { profileId },
    });

    const toy = {
      name: 'Wand',
      kind: 'klipper_macro',
      params: { onMacro: 'WAND_ON', offMacro: 'WAND_OFF' },
      cameras: ['Whisker cam'],
      disabled: false,
      tuning: {
        onDelayS: 3,
        offGraceS: 20,
        control: 'manager',
        level: { brightnessPct: 40, colour: null },
      },
    };
    const wledOnModel = await put(admin, `/api/printer-models/${modelId}/light-descriptors`, [
      { ...toy, kind: 'wled_http', params: { address: '192.168.1.20' } },
    ]);
    expect(wledOnModel.statusCode).toBe(400);
    const modelPut = await put(admin, `/api/printer-models/${modelId}/light-descriptors`, [toy]);
    expect(modelPut.statusCode).toBe(200);
    expect(modelPut.json()).toEqual([toy]);
    expect((await get(admin, `/api/printer-models/${modelId}/light-descriptors`)).json()).toEqual([
      toy,
    ]);
    const follow = async (name: string, present: boolean) => {
      for (let i = 0; i < 300; i++) {
        const names = (await get(viewer, `/api/printers/${printerId}/lights`))
          .json()
          .map((light: { name: string }) => light.name);
        if (names.includes(name) === present) return names;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`The printer's lights never ${present ? 'gained' : 'lost'} ${name}`);
    };
    expect(await follow('Wand', true)).toEqual(expect.arrayContaining(['Head', 'Frame strip']));

    // A profile replaces the model's light of the same name, and an own one adds to them.
    const profileToy = { ...toy, params: { onMacro: 'WAND_ON_2', offMacro: 'WAND_OFF_2' } };
    const profilePut = await put(admin, `/api/printer-profiles/${profileId}/light-descriptors`, [
      profileToy,
    ]);
    expect(profilePut.json()).toEqual([profileToy]);
    expect(
      (await get(admin, `/api/printer-profiles/${profileId}/light-descriptors`)).json(),
    ).toEqual([profileToy]);

    // The printer takes the light away again with `disabled`.
    const printerPut = await put(admin, `/api/printers/${printerId}/light-descriptors`, [
      head,
      frame,
      { ...toy, disabled: true },
    ]);
    expect(printerPut.statusCode).toBe(200);
    expect(printerPut.json()).toHaveLength(3);
    await follow('Wand', false);

    // Back to how the other tests found it.
    await put(admin, `/api/printers/${printerId}/light-descriptors`, [head, frame]);
    await put(admin, `/api/printer-profiles/${profileId}/light-descriptors`, []);
    await put(admin, `/api/printer-models/${modelId}/light-descriptors`, []);
    await t.app.inject({
      method: 'PATCH',
      url: `/api/printers/${printerId}`,
      cookies: as(admin),
      payload: { profileId: null },
    });
    await follow('Wand', false);
  });
});

describe('candidates', () => {
  it("candidates list the simulator's pins", async () => {
    const response = await get(admin, `/api/printers/${printerId}/light-candidates`);
    expect(response.statusCode).toBe(200);
    expect(response.json().pins).toEqual(
      expect.arrayContaining([
        { name: 'case_light', pwm: false },
        { name: 'frame_light', pwm: false },
      ]),
    );
    expect(response.json()).toMatchObject({ devices: null, strips: null });
    expect(response.json().leds).toEqual([
      { name: 'chamber', colour: false },
      { name: 'rack', colour: true },
    ]);
  });

  it('need lights.manage, and an unknown printer answers 404', async () => {
    expect((await get(operator, `/api/printers/${printerId}/light-candidates`)).statusCode).toBe(
      403,
    );
    const missing = await get(
      admin,
      '/api/printers/00000000-0000-4000-8000-000000000009/light-candidates',
    );
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('printer_not_found');
  });

  it('a model offers the candidates of its connected printers', async () => {
    const model = (
      await t.app.inject({
        method: 'POST',
        url: '/api/printer-models',
        cookies: as(admin),
        payload: {
          vendor: 'Whiskers Works',
          name: 'Tabby 300',
          bed: { polygon: rectangleBed(300, 300), maxHeight: 300 },
        },
      })
    ).json();
    const empty = await get(admin, `/api/printer-models/${model.id}/light-candidates`);
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({ pins: [], leds: [], macros: [], devices: null, strips: null });
    const profile = (
      await t.app.inject({
        method: 'POST',
        url: '/api/printer-profiles',
        cookies: as(admin),
        payload: { modelId: model.id, name: 'Stock' },
      })
    ).json();
    await t.app.inject({
      method: 'PATCH',
      url: `/api/printers/${printerId}`,
      cookies: as(admin),
      payload: { profileId: profile.id },
    });
    const full = await get(admin, `/api/printer-models/${model.id}/light-candidates`);
    expect(
      full
        .json()
        .pins.map((p: { name: string }) => p.name)
        .sort(),
    ).toEqual(['case_light', 'frame_light']);
    expect(full.json().leds).toEqual([
      { name: 'chamber', colour: false },
      { name: 'rack', colour: true },
    ]);
    const unknown = await get(
      admin,
      '/api/printer-models/00000000-0000-4000-8000-000000000009/light-candidates',
    );
    expect(unknown.json().code).toBe('model_not_found');
    await t.app.inject({
      method: 'PATCH',
      url: `/api/printers/${printerId}`,
      cookies: as(admin),
      payload: { profileId: null },
    });
  });
});

async function stream(session: string): Promise<{ socket: WebSocket; messages: unknown[] }> {
  const socket = new WebSocket(`${wsBase}/api/events`, {
    headers: { cookie: `pb_session=${session}` },
  });
  const messages: unknown[] = [];
  socket.on('message', (data) => messages.push(JSON.parse(String(data))));
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  return { socket, messages };
}

describe('events', () => {
  it('light.changed arrives on the event stream', async () => {
    const seen = await stream(viewer);
    const unseen = await stream(blind);
    await setMode(operator, FRAME(), { mode: 'off' });
    await until('light.changed', () =>
      seen.messages.some((message) => (message as { type: string }).type === 'light.changed'),
    );
    expect(seen.messages).toContainEqual({
      type: 'light.changed',
      lightId: FRAME(),
      printerIds: [printerId],
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(
      unseen.messages.filter((message) => (message as { type: string }).type === 'light.changed'),
    ).toEqual([]);
    seen.socket.close();
    unseen.socket.close();
    await setMode(operator, FRAME(), { mode: 'auto' });
  });
});
