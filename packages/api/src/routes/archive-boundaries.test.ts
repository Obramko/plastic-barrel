import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

// Archiving takes a printer out of everything the farm runs (printer archive spec): print blocks,
// camera leases, lights and the scheduler's planned visits. These tests walk those paths once it is archived.

let t: TestApp;
const sims: MoonrakerSim[] = [];
let admin: string;

async function until(what: string, condition: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const call = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });

/** A printer on its own simulator, connected and ready. */
async function addPrinter(name: string): Promise<string> {
  const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sim.setWebcams([{ name: 'Whisker cam', stream_url: '/webcam/?action=stream' }]);
  sims.push(sim);
  const created = await call('POST', '/api/printers', {
    name,
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  expect(created.statusCode).toBe(201);
  const id = created.json().id as string;
  await until(`${name} ready`, () => t.farm.view(id)?.snapshot.klippy === 'ready');
  return id;
}

async function archive(id: string): Promise<void> {
  const archived = await call('POST', `/api/printers/${id}/archive`);
  expect(archived.statusCode).toBe(200);
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
});

// Six simulators to stop: more than the default hook time on a busy machine.
afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
}, 30_000);

describe('an archived printer stays out of M3 and the lights', () => {
  it('a block cannot be set on an archived printer', async () => {
    const id = await addPrinter('Mittens');
    await archive(id);
    const refused = await call('POST', '/api/print-blocks', {
      scope: { kind: 'printer', id },
      note: 'the cat sleeps on it',
      timing: { kind: 'once', from: null, until: null },
      overrunMin: 0,
      preheatBeforeEndMin: 0,
      autoStartAfter: true,
      measurementsAllowed: false,
    });
    expect(refused.statusCode).toBe(400);
  });

  it('a camera lease on an archived printer answers 404', async () => {
    const id = await addPrinter('Whiskers');
    await until('the camera', () => (t.farm.view(id)?.cameras.length ?? 0) === 1);
    const before = await call('POST', '/api/camera-leases', {
      printerId: id,
      camera: 'Whisker cam',
    });
    expect(before.statusCode).toBe(201);
    await archive(id);
    const after = await call('POST', '/api/camera-leases', {
      printerId: id,
      camera: 'Whisker cam',
    });
    expect(after.statusCode).toBe(404);
  });

  it('the visit forecast has no archived printer', async () => {
    const id = await addPrinter('Biscuit');
    await archive(id);
    const forecast = await call('GET', '/api/visits/forecast');
    expect(forecast.statusCode).toBe(200);
    expect(forecast.body).not.toContain(id);
  });

  it('a shared light no longer lists an archived printer and loses it as its driver', async () => {
    const pumpkin = await addPrinter('Pumpkin');
    const ginger = await addPrinter('Ginger');
    const strip = await t.lights.createShared({
      name: 'Rack strip',
      kind: 'wled_http',
      params: { address: '192.168.1.20' },
      cameras: [],
      tuning: {},
      printerIds: [pumpkin, ginger],
      drivingPrinterId: null,
    });
    const lamp = await t.lights.createShared({
      name: 'Table lamp',
      kind: 'klipper_pin',
      params: { pin: 'case_light' },
      cameras: [],
      tuning: {},
      printerIds: [pumpkin, ginger],
      drivingPrinterId: pumpkin,
    });
    await t.lightService.reload();
    expect(t.lightService.light(strip.id)?.printerIds.sort()).toEqual([pumpkin, ginger].sort());

    const check = await call('GET', `/api/printers/${pumpkin}/archive-check`);
    expect(check.json()).toEqual({ sharedLights: ['Table lamp'], folderHeir: null });
    const archived = await call('POST', `/api/printers/${pumpkin}/archive`);
    expect(archived.json().sharedLightsStopped).toEqual(['Table lamp']);
    await t.lightService.reload();

    expect(t.lightService.light(strip.id)?.printerIds).toEqual([ginger]);
    expect((await t.lights.sharedLight(lamp.id))?.drivingPrinterId).toBeNull();
    expect((await t.lights.sharedLight(lamp.id))?.printerIds).toEqual([ginger]);
  });
});
